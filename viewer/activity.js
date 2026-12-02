/**
 * Reddit Feed Viewer - Motor de Mapas de Calor de Actividad por Subreddit (ART UTC-3)
 *
 * Funcionalidades del motor (RedditActivityEngine):
 * - Matrices semanales compactas de 168 contadores (7 días Lun..Dom × 24 horas 00..23 ART UTC-3)
 *   para Publicaciones y Comentarios usando Uint32Array sin sobrecarga de memoria.
 * - Exclusión fija de bots utilitarios conocidos (AutoModerator, Robo-TINA, CanillitaBot,
 *   EmpleadoEstatalBot) preservando cuentas [deleted] como actividad real del subreddit.
 * - Vía rápida O(subs × 168) sobre el índice precalculado en memoria cuando no hay filtro de fechas,
 *   y recálculo al vuelo filtrando el created_utc propio de cada post y comentario ante rangos Desde..Hasta.
 * - Escala relativa de intensidad (nivel 0 exclusivo para 0 exacto; niveles 1..4 escalados entre
 *   mínimo > 0 y máximo para destacar valles reales incluso cuando las 168 franjas tienen actividad).
 * - Detección automática de bandas horarias continuas de 3 h más activas y menos activas (incluyendo
 *   cruce de medianoche), celdas pico/valle puntuales y totales marginales por día y por hora.
 */
(function () {
  'use strict';

  const HEATMAP_DAY_LABELS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
  const HEATMAP_DAY_SHORT  = ['Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá', 'Do'];
  const HEATMAP_DAY_FULL   = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
  const CALENDAR_MONTH_NAMES = [
    'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
    'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
  ];

  // Bots utilitarios excluidos siempre; cuentas [deleted]/[removed] sí se contabilizan como actividad del sub
  const KNOWN_UTILITY_BOTS = new Set([
    'automoderator',
    'robo-tina',
    'canillitabot',
    'empleadoestatalbot'
  ]);

  function isKnownUtilityBot(username) {
    if (!username) return false;
    return KNOWN_UTILITY_BOTS.has(String(username).trim().toLowerCase());
  }

  /**
   * Convierte un timestamp Unix (segundos UTC) al índice lineal 0..167 de la semana en ART (UTC-3),
   * donde slot = dayIdx * 24 + hour (dayIdx: 0=Lun .. 6=Dom, hour: 0..23).
   * Usa aritmética entera pura para evitar instanciar millones de objetos Date.
   */
  function utcToArtSlot(ts) {
    const num = Number(ts);
    if (!Number.isFinite(num) || num <= 0) return -1;
    const artSec = Math.floor(num) - 10800; // ART UTC-3 fijo (-3 * 3600)
    const days = Math.floor(artSec / 86400);
    const dayIdx = (((days + 3) % 7) + 7) % 7; // 1970-01-01 fue jueves (3) -> 0=Lun..6=Dom
    const secOfDay = ((artSec % 86400) + 86400) % 86400;
    const hour = Math.floor(secOfDay / 3600);
    return dayIdx * 24 + hour;
  }

  function utcToArtDayHour(ts) {
    const slot = utcToArtSlot(ts);
    if (slot < 0) return null;
    const dayIdx = Math.floor(slot / 24);
    const hour = slot % 24;
    return { dayIdx, hour, slot };
  }

  const artDayIsoCache = new Map();

  function artDayToIsoDate(days) {
    let cached = artDayIsoCache.get(days);
    if (cached !== undefined) return cached;
    if (artDayIsoCache.size > 20000) artDayIsoCache.clear();
    const d = new Date(days * 86400000);
    const yyyy = String(d.getUTCFullYear());
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    cached = `${yyyy}-${mm}-${dd}`;
    artDayIsoCache.set(days, cached);
    return cached;
  }

  /**
   * Convierte un timestamp Unix (segundos UTC) a su fecha natural ISO YYYY-MM-DD en ART (UTC-3),
   * cacheando por día entero ART para procesar cientos de miles de registros sin sobrecarga de GC.
   */
  function utcToArtIsoDate(ts) {
    const num = Number(ts);
    if (!Number.isFinite(num) || num <= 0) return null;
    const artSec = Math.floor(num) - 10800; // ART UTC-3 fijo (-3 * 3600)
    const days = Math.floor(artSec / 86400);
    return artDayToIsoDate(days);
  }

  function isoDateToArtDayNumber(isoDate) {
    if (typeof isoDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return null;
    const yyyy = Number(isoDate.slice(0, 4));
    const mm = Number(isoDate.slice(5, 7));
    const dd = Number(isoDate.slice(8, 10));
    const ms = Date.UTC(yyyy, mm - 1, dd);
    if (!Number.isFinite(ms)) return null;
    const days = Math.floor(ms / 86400000);
    // Verificar que la fecha sea calendáricamente válida (ej. rechazar 2026-02-31)
    if (artDayToIsoDate(days) !== isoDate) return null;
    return days;
  }

  function isoDateToArtDayIdx(isoDate) {
    const days = isoDateToArtDayNumber(isoDate);
    if (days === null) return -1;
    return (((days + 3) % 7) + 7) % 7; // 0=Lun .. 6=Dom
  }

  function enumerateArtIsoDates(startIso, endIso) {
    const startDay = isoDateToArtDayNumber(startIso);
    const endDay = isoDateToArtDayNumber(endIso);
    if (startDay === null || endDay === null || startDay > endDay) return new Array(0);
    const len = endDay - startDay + 1;
    const out = new Array(len);
    for (let i = 0; i < len; i++) {
      out[i] = artDayToIsoDate(startDay + i);
    }
    return out;
  }

  /**
   * Convierte cadenas YYYY-MM-DD (Desde / Hasta) a timestamps Unix (segundos) en ART (UTC-3).
   * Si el usuario invierte Desde > Hasta, intercambia ambos extremos de forma segura.
   */
  function parseArtDateRange(dateFromStr, dateToStr) {
    let fromTs = null;
    let toTs = null;
    let swapped = false;

    const cleanFrom = typeof dateFromStr === 'string' ? dateFromStr.trim() : '';
    const cleanTo = typeof dateToStr === 'string' ? dateToStr.trim() : '';

    if (/^\d{4}-\d{2}-\d{2}$/.test(cleanFrom)) {
      const ms = Date.parse(`${cleanFrom}T00:00:00-03:00`);
      if (Number.isFinite(ms)) fromTs = ms / 1000;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(cleanTo)) {
      const ms = Date.parse(`${cleanTo}T23:59:59-03:00`);
      if (Number.isFinite(ms)) toTs = ms / 1000;
    }

    if (fromTs !== null && toTs !== null && fromTs > toTs) {
      // Intercambiar preservando inicio 00:00:00 y fin 23:59:59 de las fechas invertidas
      const minDate = cleanTo;
      const maxDate = cleanFrom;
      fromTs = Date.parse(`${minDate}T00:00:00-03:00`) / 1000;
      toTs = Date.parse(`${maxDate}T23:59:59-03:00`) / 1000;
      swapped = true;
    }

    return { fromTs, toTs, swapped };
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function formatHourBandLabel(startHour, spanHours = 3) {
    const endHour = ((startHour + spanHours) % 24 + 24) % 24;
    return `${pad2(startHour)}:00–${pad2(endHour)}:00h`;
  }

  /**
   * Formatea conteos compactos para el modo opcional "123 Mostrar valores" dentro de cada celda.
   * Devuelve cadena vacía para 0 de modo que las celdas sin actividad queden visualmente limpias.
   */
  function formatCompactCount(val) {
    const n = Number(val) || 0;
    if (n <= 0) return '';
    if (n < 1000) return String(n);
    if (n < 10000) {
      return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
    }
    if (n < 1000000) {
      return `${Math.round(n / 1000)}k`;
    }
    return `${(n / 1000000).toFixed(1).replace(/\.0$/, '')}M`;
  }

  /**
   * Escala relativa 0..4:
   * - Nivel 0 reservado exclusivamente para 0 exacto.
   * - Para val > 0, escala entre [minPositiveVal .. maxVal] en niveles 1..4 para resaltar
   *   los valles reales aunque las 168 franjas de la semana tengan actividad > 0.
   */
  function computeRelativeHeatmapLevel(val, minPositiveVal, maxVal, activeSlotsCount = 0) {
    if (!val || val <= 0 || !maxVal || maxVal <= 0) return 0;
    if (maxVal <= minPositiveVal) {
      return activeSlotsCount === 168 ? 2 : 4;
    }
    const ratio = (val - minPositiveVal) / (maxVal - minPositiveVal);
    if (ratio >= 0.75) return 4;
    if (ratio >= 0.45) return 3;
    if (ratio >= 0.20) return 2;
    return 1;
  }

  /**
   * Analiza un vector plano de 168 contadores (7×24) y devuelve vistas por día, niveles de color,
   * totales marginales (día y hora), celdas pico/valle y bandas continuas de 3 h más y menos activas.
   */
  function analyzeMatrix168(flatInput) {
    const flat = new Uint32Array(168);
    if (flatInput && flatInput.length >= 168) {
      for (let i = 0; i < 168; i++) {
        flat[i] = flatInput[i] >>> 0;
      }
    }

    const grid = new Array(7);
    const levels = new Array(7);
    const dayTotals = new Uint32Array(7);
    const hourTotals = new Uint32Array(24);

    let total = 0;
    let activeSlotsCount = 0;
    let maxVal = 0;
    let peakDayIdx = 0;
    let peakHour = 0;

    let minVal = Infinity;
    let valleyDayIdx = 0;
    let valleyHour = 0;

    let minPositiveVal = Infinity;
    let minPositiveDayIdx = 0;
    let minPositiveHour = 0;

    for (let d = 0; d < 7; d++) {
      const rowOffset = d * 24;
      grid[d] = flat.subarray(rowOffset, rowOffset + 24);
      levels[d] = new Uint8Array(24);

      let daySum = 0;
      for (let h = 0; h < 24; h++) {
        const val = flat[rowOffset + h];
        daySum += val;
        hourTotals[h] += val;
        total += val;

        if (val > 0) {
          activeSlotsCount++;
          if (val < minPositiveVal) {
            minPositiveVal = val;
            minPositiveDayIdx = d;
            minPositiveHour = h;
          }
        }
        if (val > maxVal) {
          maxVal = val;
          peakDayIdx = d;
          peakHour = h;
        }
        if (val < minVal) {
          minVal = val;
          valleyDayIdx = d;
          valleyHour = h;
        }
      }
      dayTotals[d] = daySum;
    }

    if (minVal === Infinity) minVal = 0;
    if (minPositiveVal === Infinity) minPositiveVal = 0;

    if (total > 0) {
      for (let d = 0; d < 7; d++) {
        const row = grid[d];
        const lvlRow = levels[d];
        for (let h = 0; h < 24; h++) {
          lvlRow[h] = computeRelativeHeatmapLevel(row[h], minPositiveVal, maxVal, activeSlotsCount);
        }
      }
    }

    let activeHoursCount = 0;
    for (let h = 0; h < 24; h++) {
      if (hourTotals[h] > 0) activeHoursCount++;
    }

    let peakBand3h = null;
    let valleyBand3h = null;
    let peakDay = null;
    let valleyDay = null;
    let peakCell = null;
    let valleyCell = null;
    let valleyActiveCell = null;

    if (total > 0) {
      peakCell = {
        dayIdx: peakDayIdx,
        dayLabel: HEATMAP_DAY_LABELS[peakDayIdx],
        dayFull: HEATMAP_DAY_FULL[peakDayIdx],
        hour: peakHour,
        count: maxVal,
        pct: (maxVal / total) * 100
      };

      valleyCell = {
        dayIdx: valleyDayIdx,
        dayLabel: HEATMAP_DAY_LABELS[valleyDayIdx],
        dayFull: HEATMAP_DAY_FULL[valleyDayIdx],
        hour: valleyHour,
        count: minVal,
        pct: (minVal / total) * 100
      };

      valleyActiveCell = {
        dayIdx: minPositiveDayIdx,
        dayLabel: HEATMAP_DAY_LABELS[minPositiveDayIdx],
        dayFull: HEATMAP_DAY_FULL[minPositiveDayIdx],
        hour: minPositiveHour,
        count: minPositiveVal,
        pct: (minPositiveVal / total) * 100
      };

      // Ventana circular continua de 3 horas sobre el acumulado semanal (incluye 22–01h y 23–02h)
      let best3hSum = -1;
      let best3hStart = 0;
      let min3hSum = Infinity;
      let min3hStart = 0;

      for (let h = 0; h < 24; h++) {
        const sum3 = hourTotals[h] + hourTotals[(h + 1) % 24] + hourTotals[(h + 2) % 24];
        if (sum3 > best3hSum) {
          best3hSum = sum3;
          best3hStart = h;
        }
        if (sum3 < min3hSum) {
          min3hSum = sum3;
          min3hStart = h;
        }
      }

      peakBand3h = {
        startHour: best3hStart,
        endHour: (best3hStart + 3) % 24,
        label: formatHourBandLabel(best3hStart, 3),
        count: best3hSum,
        pct: (best3hSum / total) * 100
      };

      valleyBand3h = {
        startHour: min3hStart,
        endHour: (min3hStart + 3) % 24,
        label: formatHourBandLabel(min3hStart, 3),
        count: min3hSum,
        pct: (min3hSum / total) * 100
      };

      // Día de la semana más activo y menos activo
      let bestDayVal = -1;
      let bestDayIdx = 0;
      let minDayVal = Infinity;
      let minDayIdx = 0;
      for (let d = 0; d < 7; d++) {
        const dv = dayTotals[d];
        if (dv > bestDayVal) {
          bestDayVal = dv;
          bestDayIdx = d;
        }
        if (dv < minDayVal) {
          minDayVal = dv;
          minDayIdx = d;
        }
      }

      peakDay = {
        dayIdx: bestDayIdx,
        dayLabel: HEATMAP_DAY_LABELS[bestDayIdx],
        dayFull: HEATMAP_DAY_FULL[bestDayIdx],
        count: bestDayVal,
        pct: (bestDayVal / total) * 100
      };

      valleyDay = {
        dayIdx: minDayIdx,
        dayLabel: HEATMAP_DAY_LABELS[minDayIdx],
        dayFull: HEATMAP_DAY_FULL[minDayIdx],
        count: minDayVal,
        pct: (minDayVal / total) * 100
      };
    }

    return {
      flat,
      grid,
      levels,
      dayTotals,
      hourTotals,
      total,
      activeSlotsCount,
      activeHoursCount,
      avgPerSlot: total / 168,
      maxVal,
      minVal,
      minPositiveVal,
      peakCell,
      valleyCell,
      valleyActiveCell,
      peakBand3h,
      valleyBand3h,
      peakDay,
      valleyDay
    };
  }

  /**
   * Construye desde cero el índice activityBySub (Map<subreddit, { posts, comments, totalPosts, totalComments }>)
   * a partir de postById y commentsByPostId. Útil como respaldo si no vino precalculado.
   */
  function buildActivityIndex(data) {
    const index = new Map();
    if (!data) return index;

    const postById = data.postById || new Map();
    const commentsByPostId = data.commentsByPostId || new Map();

    function ensureSub(subName) {
      const key = subName || 'otros';
      let bucket = index.get(key);
      if (!bucket) {
        bucket = {
          subreddit: key,
          posts: new Uint32Array(168),
          comments: new Uint32Array(168),
          totalPosts: 0,
          totalComments: 0
        };
        index.set(key, bucket);
      }
      return bucket;
    }

    postById.forEach(post => {
      if (!post) return;
      const author = post._author || post.author || '';
      if (isKnownUtilityBot(author)) return;
      const slot = utcToArtSlot(post.created_utc);
      if (slot < 0) return;
      const rec = ensureSub(post.subreddit || 'otros');
      rec.posts[slot]++;
      rec.totalPosts++;
    });

    commentsByPostId.forEach((comments, pid) => {
      if (!Array.isArray(comments)) return;
      const parentPost = pid ? postById.get(pid) : null;
      const fallbackSub = (parentPost && parentPost.subreddit) ? parentPost.subreddit : 'otros';
      for (let i = 0; i < comments.length; i++) {
        const c = comments[i];
        if (!c) continue;
        if (isKnownUtilityBot(c.author || c._author || '')) continue;
        const slot = utcToArtSlot(c.created_utc);
        if (slot < 0) continue;
        const rec = ensureSub(c.subreddit || fallbackSub);
        rec.comments[slot]++;
        rec.totalComments++;
      }
    });

    return index;
  }

  /**
   * Normaliza el filtro de subreddits recibido:
   * - null / undefined / 'all' -> null (todas las comunidades)
   * - Set / Array vacío -> Set vacío (ninguna comunidad seleccionada -> resultado en cero)
   * - Set / Array con nombres -> Set en minúsculas para comparación case-insensitive
   */
  function normalizeSubredditFilter(subreddits) {
    if (subreddits === null || subreddits === undefined || subreddits === 'all') {
      return null;
    }
    const iter = Array.isArray(subreddits) || subreddits instanceof Set
      ? subreddits
      : [subreddits];
    const lowerSet = new Set();
    for (const s of iter) {
      const clean = String(s || '').trim().toLowerCase();
      if (clean) lowerSet.add(clean);
    }
    return lowerSet;
  }

  /**
   * Calcula las dos matrices 7×24 (Publicaciones y Comentarios) y todas sus métricas:
   * - Sin filtro de fechas y con data.activityBySub presente: suma los vectores Uint32Array(168)
   *   precalculados en O(subs × 168).
   * - Con rango Desde..Hasta activo: escanea postById y commentsByPostId filtrando por el
   *   created_utc propio de cada publicación y de cada comentario.
   */
  function computeSubredditActivity(data, options = {}) {
    const posts168 = new Uint32Array(168);
    const comments168 = new Uint32Array(168);

    const subFilter = normalizeSubredditFilter(options.subreddits);

    let fromTs = (options.fromTs !== undefined && options.fromTs !== null) ? Number(options.fromTs) : null;
    let toTs = (options.toTs !== undefined && options.toTs !== null) ? Number(options.toTs) : null;
    let datesSwapped = false;

    if (fromTs === null && toTs === null && (options.dateFrom || options.dateTo)) {
      const parsed = parseArtDateRange(options.dateFrom, options.dateTo);
      fromTs = parsed.fromTs;
      toTs = parsed.toTs;
      datesSwapped = parsed.swapped;
    } else if (fromTs !== null && toTs !== null && fromTs > toTs) {
      const tmp = fromTs;
      fromTs = toTs;
      toTs = tmp;
      datesSwapped = true;
    }

    // Si el usuario desmarcó explícitamente todas las comunidades ("Ninguna")
    if (subFilter !== null && subFilter.size === 0) {
      return {
        posts: analyzeMatrix168(posts168),
        comments: analyzeMatrix168(comments168),
        usedPrecomputedIndex: true,
        fromTs,
        toTs,
        datesSwapped
      };
    }

    const hasDateFilter = fromTs !== null || toTs !== null;
    const precomputed = data && data.activityBySub instanceof Map && data.activityBySub.size > 0
      ? data.activityBySub
      : null;

    if (!hasDateFilter && precomputed) {
      precomputed.forEach((bucket, subName) => {
        if (!bucket) return;
        if (subFilter !== null && !subFilter.has(String(subName).toLowerCase())) return;
        const bp = bucket.posts;
        const bc = bucket.comments;
        for (let i = 0; i < 168; i++) {
          posts168[i] += bp[i];
          comments168[i] += bc[i];
        }
      });

      return {
        posts: analyzeMatrix168(posts168),
        comments: analyzeMatrix168(comments168),
        usedPrecomputedIndex: true,
        fromTs,
        toTs,
        datesSwapped
      };
    }

    // Recálculo al vuelo (cuando hay rango de fechas activo o no existe pre-índice)
    const postById = (data && data.postById) ? data.postById : new Map();
    const commentsByPostId = (data && data.commentsByPostId) ? data.commentsByPostId : new Map();

    postById.forEach(post => {
      if (!post) return;
      if (isKnownUtilityBot(post._author || post.author || '')) return;
      const sub = String(post.subreddit || 'otros');
      if (subFilter !== null && !subFilter.has(sub.toLowerCase())) return;
      const ts = post.created_utc || 0;
      if (!ts) return;
      if (fromTs !== null && ts < fromTs) return;
      if (toTs !== null && ts > toTs) return;
      const slot = utcToArtSlot(ts);
      if (slot >= 0) posts168[slot]++;
    });

    commentsByPostId.forEach((comments, pid) => {
      if (!Array.isArray(comments)) return;
      const parentPost = pid ? postById.get(pid) : null;
      const fallbackSub = (parentPost && parentPost.subreddit) ? parentPost.subreddit : 'otros';

      for (let i = 0; i < comments.length; i++) {
        const c = comments[i];
        if (!c) continue;
        if (isKnownUtilityBot(c.author || c._author || '')) continue;
        const sub = String(c.subreddit || fallbackSub);
        if (subFilter !== null && !subFilter.has(sub.toLowerCase())) continue;
        const ts = c.created_utc || 0;
        if (!ts) continue;
        if (fromTs !== null && ts < fromTs) continue;
        if (toTs !== null && ts > toTs) continue;
        const slot = utcToArtSlot(ts);
        if (slot >= 0) comments168[slot]++;
      }
    });

    return {
      posts: analyzeMatrix168(posts168),
      comments: analyzeMatrix168(comments168),
      usedPrecomputedIndex: false,
      fromTs,
      toTs,
      datesSwapped
    };
  }

  /**
   * Construye desde cero el índice dailyActivityBySub
   * (Map<subreddit, { subreddit, dates, minDate, maxDate, activeDaysCount, totalPosts, totalComments }>)
   * a partir de postById y commentsByPostId. Útil como respaldo si no vino precalculado en app.js.
   */
  function buildDailyActivityIndex(data) {
    const index = new Map();
    if (!data) return index;

    const postById = data.postById || new Map();
    const commentsByPostId = data.commentsByPostId || new Map();

    function ensureSub(subName) {
      const key = subName || 'otros';
      let bucket = index.get(key);
      if (!bucket) {
        bucket = {
          subreddit: key,
          dates: Object.create(null),
          minDate: '',
          maxDate: '',
          activeDaysCount: 0,
          totalPosts: 0,
          totalComments: 0
        };
        index.set(key, bucket);
      }
      return bucket;
    }

    function addCount(subName, dateKey, isPost) {
      const rec = ensureSub(subName);
      let entry = rec.dates[dateKey];
      if (!entry) {
        entry = { posts: 0, comments: 0, total: 0 };
        rec.dates[dateKey] = entry;
        rec.activeDaysCount++;
        if (!rec.minDate || dateKey < rec.minDate) rec.minDate = dateKey;
        if (!rec.maxDate || dateKey > rec.maxDate) rec.maxDate = dateKey;
      }
      if (isPost) {
        entry.posts++;
        rec.totalPosts++;
      } else {
        entry.comments++;
        rec.totalComments++;
      }
      entry.total++;
    }

    postById.forEach(post => {
      if (!post) return;
      if (isKnownUtilityBot(post._author || post.author || '')) return;
      const dateKey = utcToArtIsoDate(post.created_utc);
      if (!dateKey) return;
      addCount(post.subreddit || 'otros', dateKey, true);
    });

    commentsByPostId.forEach((comments, pid) => {
      if (!Array.isArray(comments)) return;
      const parentPost = pid ? postById.get(pid) : null;
      const fallbackSub = (parentPost && parentPost.subreddit) ? parentPost.subreddit : 'otros';
      for (let i = 0; i < comments.length; i++) {
        const c = comments[i];
        if (!c) continue;
        if (isKnownUtilityBot(c.author || c._author || '')) continue;
        const dateKey = utcToArtIsoDate(c.created_utc);
        if (!dateKey) continue;
        addCount(c.subreddit || fallbackSub, dateKey, false);
      }
    });

    return index;
  }

  function analyzeDailySeriesMetric(values, seriesDates) {
    const calendarDaysCount = seriesDates.length;
    const levels = new Uint8Array(calendarDaysCount);

    let total = 0;
    let activeDaysCount = 0;
    let maxVal = 0;
    let peakIdx = -1;
    let minVal = calendarDaysCount > 0 ? Infinity : 0;
    let valleyIdx = -1;
    let minPositiveVal = Infinity;
    let minPositiveIdx = -1;

    for (let i = 0; i < calendarDaysCount; i++) {
      const val = values[i] >>> 0;
      total += val;
      if (val > 0) {
        activeDaysCount++;
        if (val < minPositiveVal) {
          minPositiveVal = val;
          minPositiveIdx = i;
        }
      }
      if (val > maxVal || peakIdx === -1) {
        if (val > maxVal || (val === maxVal && peakIdx === -1)) {
          maxVal = val;
          if (val > 0) peakIdx = i;
        }
      }
      if (val < minVal) {
        minVal = val;
        valleyIdx = i;
      }
    }

    if (minVal === Infinity) minVal = 0;
    if (minPositiveVal === Infinity) minPositiveVal = 0;

    if (total > 0) {
      // Si todos los días del calendario tienen exactamente el mismo valor positivo (>1 día), usar nivel intermedio 2
      const uniformFullSpan = calendarDaysCount > 1 && activeDaysCount === calendarDaysCount ? 168 : 0;
      for (let i = 0; i < calendarDaysCount; i++) {
        levels[i] = computeRelativeHeatmapLevel(values[i], minPositiveVal, maxVal, uniformFullSpan);
      }
    }

    function makeDateRef(idx, count) {
      if (idx < 0 || idx >= calendarDaysCount || total <= 0) return null;
      const date = seriesDates[idx];
      const dayIdx = isoDateToArtDayIdx(date);
      return {
        date,
        dayIdx,
        dayLabel: dayIdx >= 0 ? HEATMAP_DAY_LABELS[dayIdx] : '',
        dayFull: dayIdx >= 0 ? HEATMAP_DAY_FULL[dayIdx] : '',
        count,
        pct: (count / total) * 100
      };
    }

    return {
      levels,
      total,
      activeDaysCount,
      maxVal,
      minVal,
      minPositiveVal,
      avgPerCalendarDay: calendarDaysCount > 0 ? total / calendarDaysCount : 0,
      avgPerActiveDay: activeDaysCount > 0 ? total / activeDaysCount : 0,
      peakDate: peakIdx >= 0 ? makeDateRef(peakIdx, maxVal) : null,
      valleyDate: valleyIdx >= 0 ? makeDateRef(valleyIdx, minVal) : null,
      valleyActiveDate: minPositiveIdx >= 0 ? makeDateRef(minPositiveIdx, minPositiveVal) : null
    };
  }

  /**
   * Calcula la actividad por fecha natural (YYYY-MM-DD en ART UTC-3) filtrada por subreddits y ventana Desde..Hasta:
   * - Si data.dailyActivityBySub está disponible y no se pasaron timestamps sub-diarios crudos (fromTs/toTs),
   *   resuelve en O(subs × días_activos) incluso con filtros dateFrom/dateTo activos.
   * - Si no existe pre-índice (o se especificaron fromTs/toTs arbitrarios), escanea postById y commentsByPostId.
   */
  function computeDailySubredditActivity(data, options = {}) {
    const byDate = Object.create(null);
    const subFilter = normalizeSubredditFilter(options.subreddits);

    const hasRawTsBounds = (options.fromTs !== undefined && options.fromTs !== null) ||
      (options.toTs !== undefined && options.toTs !== null);

    let cleanFrom = typeof options.dateFrom === 'string' ? options.dateFrom.trim() : '';
    let cleanTo = typeof options.dateTo === 'string' ? options.dateTo.trim() : '';
    if (cleanFrom && isoDateToArtDayNumber(cleanFrom) === null) cleanFrom = '';
    if (cleanTo && isoDateToArtDayNumber(cleanTo) === null) cleanTo = '';

    let fromTs = (options.fromTs !== undefined && options.fromTs !== null) ? Number(options.fromTs) : null;
    let toTs = (options.toTs !== undefined && options.toTs !== null) ? Number(options.toTs) : null;
    let datesSwapped = false;

    if (!hasRawTsBounds && (cleanFrom || cleanTo)) {
      if (cleanFrom && cleanTo && cleanFrom > cleanTo) {
        const tmp = cleanFrom;
        cleanFrom = cleanTo;
        cleanTo = tmp;
        datesSwapped = true;
      }
      const parsed = parseArtDateRange(cleanFrom, cleanTo);
      fromTs = parsed.fromTs;
      toTs = parsed.toTs;
    } else if (fromTs !== null && toTs !== null && fromTs > toTs) {
      const tmp = fromTs;
      fromTs = toTs;
      toTs = tmp;
      datesSwapped = true;
    }

    function addToDate(dateKey, addPosts, addComments) {
      if (!dateKey || (addPosts <= 0 && addComments <= 0)) return;
      let rec = byDate[dateKey];
      if (!rec) {
        rec = { posts: 0, comments: 0, total: 0 };
        byDate[dateKey] = rec;
      }
      rec.posts += addPosts;
      rec.comments += addComments;
      rec.total += addPosts + addComments;
    }

    let usedPrecomputedIndex = false;

    if (subFilter !== null && subFilter.size === 0) {
      usedPrecomputedIndex = true;
    } else {
      const precomputedDaily = data && data.dailyActivityBySub instanceof Map && data.dailyActivityBySub.size > 0
        ? data.dailyActivityBySub
        : null;

      if (!hasRawTsBounds && precomputedDaily) {
        usedPrecomputedIndex = true;
        precomputedDaily.forEach((bucket, subName) => {
          if (!bucket || !bucket.dates) return;
          if (subFilter !== null && !subFilter.has(String(subName).toLowerCase())) return;
          if (cleanFrom && bucket.maxDate && bucket.maxDate < cleanFrom) return;
          if (cleanTo && bucket.minDate && bucket.minDate > cleanTo) return;

          const datesObj = bucket.dates;
          for (const dateKey in datesObj) {
            if (cleanFrom && dateKey < cleanFrom) continue;
            if (cleanTo && dateKey > cleanTo) continue;
            const entry = datesObj[dateKey];
            if (entry) addToDate(dateKey, entry.posts || 0, entry.comments || 0);
          }
        });
      } else {
        const postById = (data && data.postById) ? data.postById : new Map();
        const commentsByPostId = (data && data.commentsByPostId) ? data.commentsByPostId : new Map();

        postById.forEach(post => {
          if (!post) return;
          if (isKnownUtilityBot(post._author || post.author || '')) return;
          const sub = String(post.subreddit || 'otros');
          if (subFilter !== null && !subFilter.has(sub.toLowerCase())) return;
          const ts = post.created_utc || 0;
          if (!ts) return;
          if (fromTs !== null && ts < fromTs) return;
          if (toTs !== null && ts > toTs) return;
          const dateKey = utcToArtIsoDate(ts);
          if (dateKey) addToDate(dateKey, 1, 0);
        });

        commentsByPostId.forEach((comments, pid) => {
          if (!Array.isArray(comments)) return;
          const parentPost = pid ? postById.get(pid) : null;
          const fallbackSub = (parentPost && parentPost.subreddit) ? parentPost.subreddit : 'otros';

          for (let i = 0; i < comments.length; i++) {
            const c = comments[i];
            if (!c) continue;
            if (isKnownUtilityBot(c.author || c._author || '')) continue;
            const sub = String(c.subreddit || fallbackSub);
            if (subFilter !== null && !subFilter.has(sub.toLowerCase())) continue;
            const ts = c.created_utc || 0;
            if (!ts) continue;
            if (fromTs !== null && ts < fromTs) return;
            if (toTs !== null && ts > toTs) return;
            const dateKey = utcToArtIsoDate(ts);
            if (dateKey) addToDate(dateKey, 0, 1);
          }
        });
      }
    }

    const activeDates = Object.keys(byDate).sort();
    const minActiveDate = activeDates.length > 0 ? activeDates[0] : '';
    const maxActiveDate = activeDates.length > 0 ? activeDates[activeDates.length - 1] : '';

    let minDate = '';
    let maxDate = '';
    if (activeDates.length > 0) {
      minDate = cleanFrom || minActiveDate;
      maxDate = cleanTo || maxActiveDate;
      if (minDate > maxDate) {
        minDate = minActiveDate;
        maxDate = maxActiveDate;
      }
    } else if (cleanFrom && cleanTo && !(subFilter !== null && subFilter.size === 0)) {
      minDate = cleanFrom;
      maxDate = cleanTo;
    }

    const seriesDates = (minDate && maxDate) ? enumerateArtIsoDates(minDate, maxDate) : new Array(0);
    const len = seriesDates.length;
    const postVals = new Uint32Array(len);
    const commentVals = new Uint32Array(len);
    const totalVals = new Uint32Array(len);

    for (let i = 0; i < len; i++) {
      const rec = byDate[seriesDates[i]];
      if (rec) {
        postVals[i] = rec.posts;
        commentVals[i] = rec.comments;
        totalVals[i] = rec.total;
      }
    }

    const postsStats = analyzeDailySeriesMetric(postVals, seriesDates);
    const commentsStats = analyzeDailySeriesMetric(commentVals, seriesDates);
    const combinedStats = analyzeDailySeriesMetric(totalVals, seriesDates);

    const series = new Array(len);
    for (let i = 0; i < len; i++) {
      const date = seriesDates[i];
      const dayIdx = isoDateToArtDayIdx(date);
      series[i] = {
        date,
        dayIdx,
        dayLabel: dayIdx >= 0 ? HEATMAP_DAY_LABELS[dayIdx] : '',
        posts: postVals[i],
        comments: commentVals[i],
        total: totalVals[i],
        postLevel: postsStats.levels[i],
        commentLevel: commentsStats.levels[i],
        totalLevel: combinedStats.levels[i]
      };
    }

    return {
      byDate,
      activeDates,
      series,
      minDate,
      maxDate,
      minActiveDate,
      maxActiveDate,
      calendarDaysCount: len,
      activeDaysCount: activeDates.length,
      posts: postsStats,
      comments: commentsStats,
      combined: combinedStats,
      usedPrecomputedIndex,
      dateFrom: cleanFrom,
      dateTo: cleanTo,
      fromTs,
      toTs,
      datesSwapped
    };
  }

  /**
   * Construye el texto del tooltip enriquecido para una celda (Día + Hora) con conteo,
   * porcentaje sobre el total y comparación relativa frente al promedio horario semanal.
   */
  function buildCellTooltipText(dayIdx, hour, count, total, avgPerSlot, nounSingular, nounPlural) {
    const dayName = HEATMAP_DAY_FULL[dayIdx] || '';
    const hStr = pad2(hour);
    const label = count === 1 ? nounSingular : nounPlural;
    if (!total || total <= 0) {
      return `${dayName} ${hStr}:00–${hStr}:59 ART: 0 ${nounPlural}`;
    }
    const pct = ((count / total) * 100).toFixed(count > 0 && (count / total) * 100 < 0.1 ? 2 : 1);
    let vsAvg = '';
    if (avgPerSlot > 0) {
      if (count === 0) {
        vsAvg = ' · Sin actividad (0× prom.)';
      } else {
        const mult = count / avgPerSlot;
        vsAvg = ` · ${mult.toFixed(1)}× el promedio horario`;
      }
    }
    return `${dayName} ${hStr}:00–${hStr}:59 ART: ${count.toLocaleString()} ${label} (${pct}% del total)${vsAvg}`;
  }

  function formatIsoToDisplayDate(isoDate) {
    if (typeof isoDate !== 'string' || isoDate.length < 10) return isoDate || '';
    return `${isoDate.slice(8, 10)}/${isoDate.slice(5, 7)}/${isoDate.slice(0, 4)}`;
  }

  function formatCalendarSingleCount(val, compact = false) {
    const n = Number(val) || 0;
    if (n <= 0) return '0';
    if (!compact && n < 10000) return String(n);
    return formatCompactCount(n) || '0';
  }

  /**
   * Formatea el conteo de calendario según los toggles activos sin sumar Posts + Comentarios:
   * - Solo Posts: "150" (o "" en celda si es 0 y emptyWhenZero=true)
   * - Solo Comentarios: "1000" (o "" en celda si es 0 y emptyWhenZero=true)
   * - Ambos ('combo'): "150/1000" (o "" en celda si ambos son 0 y emptyWhenZero=true)
   */
  function formatCalendarMetricText(posts, comments, metricMode, options = {}) {
    const p = Number(posts) || 0;
    const c = Number(comments) || 0;
    const compact = Boolean(options.compact);
    const emptyWhenZero = Boolean(options.emptyWhenZero);

    if (metricMode === 'posts') {
      if (emptyWhenZero && p <= 0) return '';
      return formatCalendarSingleCount(p, compact);
    }
    if (metricMode === 'comments') {
      if (emptyWhenZero && c <= 0) return '';
      return formatCalendarSingleCount(c, compact);
    }
    if (emptyWhenZero && p <= 0 && c <= 0) return '';
    return `${formatCalendarSingleCount(p, compact)}/${formatCalendarSingleCount(c, compact)}`;
  }

  function buildCalendarDayTooltipText(dayCell, metricMode, stats) {
    if (!dayCell) return '';
    const dayName = HEATMAP_DAY_FULL[dayCell.dayIdx] || '';
    const dStr = formatIsoToDisplayDate(dayCell.date);
    if (!dayCell.inRange) {
      return `${dayName} ${dStr} ART: fuera del período disponible o filtrado`;
    }

    const pLbl = dayCell.posts === 1 ? 'publicación' : 'publicaciones';
    const cLbl = dayCell.comments === 1 ? 'comentario' : 'comentarios';

    if (metricMode === 'combo') {
      const slashVal = formatCalendarMetricText(dayCell.posts, dayCell.comments, 'combo');
      if (dayCell.posts <= 0 && dayCell.comments <= 0) {
        return `${dayName} ${dStr} ART: 0/0 (0 publicaciones · 0 comentarios) · Sin actividad`;
      }
      return `${dayName} ${dStr} ART: ${slashVal} (${dayCell.posts.toLocaleString()} ${pLbl} · ${dayCell.comments.toLocaleString()} ${cLbl})`;
    }

    const val = metricMode === 'posts' ? dayCell.posts : dayCell.comments;
    const total = stats ? stats.total : 0;
    const avgPerCalDay = stats ? stats.avgPerCalendarDay : 0;
    const nounSingular = metricMode === 'posts' ? 'publicación' : 'comentario';
    const nounPlural = metricMode === 'posts' ? 'publicaciones' : 'comentarios';
    const label = val === 1 ? nounSingular : nounPlural;

    if (!total || total <= 0) {
      return `${dayName} ${dStr} ART: 0 ${nounPlural}`;
    }

    const pct = ((val / total) * 100).toFixed(val > 0 && (val / total) * 100 < 0.1 ? 2 : 1);
    let vsAvg = '';
    if (avgPerCalDay > 0) {
      if (val === 0) {
        vsAvg = ' · Sin actividad (0× prom.)';
      } else {
        vsAvg = ` · ${(val / avgPerCalDay).toFixed(1)}× el promedio diario`;
      }
    }

    return `${dayName} ${dStr} ART: ${val.toLocaleString()} ${label} (${pct}% del período)${vsAvg}`;
  }

  /**
   * Construye el modelo de vista de calendario mensual/anual a partir del resultado de computeDailySubredditActivity:
   * - < 365 días calendario: granularidad 'month' con tarjetas tituladas "Mes Año" en orden cronológico.
   * - >= 365 días calendario: granularidad 'year' con bloques titulados "Año" y los 12 meses Ene..Dic en cada año.
   * - Mantiene escala relativa única (niveles 0..4) sobre todo el período filtrado según los toggles activos.
   */
  function buildCalendarViewModel(dailyResult, metricOptions = {}) {
    let includePosts = metricOptions.includePosts !== false;
    let includeComments = metricOptions.includeComments !== false;
    if (!includePosts && !includeComments) {
      includePosts = true;
      includeComments = true;
    }

    let metricMode = 'combo';
    let levelPrefix = 'act-combo-lvl';
    let nounSingular = 'actividad';
    let nounPlural = 'actividades';

    if (includePosts && !includeComments) {
      metricMode = 'posts';
      levelPrefix = 'act-post-lvl';
      nounSingular = 'publicación';
      nounPlural = 'publicaciones';
    } else if (!includePosts && includeComments) {
      metricMode = 'comments';
      levelPrefix = 'act-comm-lvl';
      nounSingular = 'comentario';
      nounPlural = 'comentarios';
    }

    const stats = !dailyResult
      ? null
      : (metricMode === 'posts' ? dailyResult.posts : (metricMode === 'comments' ? dailyResult.comments : dailyResult.combined));

    if (!dailyResult || !dailyResult.minDate || !dailyResult.maxDate || dailyResult.calendarDaysCount <= 0) {
      return {
        granularity: 'month',
        metricMode,
        includePosts,
        includeComments,
        levelPrefix,
        nounSingular,
        nounPlural,
        stats,
        postsStats: dailyResult ? dailyResult.posts : null,
        commentsStats: dailyResult ? dailyResult.comments : null,
        byDate: Object.create(null),
        calendarDaysCount: 0,
        months: new Array(0),
        years: new Array(0)
      };
    }

    const seriesByDate = Object.create(null);
    const series = dailyResult.series || [];
    for (let i = 0; i < series.length; i++) {
      seriesByDate[series[i].date] = series[i];
    }

    const startYear = Number(dailyResult.minDate.slice(0, 4));
    const startMonth = Number(dailyResult.minDate.slice(5, 7));
    const endYear = Number(dailyResult.maxDate.slice(0, 4));
    const endMonth = Number(dailyResult.maxDate.slice(5, 7));

    const granularity = dailyResult.calendarDaysCount >= 365 ? 'year' : 'month';

    function buildSingleMonth(year, month) {
      const monthName = CALENDAR_MONTH_NAMES[month - 1] || '';
      const ymPrefix = `${year}-${pad2(month)}`;
      const firstIso = `${ymPrefix}-01`;
      const leadingPad = Math.max(0, isoDateToArtDayIdx(firstIso));
      const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const totalCells = Math.ceil((leadingPad + daysInMonth) / 7) * 7;
      const weeksCount = totalCells / 7;
      const weeks = new Array(weeksCount);

      let monthValue = 0;
      let monthPosts = 0;
      let monthComments = 0;
      let monthActiveDays = 0;
      let inRangeDays = 0;

      for (let w = 0; w < weeksCount; w++) {
        const row = new Array(7);
        for (let d = 0; d < 7; d++) {
          const cellIdx = w * 7 + d;
          const dayOfMonth = cellIdx - leadingPad + 1;
          if (dayOfMonth < 1 || dayOfMonth > daysInMonth) {
            row[d] = null;
            continue;
          }
          const iso = `${ymPrefix}-${pad2(dayOfMonth)}`;
          const entry = seriesByDate[iso] || null;
          const inRange = Boolean(entry);
          const posts = entry ? entry.posts : 0;
          const comments = entry ? entry.comments : 0;
          const total = entry ? entry.total : 0;
          const value = metricMode === 'posts' ? posts : (metricMode === 'comments' ? comments : total);
          const level = !inRange
            ? 0
            : (metricMode === 'posts' ? entry.postLevel : (metricMode === 'comments' ? entry.commentLevel : entry.totalLevel));
          const isPeak = Boolean(inRange && stats && stats.peakDate && stats.peakDate.date === iso && value > 0);

          if (inRange) {
            inRangeDays++;
            monthValue += value;
            monthPosts += posts;
            monthComments += comments;
            if (value > 0) monthActiveDays++;
          }

          row[d] = {
            date: iso,
            dayOfMonth,
            dayIdx: d,
            inRange,
            posts,
            comments,
            total,
            value,
            level,
            isPeak
          };
        }
        weeks[w] = row;
      }

      return {
        year,
        month,
        monthName,
        titleMonthYear: `${monthName} ${year}`,
        weeks,
        inRangeDays,
        monthActiveDays,
        monthValue,
        monthPosts,
        monthComments
      };
    }

    if (granularity === 'year') {
      const yearsCount = endYear - startYear + 1;
      const years = new Array(yearsCount);
      for (let idx = 0; idx < yearsCount; idx++) {
        const y = startYear + idx;
        const yearMonths = new Array(12);
        let yearValue = 0;
        let yearPosts = 0;
        let yearComments = 0;
        let yearActiveDays = 0;
        for (let m = 1; m <= 12; m++) {
          const mObj = buildSingleMonth(y, m);
          yearMonths[m - 1] = mObj;
          yearValue += mObj.monthValue;
          yearPosts += mObj.monthPosts;
          yearComments += mObj.monthComments;
          yearActiveDays += mObj.monthActiveDays;
        }
        years[idx] = {
          year: y,
          titleYear: String(y),
          months: yearMonths,
          yearValue,
          yearPosts,
          yearComments,
          yearActiveDays
        };
      }

      return {
        granularity: 'year',
        metricMode,
        includePosts,
        includeComments,
        levelPrefix,
        nounSingular,
        nounPlural,
        stats,
        postsStats: dailyResult.posts,
        commentsStats: dailyResult.comments,
        byDate: dailyResult.byDate || Object.create(null),
        calendarDaysCount: dailyResult.calendarDaysCount,
        months: new Array(0),
        years
      };
    }

    const totalMonths = (endYear - startYear) * 12 + (endMonth - startMonth) + 1;
    const months = new Array(totalMonths);
    let curY = startYear;
    let curM = startMonth;
    for (let i = 0; i < totalMonths; i++) {
      months[i] = buildSingleMonth(curY, curM);
      curM++;
      if (curM > 12) {
        curM = 1;
        curY++;
      }
    }

    return {
      granularity: 'month',
      metricMode,
      includePosts,
      includeComments,
      levelPrefix,
      nounSingular,
      nounPlural,
      stats,
      postsStats: dailyResult.posts,
      commentsStats: dailyResult.comments,
      byDate: dailyResult.byDate || Object.create(null),
      calendarDaysCount: dailyResult.calendarDaysCount,
      months,
      years: new Array(0)
    };
  }

  const Engine = {
    HEATMAP_DAY_LABELS,
    HEATMAP_DAY_SHORT,
    HEATMAP_DAY_FULL,
    CALENDAR_MONTH_NAMES,
    KNOWN_UTILITY_BOTS,
    isKnownUtilityBot,
    utcToArtSlot,
    utcToArtDayHour,
    utcToArtIsoDate,
    isoDateToArtDayIdx,
    enumerateArtIsoDates,
    parseArtDateRange,
    formatHourBandLabel,
    formatCompactCount,
    formatIsoToDisplayDate,
    formatCalendarMetricText,
    computeRelativeHeatmapLevel,
    analyzeMatrix168,
    buildActivityIndex,
    buildDailyActivityIndex,
    computeSubredditActivity,
    computeDailySubredditActivity,
    buildCalendarViewModel,
    buildCellTooltipText,
    buildCalendarDayTooltipText
  };

  window.RedditActivityEngine = Engine;

  // =========================================================================
  // Controlador UI de la Pestaña "🕒 Actividad" (#sectionActivity)
  // =========================================================================
  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isHourIn3hBand(hour, band) {
    if (!band) return false;
    const s = band.startHour;
    return hour === s || hour === (s + 1) % 24 || hour === (s + 2) % 24;
  }

  function initActivityController() {
    const sectionActivity = document.getElementById('sectionActivity');
    if (!sectionActivity) return;

    const headingTitle       = document.getElementById('activityHeadingTitle');
    const headingSubtitle    = document.getElementById('activityHeadingSubtitle');
    const syncFeedBtn        = document.getElementById('activitySyncFeedBtn');
    const toggleValuesBtn    = document.getElementById('activityToggleValuesBtn');
    const subMultiWrap       = document.getElementById('activitySubMultiWrap');
    const subMultiBtn        = document.getElementById('activitySubMultiBtn');
    const subMultiLabel      = document.getElementById('activitySubMultiLabel');
    const subMultiPanel      = document.getElementById('activitySubMultiPanel');
    const subsAllBtn         = document.getElementById('activitySubsAllBtn');
    const subsNoneBtn        = document.getElementById('activitySubsNoneBtn');
    const subCheckboxes      = document.getElementById('activitySubCheckboxes');
    const dateFromInput      = document.getElementById('activityDateFrom');
    const dateToInput        = document.getElementById('activityDateTo');
    const clearDatesBtn      = document.getElementById('activityClearDatesBtn');
    const overviewBar        = document.getElementById('activityOverviewBar');
    const emptyState         = document.getElementById('activityEmptyState');
    const emptyIcon          = document.getElementById('activityEmptyIcon');
    const emptyTitle         = document.getElementById('activityEmptyTitle');
    const emptyDesc          = document.getElementById('activityEmptyDesc');
    const panelsWrap         = document.getElementById('activityPanelsWrap');
    const postsInsights      = document.getElementById('activityPostsInsights');
    const postsGridWrap      = document.getElementById('activityPostsGridWrap');
    const postsHoverInfo     = document.getElementById('activityPostsHoverInfo');
    const commentsInsights   = document.getElementById('activityCommentsInsights');
    const commentsGridWrap   = document.getElementById('activityCommentsGridWrap');
    const commentsHoverInfo  = document.getElementById('activityCommentsHoverInfo');

    const calendarWrap           = document.getElementById('activityCalendarWrap');
    const calendarCard           = document.getElementById('activityCalendarCard');
    const calTogglePostsBtn      = document.getElementById('activityCalTogglePostsBtn');
    const calToggleCommentsBtn   = document.getElementById('activityCalToggleCommentsBtn');
    const calendarLegend         = document.getElementById('activityCalendarLegend');
    const calendarInsights       = document.getElementById('activityCalendarInsights');
    const calendarGridWrap       = document.getElementById('activityCalendarGridWrap');
    const calendarHoverInfo      = document.getElementById('activityCalendarHoverInfo');

    const SHOW_VALUES_KEY = 'reddit_feed_viewer_activity_show_values';
    const DEFAULT_HOVER_HINT = 'Pasá el cursor sobre una celda para inspeccionar su detalle horario.';
    const DEFAULT_CAL_HOVER_HINT = 'Pasá el cursor sobre un día del calendario para inspeccionar su actividad.';

    let allAvailableSubs = [];
    let selectedSubs = new Set();
    let showCellValues = false;
    let viewMode = 'daily'; // 'daily' | 'calendar'
    let calIncludePosts = true;
    let calIncludeComments = true;
    let needsRender = true;
    let postsTableCache = null;
    let commentsTableCache = null;

    try {
      if (window.localStorage && window.localStorage.getItem(SHOW_VALUES_KEY) === 'true') {
        showCellValues = true;
      }
    } catch (_) {}

    function syncShowValuesUI() {
      if (toggleValuesBtn) {
        toggleValuesBtn.classList.toggle('active', showCellValues);
        toggleValuesBtn.setAttribute('aria-pressed', showCellValues ? 'true' : 'false');
      }
      if (panelsWrap) {
        panelsWrap.classList.toggle('show-cell-values', showCellValues);
      }
      if (calendarWrap) {
        calendarWrap.classList.toggle('show-cell-values', showCellValues);
      }
    }

    function syncViewModeHeaderUI() {
      const isCal = viewMode === 'calendar';
      if (headingTitle) {
        headingTitle.textContent = isCal
          ? '📅 Actividad por Calendario'
          : '🕒 Actividad Semanal por Subreddit';
      }
      if (headingSubtitle) {
        headingSubtitle.textContent = isCal
          ? 'Mapa de calor por fecha natural en Hora Argentina (ART UTC-3) con escala relativa unificada en todo el período filtrado (excluye bots conocidos)'
          : 'Mapas de calor de publicaciones y comentarios en Hora Argentina (ART UTC-3) para detectar bandas pico y valle (excluye bots conocidos)';
      }
      if (emptyIcon) emptyIcon.textContent = isCal ? '📅' : '🕒';
      if (emptyTitle) emptyTitle.textContent = isCal ? 'Actividad por Calendario' : 'Actividad Horaria y Semanal';
      if (emptyDesc) {
        emptyDesc.innerHTML = isCal
          ? 'Cargá un archivo <code>perfiles_usuarios.json</code> para inspeccionar la evolución día por día en el calendario mensual o anual.'
          : 'Cargá un archivo <code>perfiles_usuarios.json</code> para inspeccionar en qué días y bandas horarias se concentran las publicaciones y los comentarios.';
      }
    }

    function syncCalendarMetricUI(levelPrefix, metricMode) {
      if (calTogglePostsBtn) {
        calTogglePostsBtn.classList.toggle('active', calIncludePosts);
        calTogglePostsBtn.setAttribute('aria-pressed', calIncludePosts ? 'true' : 'false');
      }
      if (calToggleCommentsBtn) {
        calToggleCommentsBtn.classList.toggle('active', calIncludeComments);
        calToggleCommentsBtn.setAttribute('aria-pressed', calIncludeComments ? 'true' : 'false');
      }
      if (calendarCard) {
        calendarCard.classList.toggle('is-combo', metricMode === 'combo');
        calendarCard.classList.toggle('is-posts', metricMode === 'posts');
        calendarCard.classList.toggle('is-comments', metricMode === 'comments');
      }
      if (calendarLegend) {
        calendarLegend.innerHTML = `
          <span>0</span>
          <span class="hm-cell hm-lvl-0"></span>
          <span>Valle</span>
          <span class="hm-cell ${levelPrefix}-1"></span>
          <span class="hm-cell ${levelPrefix}-2"></span>
          <span class="hm-cell ${levelPrefix}-3"></span>
          <span class="hm-cell ${levelPrefix}-4"></span>
          <span>Pico</span>
        `;
      }
    }

    function isSectionVisible() {
      return !sectionActivity.classList.contains('hidden');
    }

    function getApiData() {
      if (window.RedditFeedViewerAPI && typeof window.RedditFeedViewerAPI.getData === 'function') {
        return window.RedditFeedViewerAPI.getData();
      }
      return null;
    }

    function hasLoadedDataset(data) {
      if (!data) return false;
      return Boolean(
        (data.postById && data.postById.size > 0) ||
        (data.commentsByPostId && data.commentsByPostId.size > 0) ||
        (data.allProfiles && data.allProfiles.length > 0)
      );
    }

    function closeSubDropdown() {
      if (subMultiPanel) subMultiPanel.classList.add('hidden');
      if (subMultiBtn) subMultiBtn.setAttribute('aria-expanded', 'false');
    }

    function updateSubMultiLabel() {
      if (!subMultiLabel) return;
      const total = allAvailableSubs.length;
      const count = selectedSubs.size;
      if (total === 0) {
        subMultiLabel.textContent = 'Sin comunidades';
      } else if (count === total) {
        subMultiLabel.textContent = `Todas (${total})`;
      } else if (count === 0) {
        subMultiLabel.textContent = 'Ninguna seleccionada';
      } else if (count === 1) {
        const onlySub = Array.from(selectedSubs)[0];
        subMultiLabel.textContent = `r/${onlySub}`;
      } else {
        subMultiLabel.textContent = `${count} de ${total} comunidades`;
      }
    }

    function syncCheckboxesDOM() {
      if (!subCheckboxes) return;
      const boxes = subCheckboxes.querySelectorAll('input[type="checkbox"]');
      boxes.forEach(chk => {
        chk.checked = selectedSubs.has(chk.value);
      });
    }

    function rebuildSubCheckboxes(data) {
      if (!subCheckboxes) return;
      subCheckboxes.innerHTML = '';

      const subsSet = new Set();
      if (data && data.availableSubreddits) {
        data.availableSubreddits.forEach(s => { if (s) subsSet.add(s); });
      }
      if (data && data.activityBySub) {
        data.activityBySub.forEach((_, s) => { if (s) subsSet.add(s); });
      }

      allAvailableSubs = Array.from(subsSet).sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' }));

      if (allAvailableSubs.length === 0) {
        const emptyHint = document.createElement('p');
        emptyHint.className = 'sidebar-empty-hint';
        emptyHint.textContent = 'Cargá un archivo JSON para listar comunidades.';
        subCheckboxes.appendChild(emptyHint);
        selectedSubs.clear();
        updateSubMultiLabel();
        return;
      }

      allAvailableSubs.forEach(sub => {
        const bucket = (data && data.activityBySub) ? data.activityBySub.get(sub) : null;
        const totalActs = bucket ? (bucket.totalPosts + bucket.totalComments) : 0;

        const row = document.createElement('label');
        row.className = 'multi-select-option';

        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.value = sub;
        chk.checked = selectedSubs.has(sub);
        chk.addEventListener('change', () => {
          if (chk.checked) selectedSubs.add(sub);
          else selectedSubs.delete(sub);
          updateSubMultiLabel();
          requestRender();
        });

        const txt = document.createElement('span');
        txt.className = 'multi-select-opt-name';
        txt.textContent = `r/${sub}`;

        const badge = document.createElement('span');
        badge.className = 'multi-select-opt-count';
        badge.textContent = totalActs.toLocaleString();

        row.appendChild(chk);
        row.appendChild(txt);
        row.appendChild(badge);
        subCheckboxes.appendChild(row);
      });

      updateSubMultiLabel();
    }

    function applyFilterSnapshot(snapshot) {
      if (!snapshot) return;
      const hasSubSelection = snapshot.subreddits &&
        ((snapshot.subreddits instanceof Set && snapshot.subreddits.size > 0) ||
         (Array.isArray(snapshot.subreddits) && snapshot.subreddits.length > 0));
      if (allAvailableSubs.length > 0 && hasSubSelection) {
        const lowerWanted = new Set(Array.from(snapshot.subreddits, s => String(s).toLowerCase()));
        selectedSubs = new Set(allAvailableSubs.filter(s => lowerWanted.has(s.toLowerCase())));
      } else {
        selectedSubs = new Set(allAvailableSubs);
      }
      if (dateFromInput) dateFromInput.value = snapshot.dateFrom || '';
      if (dateToInput) dateToInput.value = snapshot.dateTo || '';
      syncCheckboxesDOM();
      updateSubMultiLabel();
    }

    function ensureHeatmapTable(containerEl, captionText, hoverReadoutEl) {
      const table = document.createElement('table');
      table.className = 'activity-hm-table';

      const caption = document.createElement('caption');
      caption.className = 'visually-hidden';
      caption.textContent = captionText;
      table.appendChild(caption);

      const thead = document.createElement('thead');
      const headRow = document.createElement('tr');

      const cornerTh = document.createElement('th');
      cornerTh.scope = 'col';
      cornerTh.className = 'act-hm-corner';
      cornerTh.textContent = 'Día \\ h';
      headRow.appendChild(cornerTh);

      const hourThs = new Array(24);
      for (let h = 0; h < 24; h++) {
        const th = document.createElement('th');
        th.scope = 'col';
        th.className = 'act-hm-hour-th';
        th.textContent = pad2(h);
        th.title = `Franja ${pad2(h)}:00–${pad2(h)}:59 ART`;
        hourThs[h] = th;
        headRow.appendChild(th);
      }

      const daySumTh = document.createElement('th');
      daySumTh.scope = 'col';
      daySumTh.className = 'act-hm-total-col-th';
      daySumTh.textContent = 'Σ Día';
      daySumTh.title = 'Total acumulado por día de la semana';
      headRow.appendChild(daySumTh);

      thead.appendChild(headRow);
      table.appendChild(thead);

      const tbody = document.createElement('tbody');
      const dataCells = Array.from({ length: 7 }, () => new Array(24));
      const dataValSpans = Array.from({ length: 7 }, () => new Array(24));
      const dayRowThs = new Array(7);
      const dayTotalTds = new Array(7);

      for (let d = 0; d < 7; d++) {
        const tr = document.createElement('tr');

        const dayTh = document.createElement('th');
        dayTh.scope = 'row';
        dayTh.className = 'act-hm-day-th';
        dayTh.textContent = HEATMAP_DAY_LABELS[d];
        dayTh.title = HEATMAP_DAY_FULL[d];
        dayRowThs[d] = dayTh;
        tr.appendChild(dayTh);

        for (let h = 0; h < 24; h++) {
          const td = document.createElement('td');
          td.className = 'act-hm-td hm-lvl-0';
          const valSpan = document.createElement('span');
          valSpan.className = 'act-hm-val';
          td.appendChild(valSpan);
          if (hoverReadoutEl) {
            td.addEventListener('mouseenter', () => {
              if (td.title) hoverReadoutEl.textContent = td.title;
            });
          }
          dataCells[d][h] = td;
          dataValSpans[d][h] = valSpan;
          tr.appendChild(td);
        }

        const sumTd = document.createElement('td');
        sumTd.className = 'act-hm-day-total';
        if (hoverReadoutEl) {
          sumTd.addEventListener('mouseenter', () => {
            if (sumTd.title) hoverReadoutEl.textContent = sumTd.title;
          });
        }
        dayTotalTds[d] = sumTd;
        tr.appendChild(sumTd);

        tbody.appendChild(tr);
      }
      table.appendChild(tbody);

      const tfoot = document.createElement('tfoot');
      const footRow = document.createElement('tr');

      const footTh = document.createElement('th');
      footTh.scope = 'row';
      footTh.className = 'act-hm-foot-th';
      footTh.textContent = 'Σ Hora';
      footTh.title = 'Total acumulado semanal en cada hora del día';
      footRow.appendChild(footTh);

      const hourTotalTds = new Array(24);
      for (let h = 0; h < 24; h++) {
        const hTd = document.createElement('td');
        hTd.className = 'act-hm-hour-total';
        if (hoverReadoutEl) {
          hTd.addEventListener('mouseenter', () => {
            if (hTd.title) hoverReadoutEl.textContent = hTd.title;
          });
        }
        hourTotalTds[h] = hTd;
        footRow.appendChild(hTd);
      }

      const grandTotalTd = document.createElement('td');
      grandTotalTd.className = 'act-hm-grand-total';
      footRow.appendChild(grandTotalTd);

      tfoot.appendChild(footRow);
      table.appendChild(tfoot);

      if (hoverReadoutEl) {
        table.addEventListener('mouseleave', () => {
          hoverReadoutEl.textContent = DEFAULT_HOVER_HINT;
        });
      }

      containerEl.innerHTML = '';
      containerEl.appendChild(table);

      return {
        table,
        hourThs,
        dayRowThs,
        dataCells,
        dataValSpans,
        dayTotalTds,
        hourTotalTds,
        grandTotalTd
      };
    }

    function renderBandInsights(containerEl, stats, nounSingular, nounPlural) {
      if (!containerEl) return;
      if (!stats || stats.total === 0) {
        containerEl.innerHTML = `<span class="activity-empty-pill">Sin ${escapeHtml(nounPlural)} en el filtro seleccionado.</span>`;
        return;
      }

      const pb = stats.peakBand3h;
      const vb = stats.valleyBand3h;
      const pc = stats.peakCell;

      let valleyDetailHtml = '';
      if (stats.activeSlotsCount === 168 && stats.valleyCell) {
        const vc = stats.valleyCell;
        valleyDetailHtml = `
          <div class="activity-insight-pill is-valley">
            <span class="activity-insight-kicker">⬇️ Celda valle</span>
            <strong>${escapeHtml(vc.dayLabel)} ${pad2(vc.hour)}:00h</strong>
            <span class="activity-insight-meta">${vc.count.toLocaleString()} (${vc.pct.toFixed(1)}%)</span>
          </div>
        `;
      } else {
        const zeroSlots = 168 - stats.activeSlotsCount;
        const va = stats.valleyActiveCell;
        const minActiveNote = va
          ? `mín. &gt;0: ${escapeHtml(va.dayLabel)} ${pad2(va.hour)}:00h (${va.count.toLocaleString()})`
          : 'sin celdas activas';
        valleyDetailHtml = `
          <div class="activity-insight-pill is-valley">
            <span class="activity-insight-kicker">⬇️ Cobertura y valle</span>
            <strong>${zeroSlots}/168h en cero</strong>
            <span class="activity-insight-meta">${minActiveNote}</span>
          </div>
        `;
      }

      containerEl.innerHTML = `
        <div class="activity-insight-pill is-peak">
          <span class="activity-insight-kicker">🔥 Franja 3h más activa</span>
          <strong>${escapeHtml(pb.label)}</strong>
          <span class="activity-insight-meta">${pb.count.toLocaleString()} ${pb.count === 1 ? escapeHtml(nounSingular) : escapeHtml(nounPlural)} (${pb.pct.toFixed(1)}%)</span>
        </div>
        <div class="activity-insight-pill is-valley">
          <span class="activity-insight-kicker">🌙 Franja 3h menos activa</span>
          <strong>${escapeHtml(vb.label)}</strong>
          <span class="activity-insight-meta">${vb.count.toLocaleString()} (${vb.pct.toFixed(1)}%)</span>
        </div>
        <div class="activity-insight-pill is-peak">
          <span class="activity-insight-kicker">⬆️ Celda pico</span>
          <strong>${escapeHtml(pc.dayLabel)} ${pad2(pc.hour)}:00h</strong>
          <span class="activity-insight-meta">${pc.count.toLocaleString()} (${pc.pct.toFixed(1)}%)</span>
        </div>
        ${valleyDetailHtml}
      `;
    }

    function renderHeatmapMatrix(cache, stats, levelPrefix, nounSingular, nounPlural) {
      if (!cache) return;
      const total = stats.total;
      const hasDistinctBands = Boolean(
        total > 0 &&
        stats.peakBand3h &&
        stats.valleyBand3h &&
        stats.peakBand3h.count > stats.valleyBand3h.count
      );
      const hasDistinctDays = Boolean(
        total > 0 &&
        stats.peakDay &&
        stats.valleyDay &&
        stats.peakDay.count > stats.valleyDay.count
      );

      for (let h = 0; h < 24; h++) {
        const isPeakCol = hasDistinctBands && isHourIn3hBand(h, stats.peakBand3h);
        const isValleyCol = hasDistinctBands && !isPeakCol && isHourIn3hBand(h, stats.valleyBand3h);

        const th = cache.hourThs[h];
        th.classList.toggle('is-peak-band', isPeakCol);
        th.classList.toggle('is-valley-band', isValleyCol);

        const hVal = stats.hourTotals[h];
        const hPct = total > 0 ? ((hVal / total) * 100).toFixed(1) : '0.0';
        const hTd = cache.hourTotalTds[h];
        hTd.textContent = hVal > 0 ? formatCompactCount(hVal) : '0';
        hTd.classList.toggle('is-peak-band', isPeakCol);
        hTd.classList.toggle('is-valley-band', isValleyCol);
        hTd.title = `Acumulado semanal ${pad2(h)}:00–${pad2(h)}:59 ART: ${hVal.toLocaleString()} ${hVal === 1 ? nounSingular : nounPlural} (${hPct}% del total)`;
      }

      for (let d = 0; d < 7; d++) {
        const dVal = stats.dayTotals[d];
        const dPct = total > 0 ? ((dVal / total) * 100).toFixed(1) : '0.0';
        const isPeakDay = hasDistinctDays && stats.peakDay.dayIdx === d;
        const isValleyDay = hasDistinctDays && !isPeakDay && stats.valleyDay.dayIdx === d;

        const dayTh = cache.dayRowThs[d];
        dayTh.classList.toggle('is-peak-day', isPeakDay);
        dayTh.classList.toggle('is-valley-day', isValleyDay);

        const sumTd = cache.dayTotalTds[d];
        sumTd.textContent = dVal > 0 ? formatCompactCount(dVal) : '0';
        sumTd.classList.toggle('is-peak-day', isPeakDay);
        sumTd.classList.toggle('is-valley-day', isValleyDay);
        sumTd.title = `Total ${HEATMAP_DAY_FULL[d]}: ${dVal.toLocaleString()} ${dVal === 1 ? nounSingular : nounPlural} (${dPct}% del total)`;

        const rowGrid = stats.grid[d];
        const rowLvls = stats.levels[d];

        for (let h = 0; h < 24; h++) {
          const val = rowGrid[h];
          const lvl = rowLvls[h];
          const td = cache.dataCells[d][h];
          const valSpan = cache.dataValSpans[d][h];

          const lvlClass = lvl === 0 ? 'hm-lvl-0' : `${levelPrefix}-${lvl}`;
          const isPeakCell = Boolean(total > 0 && stats.peakCell && stats.peakCell.dayIdx === d && stats.peakCell.hour === h);
          td.className = isPeakCell ? `act-hm-td ${lvlClass} is-peak-cell` : `act-hm-td ${lvlClass}`;
          td.title = buildCellTooltipText(d, h, val, total, stats.avgPerSlot, nounSingular, nounPlural);
          valSpan.textContent = formatCompactCount(val);
        }
      }

      cache.grandTotalTd.textContent = total > 0 ? formatCompactCount(total) : '0';
      cache.grandTotalTd.title = `Total general: ${total.toLocaleString()} ${total === 1 ? nounSingular : nounPlural}`;
    }

    function renderOverviewBar(result) {
      if (!overviewBar) return;
      const totalPosts = result.posts.total;
      const totalComments = result.comments.total;
      const ratioStr = totalPosts > 0 ? (totalComments / totalPosts).toFixed(1) : '—';

      let scopeLabel = '';
      if (selectedSubs.size === 0) {
        scopeLabel = 'Ninguna comunidad seleccionada';
      } else if (selectedSubs.size === allAvailableSubs.length) {
        scopeLabel = `Todas las comunidades (${allAvailableSubs.length})`;
      } else if (selectedSubs.size <= 3) {
        scopeLabel = Array.from(selectedSubs, s => `r/${escapeHtml(s)}`).join(', ');
      } else {
        scopeLabel = `${selectedSubs.size} de ${allAvailableSubs.length} comunidades`;
      }

      const rawFrom = dateFromInput ? dateFromInput.value.trim() : '';
      const rawTo = dateToInput ? dateToInput.value.trim() : '';
      let dateLabel = 'Todo el período disponible';
      if (rawFrom && rawTo) {
        dateLabel = result.datesSwapped ? `${escapeHtml(rawTo)} → ${escapeHtml(rawFrom)} (ordenado)` : `${escapeHtml(rawFrom)} → ${escapeHtml(rawTo)}`;
      } else if (rawFrom) {
        dateLabel = `Desde ${escapeHtml(rawFrom)}`;
      } else if (rawTo) {
        dateLabel = `Hasta ${escapeHtml(rawTo)}`;
      }

      overviewBar.innerHTML = `
        <span class="activity-kpi-chip"><strong>📍 Alcance:</strong> ${scopeLabel}</span>
        <span class="activity-kpi-chip"><strong>📅 Ventana:</strong> ${dateLabel}</span>
        <span class="activity-kpi-chip"><strong>📝 Posts:</strong> ${totalPosts.toLocaleString()}</span>
        <span class="activity-kpi-chip"><strong>💬 Comentarios:</strong> ${totalComments.toLocaleString()}</span>
        <span class="activity-kpi-chip"><strong>⚖️ Coms / Post:</strong> ${ratioStr}</span>
      `;
      overviewBar.classList.remove('hidden');
    }

    function renderCalendarInsights(containerEl, model) {
      if (!containerEl) return;
      const stats = model && model.stats ? model.stats : null;
      if (!stats || stats.total === 0 || model.calendarDaysCount === 0) {
        containerEl.innerHTML = `<span class="activity-empty-pill">Sin ${escapeHtml(model ? model.nounPlural : 'actividad')} en el filtro seleccionado.</span>`;
        return;
      }

      const isCombo = model.metricMode === 'combo';
      const byDate = model.byDate || Object.create(null);
      const pd = stats.peakDate;
      const calDays = model.calendarDaysCount;
      const actDays = stats.activeDaysCount;
      const covPct = calDays > 0 ? ((actDays / calDays) * 100).toFixed(1) : '0.0';

      function formatAvg(v) {
        return v.toFixed(v > 0 && v < 1 ? 2 : 1);
      }

      let peakMetaText = '';
      if (isCombo) {
        const pRec = byDate[pd.date] || { posts: 0, comments: 0 };
        peakMetaText = `${formatCalendarMetricText(pRec.posts, pRec.comments, 'combo')} (posts/coms)`;
      } else {
        peakMetaText = `${pd.count.toLocaleString()} ${pd.count === 1 ? escapeHtml(model.nounSingular) : escapeHtml(model.nounPlural)} (${pd.pct.toFixed(1)}%)`;
      }

      let avgStrongText = '';
      let avgMetaText = '';
      if (isCombo && model.postsStats && model.commentsStats) {
        const pCal = formatAvg(model.postsStats.avgPerCalendarDay);
        const cCal = formatAvg(model.commentsStats.avgPerCalendarDay);
        const pAct = actDays > 0 ? (model.postsStats.total / actDays).toFixed(1) : '0.0';
        const cAct = actDays > 0 ? (model.commentsStats.total / actDays).toFixed(1) : '0.0';
        avgStrongText = `${pCal}/${cCal} / día cal.`;
        avgMetaText = `${pAct}/${cAct} por día activo`;
      } else {
        avgStrongText = `${formatAvg(stats.avgPerCalendarDay)} / día cal.`;
        avgMetaText = `${stats.avgPerActiveDay.toFixed(1)} por cada día activo`;
      }

      let valleyHtml = '';
      if (actDays === calDays && stats.valleyDate) {
        const vd = stats.valleyDate;
        const vRec = byDate[vd.date] || { posts: 0, comments: 0 };
        const vMeta = isCombo
          ? `${formatCalendarMetricText(vRec.posts, vRec.comments, 'combo')} (posts/coms)`
          : `${vd.count.toLocaleString()} (${vd.pct.toFixed(1)}%)`;
        valleyHtml = `
          <div class="activity-insight-pill is-valley">
            <span class="activity-insight-kicker">⬇️ Día valle</span>
            <strong>${escapeHtml(vd.dayLabel)} ${escapeHtml(formatIsoToDisplayDate(vd.date))}</strong>
            <span class="activity-insight-meta">${vMeta}</span>
          </div>
        `;
      } else {
        const zeroDays = calDays - actDays;
        const va = stats.valleyActiveDate;
        let minActiveNote = 'sin días activos';
        if (va) {
          const vaRec = byDate[va.date] || { posts: 0, comments: 0 };
          const vaValStr = isCombo
            ? formatCalendarMetricText(vaRec.posts, vaRec.comments, 'combo')
            : va.count.toLocaleString();
          minActiveNote = `mín. &gt;0: ${escapeHtml(formatIsoToDisplayDate(va.date))} (${vaValStr})`;
        }
        valleyHtml = `
          <div class="activity-insight-pill is-valley">
            <span class="activity-insight-kicker">⬇️ Días sin actividad</span>
            <strong>${zeroDays.toLocaleString()} de ${calDays.toLocaleString()} días</strong>
            <span class="activity-insight-meta">${minActiveNote}</span>
          </div>
        `;
      }

      containerEl.innerHTML = `
        <div class="activity-insight-pill is-peak">
          <span class="activity-insight-kicker">🔥 Día pico</span>
          <strong>${escapeHtml(pd.dayLabel)} ${escapeHtml(formatIsoToDisplayDate(pd.date))}</strong>
          <span class="activity-insight-meta">${peakMetaText}</span>
        </div>
        <div class="activity-insight-pill is-peak">
          <span class="activity-insight-kicker">📅 Días con actividad</span>
          <strong>${actDays.toLocaleString()} / ${calDays.toLocaleString()} días</strong>
          <span class="activity-insight-meta">${covPct}% del calendario activo</span>
        </div>
        <div class="activity-insight-pill is-valley">
          <span class="activity-insight-kicker">📊 Promedio diario</span>
          <strong>${avgStrongText}</strong>
          <span class="activity-insight-meta">${avgMetaText}</span>
        </div>
        ${valleyHtml}
      `;
    }

    function buildCalendarMonthTable(monthObj, model, isCompact, hoverReadoutEl) {
      const table = document.createElement('table');
      table.className = isCompact ? 'act-cal-table is-compact' : 'act-cal-table';

      const caption = document.createElement('caption');
      caption.className = 'visually-hidden';
      caption.textContent = `Actividad diaria de ${monthObj.titleMonthYear} en Hora Argentina (ART UTC-3)`;
      table.appendChild(caption);

      const thead = document.createElement('thead');
      const headRow = document.createElement('tr');
      const labels = isCompact ? HEATMAP_DAY_SHORT : HEATMAP_DAY_LABELS;

      for (let d = 0; d < 7; d++) {
        const th = document.createElement('th');
        th.scope = 'col';
        th.className = 'act-cal-dow-th';
        th.textContent = labels[d];
        th.title = HEATMAP_DAY_FULL[d];
        headRow.appendChild(th);
      }
      thead.appendChild(headRow);
      table.appendChild(thead);

      const tbody = document.createElement('tbody');
      const weeks = monthObj.weeks;

      for (let w = 0; w < weeks.length; w++) {
        const tr = document.createElement('tr');
        const row = weeks[w];

        for (let d = 0; d < 7; d++) {
          const cell = row[d];
          if (!cell) {
            const padTd = document.createElement('td');
            padTd.className = 'act-cal-pad';
            padTd.setAttribute('aria-hidden', 'true');
            tr.appendChild(padTd);
            continue;
          }

          const td = document.createElement('td');
          td.dataset.date = cell.date;
          td.title = buildCalendarDayTooltipText(cell, model.metricMode, model.stats);

          if (!cell.inRange) {
            td.className = 'act-cal-td is-out-of-range';
          } else {
            const lvlClass = cell.level === 0 ? 'hm-lvl-0' : `${model.levelPrefix}-${cell.level}`;
            td.className = cell.isPeak ? `act-cal-td ${lvlClass} is-peak-cell` : `act-cal-td ${lvlClass}`;
            const valSpan = document.createElement('span');
            valSpan.className = 'act-hm-val act-cal-val';
            valSpan.textContent = formatCalendarMetricText(cell.posts, cell.comments, model.metricMode, {
              compact: isCompact,
              emptyWhenZero: true
            });
            td.appendChild(valSpan);
          }

          if (hoverReadoutEl) {
            td.addEventListener('mouseenter', () => {
              if (td.title) hoverReadoutEl.textContent = td.title;
            });
          }

          tr.appendChild(td);
        }

        tbody.appendChild(tr);
      }

      table.appendChild(tbody);
      return table;
    }

    function renderCalendarGrid(containerEl, model, hoverReadoutEl) {
      if (!containerEl) return;
      containerEl.innerHTML = '';

      if (!model || model.calendarDaysCount === 0) {
        const emptyBox = document.createElement('div');
        emptyBox.className = 'act-cal-empty-range';
        emptyBox.textContent = 'No hay fechas con actividad para los filtros seleccionados.';
        containerEl.appendChild(emptyBox);
        return;
      }

      if (model.granularity === 'year') {
        const yearsStack = document.createElement('div');
        yearsStack.className = 'act-cal-years-stack';

        for (let yIdx = 0; yIdx < model.years.length; yIdx++) {
          const yearObj = model.years[yIdx];
          const yearCard = document.createElement('section');
          yearCard.className = 'act-cal-year-block';
          yearCard.setAttribute('aria-label', `Año ${yearObj.titleYear}`);

          const yearHead = document.createElement('header');
          yearHead.className = 'act-cal-year-head';

          const yearTitle = document.createElement('h4');
          yearTitle.className = 'act-cal-year-title';
          yearTitle.textContent = yearObj.titleYear;

          const yearBadge = document.createElement('span');
          yearBadge.className = 'act-cal-period-badge';
          const yearCountStr = formatCalendarMetricText(yearObj.yearPosts, yearObj.yearComments, model.metricMode);
          yearBadge.textContent = `${yearCountStr} · ${yearObj.yearActiveDays}d activos`;
          yearBadge.title = model.metricMode === 'combo'
            ? `Año ${yearObj.titleYear}: ${yearObj.yearPosts.toLocaleString()} publicaciones / ${yearObj.yearComments.toLocaleString()} comentarios`
            : `Año ${yearObj.titleYear}: ${yearCountStr} ${yearObj.yearValue === 1 ? model.nounSingular : model.nounPlural}`;

          yearHead.appendChild(yearTitle);
          yearHead.appendChild(yearBadge);
          yearCard.appendChild(yearHead);

          const monthsGrid = document.createElement('div');
          monthsGrid.className = 'act-cal-year-months-grid';

          for (let m = 0; m < yearObj.months.length; m++) {
            const monthObj = yearObj.months[m];
            const miniCard = document.createElement('div');
            miniCard.className = monthObj.inRangeDays > 0
              ? 'act-cal-mini-month'
              : 'act-cal-mini-month is-outside-period';

            const miniHead = document.createElement('div');
            miniHead.className = 'act-cal-mini-month-head';

            const miniTitle = document.createElement('h5');
            miniTitle.className = 'act-cal-mini-month-title';
            miniTitle.textContent = monthObj.monthName;

            const miniCount = document.createElement('span');
            miniCount.className = 'act-cal-mini-month-count';
            miniCount.textContent = monthObj.inRangeDays > 0
              ? formatCalendarMetricText(monthObj.monthPosts, monthObj.monthComments, model.metricMode, { compact: true })
              : '—';

            miniHead.appendChild(miniTitle);
            miniHead.appendChild(miniCount);
            miniCard.appendChild(miniHead);
            miniCard.appendChild(buildCalendarMonthTable(monthObj, model, true, hoverReadoutEl));
            monthsGrid.appendChild(miniCard);
          }

          yearCard.appendChild(monthsGrid);
          yearsStack.appendChild(yearCard);
        }

        containerEl.appendChild(yearsStack);
      } else {
        const monthsCount = model.months.length;
        const grid = document.createElement('div');
        const colsModifier = monthsCount === 1
          ? 'is-single-month'
          : (monthsCount === 2 ? 'is-two-months' : 'is-multi-months');
        grid.className = `act-cal-months-grid ${colsModifier}`;

        for (let i = 0; i < monthsCount; i++) {
          const monthObj = model.months[i];
          const monthCard = document.createElement('section');
          monthCard.className = 'act-cal-month-card';
          monthCard.setAttribute('aria-label', monthObj.titleMonthYear);

          const mHead = document.createElement('header');
          mHead.className = 'act-cal-month-head';

          const mTitle = document.createElement('h4');
          mTitle.className = 'act-cal-month-title';
          mTitle.textContent = monthObj.titleMonthYear;

          const mBadge = document.createElement('span');
          mBadge.className = 'act-cal-period-badge';
          mBadge.textContent = formatCalendarMetricText(monthObj.monthPosts, monthObj.monthComments, model.metricMode);
          mBadge.title = model.metricMode === 'combo'
            ? `${monthObj.titleMonthYear}: ${monthObj.monthPosts.toLocaleString()} publicaciones / ${monthObj.monthComments.toLocaleString()} comentarios`
            : `${monthObj.titleMonthYear}: ${monthObj.monthValue.toLocaleString()} ${monthObj.monthValue === 1 ? model.nounSingular : model.nounPlural}`;

          mHead.appendChild(mTitle);
          mHead.appendChild(mBadge);
          monthCard.appendChild(mHead);
          monthCard.appendChild(buildCalendarMonthTable(monthObj, model, false, hoverReadoutEl));
          grid.appendChild(monthCard);
        }

        containerEl.appendChild(grid);
      }
    }

    function renderActivityView() {
      syncViewModeHeaderUI();
      const data = getApiData();
      if (!hasLoadedDataset(data)) {
        if (emptyState) emptyState.classList.remove('hidden');
        if (panelsWrap) panelsWrap.classList.add('hidden');
        if (calendarWrap) calendarWrap.classList.add('hidden');
        if (overviewBar) overviewBar.classList.add('hidden');
        needsRender = false;
        return;
      }

      if (emptyState) emptyState.classList.add('hidden');
      syncShowValuesUI();

      const filterOpts = {
        subreddits: selectedSubs.size === allAvailableSubs.length ? null : selectedSubs,
        dateFrom: dateFromInput ? dateFromInput.value : '',
        dateTo: dateToInput ? dateToInput.value : ''
      };

      if (viewMode === 'calendar') {
        if (panelsWrap) panelsWrap.classList.add('hidden');
        if (calendarWrap) calendarWrap.classList.remove('hidden');

        const dailyResult = computeDailySubredditActivity(data, filterOpts);
        const calModel = buildCalendarViewModel(dailyResult, {
          includePosts: calIncludePosts,
          includeComments: calIncludeComments
        });

        renderOverviewBar(dailyResult);
        syncCalendarMetricUI(calModel.levelPrefix, calModel.metricMode);
        renderCalendarInsights(calendarInsights, calModel);
        renderCalendarGrid(calendarGridWrap, calModel, calendarHoverInfo);
        if (calendarHoverInfo) calendarHoverInfo.textContent = DEFAULT_CAL_HOVER_HINT;
      } else {
        if (calendarWrap) calendarWrap.classList.add('hidden');
        if (panelsWrap) panelsWrap.classList.remove('hidden');

        if (!postsTableCache && postsGridWrap) {
          postsTableCache = ensureHeatmapTable(
            postsGridWrap,
            'Mapa de calor semanal de publicaciones por día y hora en Hora Argentina (ART UTC-3)',
            postsHoverInfo
          );
        }
        if (!commentsTableCache && commentsGridWrap) {
          commentsTableCache = ensureHeatmapTable(
            commentsGridWrap,
            'Mapa de calor semanal de comentarios por día y hora en Hora Argentina (ART UTC-3)',
            commentsHoverInfo
          );
        }

        const result = computeSubredditActivity(data, filterOpts);

        renderOverviewBar(result);
        renderBandInsights(postsInsights, result.posts, 'publicación', 'publicaciones');
        renderBandInsights(commentsInsights, result.comments, 'comentario', 'comentarios');
        renderHeatmapMatrix(postsTableCache, result.posts, 'act-post-lvl', 'publicación', 'publicaciones');
        renderHeatmapMatrix(commentsTableCache, result.comments, 'act-comm-lvl', 'comentario', 'comentarios');

        if (postsHoverInfo) postsHoverInfo.textContent = DEFAULT_HOVER_HINT;
        if (commentsHoverInfo) commentsHoverInfo.textContent = DEFAULT_HOVER_HINT;
      }

      needsRender = false;
    }

    function requestRender() {
      if (isSectionVisible()) {
        renderActivityView();
      } else {
        needsRender = true;
      }
    }

    // Eventos UI
    if (subMultiBtn && subMultiPanel) {
      subMultiBtn.addEventListener('click', e => {
        e.stopPropagation();
        const willOpen = subMultiPanel.classList.contains('hidden');
        subMultiPanel.classList.toggle('hidden', !willOpen);
        subMultiBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      });

      document.addEventListener('click', e => {
        if (subMultiWrap && typeof subMultiWrap.contains === 'function' && !subMultiWrap.contains(e.target)) {
          closeSubDropdown();
        }
      });

      document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && !subMultiPanel.classList.contains('hidden')) {
          closeSubDropdown();
          subMultiBtn.focus();
        }
      });
    }

    if (subsAllBtn) {
      subsAllBtn.addEventListener('click', () => {
        selectedSubs = new Set(allAvailableSubs);
        syncCheckboxesDOM();
        updateSubMultiLabel();
        requestRender();
      });
    }

    if (subsNoneBtn) {
      subsNoneBtn.addEventListener('click', () => {
        selectedSubs.clear();
        syncCheckboxesDOM();
        updateSubMultiLabel();
        requestRender();
      });
    }

    if (dateFromInput) {
      dateFromInput.addEventListener('change', requestRender);
    }
    if (dateToInput) {
      dateToInput.addEventListener('change', requestRender);
    }
    if (clearDatesBtn) {
      clearDatesBtn.addEventListener('click', () => {
        const hadDates = Boolean((dateFromInput && dateFromInput.value) || (dateToInput && dateToInput.value));
        if (dateFromInput) dateFromInput.value = '';
        if (dateToInput) dateToInput.value = '';
        if (hadDates) requestRender();
      });
    }

    if (syncFeedBtn) {
      syncFeedBtn.addEventListener('click', () => {
        if (window.RedditFeedViewerAPI && typeof window.RedditFeedViewerAPI.getFeedFilterState === 'function') {
          const feedState = window.RedditFeedViewerAPI.getFeedFilterState();
          if (feedState && feedState.hasGeneratedFeedOnce) {
            applyFilterSnapshot(feedState);
          } else {
            applyFilterSnapshot({ subreddits: null, dateFrom: '', dateTo: '' });
          }
          requestRender();
        }
      });
    }

    if (toggleValuesBtn) {
      toggleValuesBtn.addEventListener('click', () => {
        showCellValues = !showCellValues;
        try {
          if (window.localStorage) {
            window.localStorage.setItem(SHOW_VALUES_KEY, showCellValues ? 'true' : 'false');
          }
        } catch (_) {}
        syncShowValuesUI();
      });
    }

    if (calTogglePostsBtn) {
      calTogglePostsBtn.addEventListener('click', () => {
        if (calIncludePosts && !calIncludeComments) {
          // Impedir dejar ambos apagados: permutar a Comentarios
          calIncludePosts = false;
          calIncludeComments = true;
        } else {
          calIncludePosts = !calIncludePosts;
        }
        requestRender();
      });
    }

    if (calToggleCommentsBtn) {
      calToggleCommentsBtn.addEventListener('click', () => {
        if (calIncludeComments && !calIncludePosts) {
          // Impedir dejar ambos apagados: permutar a Publicaciones
          calIncludeComments = false;
          calIncludePosts = true;
        } else {
          calIncludeComments = !calIncludeComments;
        }
        requestRender();
      });
    }

    if (calendarGridWrap && calendarHoverInfo) {
      calendarGridWrap.addEventListener('mouseleave', () => {
        calendarHoverInfo.textContent = DEFAULT_CAL_HOVER_HINT;
      });
    }

    syncShowValuesUI();
    syncViewModeHeaderUI();
    syncCalendarMetricUI('act-combo-lvl', 'combo');

    window.RedditActivityController = {
      getViewMode() {
        return viewMode;
      },
      setViewMode(nextMode) {
        const normalized = nextMode === 'calendar' ? 'calendar' : 'daily';
        if (viewMode !== normalized) {
          viewMode = normalized;
          needsRender = true;
        }
        syncViewModeHeaderUI();
        if (isSectionVisible() && needsRender) {
          renderActivityView();
        }
      },
      onSectionVisible() {
        closeSubDropdown();
        if (needsRender) {
          renderActivityView();
        }
      },
      onDataReloaded() {
        const data = getApiData();
        rebuildSubCheckboxes(data);
        selectedSubs = new Set(allAvailableSubs);
        if (dateFromInput) dateFromInput.value = '';
        if (dateToInput) dateToInput.value = '';
        syncCheckboxesDOM();
        updateSubMultiLabel();
        needsRender = true;
        if (isSectionVisible()) {
          renderActivityView();
        }
      },
      onFeedFiltersApplied(feedSnapshot) {
        applyFilterSnapshot(feedSnapshot);
        needsRender = true;
        if (isSectionVisible()) {
          renderActivityView();
        }
      },
      onMemoryCleared() {
        closeSubDropdown();
        allAvailableSubs = [];
        selectedSubs.clear();
        if (dateFromInput) dateFromInput.value = '';
        if (dateToInput) dateToInput.value = '';
        if (subCheckboxes) {
          subCheckboxes.innerHTML = '<p class="sidebar-empty-hint">Cargá un archivo JSON para listar comunidades.</p>';
        }
        updateSubMultiLabel();
        if (overviewBar) {
          overviewBar.innerHTML = '';
          overviewBar.classList.add('hidden');
        }
        if (panelsWrap) panelsWrap.classList.add('hidden');
        if (calendarWrap) calendarWrap.classList.add('hidden');
        if (calendarGridWrap) calendarGridWrap.innerHTML = '';
        if (emptyState) emptyState.classList.remove('hidden');
        syncViewModeHeaderUI();
        needsRender = true;
      }
    };
  }

  initActivityController();
})();
