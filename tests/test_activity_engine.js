const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const VIEWER_DIR = path.resolve(__dirname, '..', 'viewer');
const ACTIVITY_JS = path.join(VIEWER_DIR, 'activity.js');
const APP_JS = path.join(VIEWER_DIR, 'app.js');
const INDEX_HTML = path.join(VIEWER_DIR, 'index.html');
const MINI_PERFILES = path.join(__dirname, 'fixtures', 'mini_perfiles.json');

function loadActivityEngine() {
  const code = fs.readFileSync(ACTIVITY_JS, 'utf-8');
  const sandbox = {
    window: {},
    document: { readyState: 'complete', getElementById: () => null, addEventListener: () => {} },
    globalThis: {},
    Map, Set, Array, Math, Date, Object, Number, String, Boolean, Intl,
    Uint8Array, Uint32Array, parseInt, parseFloat, isFinite
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);
  return sandbox.window.RedditActivityEngine;
}

function createLightweightAppSandbox() {
  const html = fs.readFileSync(INDEX_HTML, 'utf-8');
  const appCode = fs.readFileSync(APP_JS, 'utf-8');
  const instrumented = appCode.replace(
    'initTheme();',
    'window.__testHooks = { loadData, clearMemory }; initTheme();'
  );

  const elementsById = new Map();
  function createEl(tag = 'div', id = '') {
    const cls = new Set();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      id,
      type: '',
      value: '',
      checked: false,
      disabled: false,
      open: false,
      textContent: '',
      innerHTML: '',
      style: {},
      dataset: {},
      className: '',
      children,
      classList: {
        add: (...c) => c.forEach(x => cls.add(x)),
        remove: (...c) => c.forEach(x => cls.delete(x)),
        toggle: (c, force) => {
          const next = force === undefined ? !cls.has(c) : Boolean(force);
          if (next) cls.add(c); else cls.delete(c);
          return next;
        },
        contains: (c) => cls.has(c)
      },
      appendChild(ch) { children.push(ch); return ch; },
      setAttribute() {},
      getAttribute() { return null; },
      removeAttribute() {},
      addEventListener() {},
      querySelectorAll() { return []; },
      querySelector() { return createEl('span'); },
      showModal() { this.open = true; },
      close() { this.open = false; },
      getBoundingClientRect() { return { top: 0, left: 0, right: 200, width: 200, height: 40 }; }
    };
    if (id) elementsById.set(id, el);
    return el;
  }

  for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
    if (!elementsById.has(m[1])) createEl('div', m[1]);
  }

  const document = {
    documentElement: createEl('html'),
    body: createEl('body'),
    getElementById: (id) => elementsById.get(id) || null,
    createElement: (tag) => createEl(tag),
    querySelectorAll: () => [],
    addEventListener: () => {}
  };

  const windowObj = {
    document,
    matchMedia: () => ({ matches: false }),
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    scrollTo: () => {},
    open: () => {},
    confirm: () => true,
    alert: () => {},
    addEventListener: () => {},
    requestAnimationFrame: (cb) => setTimeout(cb, 0)
  };

  const sandbox = {
    window: windowObj,
    document,
    localStorage: windowObj.localStorage,
    requestAnimationFrame: windowObj.requestAnimationFrame,
    confirm: () => true,
    alert: () => {},
    fetch: async () => ({ ok: false }),
    setTimeout, clearTimeout,
    console, Map, Set, Array, Math, Date, Object, Number, String, Boolean, JSON, RegExp,
    Uint8Array, Uint32Array, encodeURIComponent, parseInt, parseFloat, Promise
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(instrumented, sandbox);
  return windowObj;
}

test('RedditActivityEngine: conversión exacta UTC -> ART (UTC-3) en las 168 franjas semanales', () => {
  const engine = loadActivityEngine();
  assert.ok(engine, 'RedditActivityEngine debe exponerse en window');

  // Validar equivalencia exacta con Date((ts - 10800) * 1000) a lo largo de una semana completa + bordes
  const baseMondayMidnightArt = Date.parse('2026-01-05T00:00:00-03:00') / 1000; // Lunes 00:00 ART
  for (let d = 0; d < 7; d++) {
    for (let h = 0; h < 24; h++) {
      for (const offsetSec of [0, 1799, 3599]) {
        const ts = baseMondayMidnightArt + d * 86400 + h * 3600 + offsetSec;
        const res = engine.utcToArtDayHour(ts);
        const ref = new Date((ts - 10800) * 1000);
        const expectedDay = (ref.getUTCDay() + 6) % 7;
        const expectedHour = ref.getUTCHours();

        assert.equal(res.dayIdx, expectedDay, `Día ART incorrecto en d=${d}, h=${h}, off=${offsetSec}`);
        assert.equal(res.hour, expectedHour, `Hora ART incorrecta en d=${d}, h=${h}, off=${offsetSec}`);
        assert.equal(res.slot, d * 24 + h);
      }
    }
  }

  assert.equal(engine.utcToArtDayHour(0), null);
  assert.equal(engine.utcToArtDayHour(null), null);
  assert.equal(engine.utcToArtDayHour('invalido'), null);
});

test('Pre-indexación en app.js + computeSubredditActivity: incluye [deleted], excluye bots y coincide con escaneo dinámico', async () => {
  const engine = loadActivityEngine();
  const win = createLightweightAppSandbox();
  const fixture = JSON.parse(fs.readFileSync(MINI_PERFILES, 'utf-8'));

  await win.__testHooks.loadData(fixture, 'mini_perfiles.json');
  const data = win.RedditFeedViewerAPI.getData();

  assert.ok(data.activityBySub instanceof Map, 'activityBySub debe exponerse en RedditFeedViewerAPI.getData()');
  assert.equal(data.activityBySub.size, 2, 'mini_perfiles tiene exactamente 2 subreddits (argentina y AskArgentina)');

  // En mini_perfiles.json:
  // - Posts: 6 en total (4 en argentina incluyendo p006 de [deleted], 2 en AskArgentina; 0 de bots)
  // - Comentarios: 21 en total, pero 3 son de bots (Robo-TINA c008, CanillitaBot c012, AutoModerator c017)
  //   y 1 es de [deleted] (c013 en argentina, que SÍ debe contarse) => 18 comentarios válidos (12 arg + 6 AskArg)
  const argBucket = data.activityBySub.get('argentina');
  const askBucket = data.activityBySub.get('AskArgentina');
  assert.equal(argBucket.totalPosts, 4, 'r/argentina debe contabilizar los 4 posts (incluido [deleted])');
  assert.equal(argBucket.totalComments, 12, 'r/argentina debe contabilizar 12 comentarios (incluye [deleted], excluye Robo-TINA y CanillitaBot)');
  assert.equal(askBucket.totalPosts, 2, 'r/AskArgentina debe contabilizar 2 posts');
  assert.equal(askBucket.totalComments, 6, 'r/AskArgentina debe contabilizar 6 comentarios (excluye AutoModerator)');

  // 1. Vía rápida precalculada (sin filtro de fechas)
  const allRes = engine.computeSubredditActivity(data);
  assert.equal(allRes.usedPrecomputedIndex, true);
  assert.equal(allRes.posts.total, 6);
  assert.equal(allRes.comments.total, 18);

  // 2. Filtro case-insensitive por un único subreddit
  const askRes = engine.computeSubredditActivity(data, { subreddits: ['askargentina'] });
  assert.equal(askRes.usedPrecomputedIndex, true);
  assert.equal(askRes.posts.total, 2);
  assert.equal(askRes.comments.total, 6);

  // 3. Selección vacía ("Ninguna") devuelve matrices en cero
  const noneRes = engine.computeSubredditActivity(data, { subreddits: new Set() });
  assert.equal(noneRes.posts.total, 0);
  assert.equal(noneRes.comments.total, 0);

  // 4. Recálculo con rango amplio de fechas debe coincidir bit a bit con el precalculado
  const fullRangeRes = engine.computeSubredditActivity(data, {
    dateFrom: '2026-01-01',
    dateTo: '2026-12-31'
  });
  assert.equal(fullRangeRes.usedPrecomputedIndex, false);
  assert.deepEqual(Array.from(fullRangeRes.posts.flat), Array.from(allRes.posts.flat));
  assert.deepEqual(Array.from(fullRangeRes.comments.flat), Array.from(allRes.comments.flat));

  // 5. Filtro acotado a febrero 2026 (p005 + c019,c020,c021 en AskArgentina y p006 [deleted] en argentina)
  const febRes = engine.computeSubredditActivity(data, {
    dateFrom: '2026-02-01',
    dateTo: '2026-02-28'
  });
  assert.equal(febRes.posts.total, 2, 'En febrero hay 2 posts (p005 de alice y p006 de [deleted])');
  assert.equal(febRes.comments.total, 3, 'En febrero hay 3 comentarios humanos en p005');

  // 6. Fechas invertidas (Desde > Hasta) se corrigen automáticamente
  const invertedRes = engine.computeSubredditActivity(data, {
    dateFrom: '2026-02-28',
    dateTo: '2026-02-01'
  });
  assert.equal(invertedRes.datesSwapped, true);
  assert.equal(invertedRes.posts.total, 2);
  assert.equal(invertedRes.comments.total, 3);

  // 7. Comentarios diferidos sin campo subreddit propio heredan el subreddit del post aunque aparezcan antes
  const customDataset = {
    perfiles: [
      {
        usuario: 'comentador_temprano',
        metricas: { subreddits_activos: [] },
        timeline: [
          { tipo: 'comentario', id: 'cx1', created_utc: 1767366600, post_id: 'px1', parent_id: 't3_px1', cuerpo: 'Sin campo subreddit' }
        ]
      },
      {
        usuario: 'autor_tardio',
        metricas: { subreddits_activos: [' Cordoba '] },
        timeline: [
          { tipo: 'post', id: 'px1', subreddit: 'Cordoba', created_utc: 1767366000, titulo: 'Post padre' }
        ]
      }
    ]
  };
  await win.__testHooks.loadData(customDataset, 'deferred_test.json');
  const customData = win.RedditFeedViewerAPI.getData();
  const cordobaBucket = customData.activityBySub.get('Cordoba');
  assert.ok(cordobaBucket, 'El subreddit Cordoba debe existir en activityBySub');
  assert.equal(cordobaBucket.totalPosts, 1);
  assert.equal(cordobaBucket.totalComments, 1, 'El comentario sin subreddit debe heredar Cordoba del post padre');

  // 8. Vaciar memoria limpia activityBySub
  win.__testHooks.clearMemory();
  assert.equal(win.RedditFeedViewerAPI.getData().activityBySub.size, 0, 'clearMemory debe vaciar activityBySub');
});

test('analyzeMatrix168: escala relativa min(>0)..max, bandas circulares de 3h con cruce de medianoche y totales marginales', () => {
  const engine = loadActivityEngine();

  // Simular un subreddit activo las 24h (ninguna celda en 0: base de 100 en todas las celdas)
  const flat = new Uint32Array(168);
  flat.fill(100);

  // Valle real en Martes (dayIdx=1) de 03:00 a 05:59 -> bajamos esas horas en toda la semana a 20, y Mar 04h a 10
  for (let d = 0; d < 7; d++) {
    flat[d * 24 + 3] = 20;
    flat[d * 24 + 4] = 20;
    flat[d * 24 + 5] = 20;
  }
  flat[1 * 24 + 4] = 10; // Celda valle puntual: Martes 04:00h = 10

  // Franja pico de 3h cruzando medianoche: 23:00, 00:00 y 01:00 (23:00–02:00h)
  for (let d = 0; d < 7; d++) {
    flat[d * 24 + 23] = 400;
    flat[d * 24 + 0] = 420;
    flat[d * 24 + 1] = 380;
  }
  flat[5 * 24 + 0] = 500; // Celda pico puntual: Sábado (dayIdx=5) 00:00h = 500

  const stats = engine.analyzeMatrix168(flat);

  assert.equal(stats.activeSlotsCount, 168, 'Las 168 celdas tienen actividad > 0');
  assert.equal(stats.minVal, 10);
  assert.equal(stats.minPositiveVal, 10);
  assert.equal(stats.maxVal, 500);

  // Verificar que la escala relativa asigna nivel 1 al valle (10) y nivel 4 al pico (500), nunca nivel 0
  assert.equal(stats.levels[1][4], 1, 'El valle positivo (10) debe pintarse en nivel 1 para diferenciarse');
  assert.equal(stats.levels[5][0], 4, 'El pico máximo (500) debe pintarse en nivel 4');
  for (let d = 0; d < 7; d++) {
    for (let h = 0; h < 24; h++) {
      assert.notEqual(stats.levels[d][h], 0, 'Ninguna celda con valor > 0 puede recibir nivel 0');
    }
  }

  // Verificar banda continua de 3h pico (cruce de medianoche 23:00–02:00h) y valle (03:00–06:00h)
  assert.equal(stats.peakBand3h.startHour, 23);
  assert.equal(stats.peakBand3h.endHour, 2);
  assert.equal(stats.peakBand3h.label, '23:00–02:00h');
  assert.equal(stats.valleyBand3h.startHour, 3);
  assert.equal(stats.valleyBand3h.endHour, 6);
  assert.equal(stats.valleyBand3h.label, '03:00–06:00h');

  // Celda pico y celda valle puntuales
  assert.equal(stats.peakCell.dayIdx, 5);
  assert.equal(stats.peakCell.hour, 0);
  assert.equal(stats.peakCell.count, 500);
  assert.equal(stats.valleyCell.dayIdx, 1);
  assert.equal(stats.valleyCell.hour, 4);
  assert.equal(stats.valleyCell.count, 10);

  // Totales marginales consistentes con el total general
  const sumDays = stats.dayTotals.reduce((acc, v) => acc + v, 0);
  const sumHours = stats.hourTotals.reduce((acc, v) => acc + v, 0);
  assert.equal(sumDays, stats.total);
  assert.equal(sumHours, stats.total);

  // Formateo compacto para switch "123 Mostrar valores" y tooltip
  assert.equal(engine.formatCompactCount(0), '');
  assert.equal(engine.formatCompactCount(42), '42');
  assert.equal(engine.formatCompactCount(1250), '1.3k');
  assert.equal(engine.formatCompactCount(2000), '2k');
  assert.equal(engine.formatCompactCount(18600), '19k');
  assert.equal(engine.formatCompactCount(1500000), '1.5M');

  const tip = engine.buildCellTooltipText(5, 0, 500, stats.total, stats.avgPerSlot, 'publicación', 'publicaciones');
  assert.match(tip, /Sábado 00:00–00:59 ART: 500 publicaciones/);
  assert.match(tip, /promedio horario/);
});

test('Actividad por fecha natural: fronteras medianoche ART, bisiestos, pre-indexación en loadData y computeDailySubredditActivity', async () => {
  const engine = loadActivityEngine();
  const win = createLightweightAppSandbox();
  const fixture = JSON.parse(fs.readFileSync(MINI_PERFILES, 'utf-8'));

  // 1. Bordes exactos de medianoche ART (UTC-3) y año bisiesto
  assert.equal(engine.utcToArtIsoDate(Date.parse('2026-01-01T23:59:59-03:00') / 1000), '2026-01-01');
  assert.equal(engine.utcToArtIsoDate(Date.parse('2026-01-02T00:00:00-03:00') / 1000), '2026-01-02');
  assert.equal(engine.utcToArtIsoDate(Date.parse('2024-02-29T23:59:59-03:00') / 1000), '2024-02-29');
  assert.equal(engine.utcToArtIsoDate(Date.parse('2024-03-01T00:00:00-03:00') / 1000), '2024-03-01');
  assert.equal(engine.utcToArtIsoDate(0), null);
  assert.equal(engine.utcToArtIsoDate(null), null);
  assert.equal(engine.utcToArtIsoDate('invalido'), null);

  assert.equal(engine.isoDateToArtDayIdx('2026-01-05'), 0, '2026-01-05 fue Lunes (0)');
  assert.equal(engine.isoDateToArtDayIdx('2026-01-11'), 6, '2026-01-11 fue Domingo (6)');
  assert.equal(engine.isoDateToArtDayIdx('2026-02-31'), -1, 'Fechas inválidas deben devolver -1');

  const leapSpan = engine.enumerateArtIsoDates('2024-02-28', '2024-03-01');
  assert.deepEqual(leapSpan, ['2024-02-28', '2024-02-29', '2024-03-01']);
  assert.deepEqual(engine.enumerateArtIsoDates('2026-02-10', '2026-02-01'), []);

  // 2. Pre-indexación en loadData sobre mini_perfiles.json
  await win.__testHooks.loadData(fixture, 'mini_perfiles.json');
  const data = win.RedditFeedViewerAPI.getData();

  assert.ok(data.dailyActivityBySub instanceof Map, 'dailyActivityBySub debe exponerse en RedditFeedViewerAPI.getData()');
  assert.equal(data.dailyActivityBySub.size, 2);
  assert.ok(data.dailyActivityTotals && data.dailyActivityByDate, 'dailyActivityTotals y dailyActivityByDate deben exponerse');

  // Totales globales por fecha natural (incluye [deleted], excluye Robo-TINA, CanillitaBot y AutoModerator)
  assert.equal(data.dailyActivityTotals.totalPosts, 6);
  assert.equal(data.dailyActivityTotals.totalComments, 18);
  assert.equal(data.dailyActivityTotals.activeDaysCount, 6);
  assert.equal(data.dailyActivityTotals.minDate, '2026-01-02');
  assert.equal(data.dailyActivityTotals.maxDate, '2026-02-05');

  const argDaily = data.dailyActivityBySub.get('argentina');
  assert.equal(argDaily.totalPosts, 4);
  assert.equal(argDaily.totalComments, 12);
  assert.equal(argDaily.activeDaysCount, 4);
  assert.deepEqual({ ...argDaily.dates['2026-01-02'] }, { posts: 1, comments: 7, total: 8 });
  assert.deepEqual({ ...argDaily.dates['2026-01-05'] }, { posts: 1, comments: 5, total: 6 }); // incluye c013 de [deleted], excluye CanillitaBot
  assert.deepEqual({ ...argDaily.dates['2026-01-15'] }, { posts: 1, comments: 0, total: 1 });
  assert.deepEqual({ ...argDaily.dates['2026-02-05'] }, { posts: 1, comments: 0, total: 1 }); // p006 de [deleted]

  const askDaily = data.dailyActivityBySub.get('AskArgentina');
  assert.equal(askDaily.totalPosts, 2);
  assert.equal(askDaily.totalComments, 6);
  assert.equal(askDaily.activeDaysCount, 2);
  assert.deepEqual({ ...askDaily.dates['2026-01-10'] }, { posts: 1, comments: 3, total: 4 }); // excluye AutoModerator
  assert.deepEqual({ ...askDaily.dates['2026-02-02'] }, { posts: 1, comments: 3, total: 4 });

  // 3. Invariante de consistencia: agrupar fechas naturales por día de semana coincide exactamente con dayTotals de la matriz 7×24
  const weeklyRes = engine.computeSubredditActivity(data);
  const dailyRes = engine.computeDailySubredditActivity(data);
  assert.equal(dailyRes.usedPrecomputedIndex, true);
  assert.equal(dailyRes.calendarDaysCount, 35, 'De 2026-01-02 a 2026-02-05 inclusive hay 35 días naturales');
  assert.equal(dailyRes.activeDaysCount, 6);
  assert.equal(dailyRes.posts.total, 6);
  assert.equal(dailyRes.comments.total, 18);
  assert.equal(dailyRes.combined.total, 24);
  assert.equal(dailyRes.combined.peakDate.date, '2026-01-02');
  assert.equal(dailyRes.combined.peakDate.count, 8);

  const postsByDow = new Uint32Array(7);
  const commentsByDow = new Uint32Array(7);
  for (const item of dailyRes.series) {
    postsByDow[item.dayIdx] += item.posts;
    commentsByDow[item.dayIdx] += item.comments;
  }
  assert.deepEqual(Array.from(postsByDow), Array.from(weeklyRes.posts.dayTotals));
  assert.deepEqual(Array.from(commentsByDow), Array.from(weeklyRes.comments.dayTotals));

  // 4. Vía rápida O(subs × días_activos) incluso con filtro Desde..Hasta y equivalencia con escaneo dinámico sin pre-índice
  const febPrecomputed = engine.computeDailySubredditActivity(data, {
    dateFrom: '2026-02-01',
    dateTo: '2026-02-28'
  });
  assert.equal(febPrecomputed.usedPrecomputedIndex, true);
  assert.equal(febPrecomputed.calendarDaysCount, 28);
  assert.equal(febPrecomputed.posts.total, 2);
  assert.equal(febPrecomputed.comments.total, 3);

  const febDynamic = engine.computeDailySubredditActivity(
    { postById: data.postById, commentsByPostId: data.commentsByPostId },
    { dateFrom: '2026-02-28', dateTo: '2026-02-01' } // invertidas -> datesSwapped: true
  );
  assert.equal(febDynamic.usedPrecomputedIndex, false);
  assert.equal(febDynamic.datesSwapped, true);
  assert.deepEqual(
    febDynamic.series.map(d => ({ date: d.date, posts: d.posts, comments: d.comments })),
    febPrecomputed.series.map(d => ({ date: d.date, posts: d.posts, comments: d.comments }))
  );

  // 5. buildDailyActivityIndex produce la misma estructura que loadData
  const rebuilt = engine.buildDailyActivityIndex({ postById: data.postById, commentsByPostId: data.commentsByPostId });
  assert.equal(rebuilt.get('argentina').totalPosts, 4);
  assert.equal(rebuilt.get('argentina').totalComments, 12);
  assert.equal(rebuilt.get('AskArgentina').totalPosts, 2);
  assert.equal(rebuilt.get('AskArgentina').totalComments, 6);

  // 6. Comentarios diferidos sin subreddit propio y limpieza en clearMemory()
  const customDataset = {
    perfiles: [
      {
        usuario: 'comentador_temprano',
        metricas: { subreddits_activos: [] },
        timeline: [
          { tipo: 'comentario', id: 'cx1', created_utc: 1767366600, post_id: 'px1', parent_id: 't3_px1', cuerpo: 'Sin subreddit explícito' }
        ]
      },
      {
        usuario: 'autor_tardio',
        metricas: { subreddits_activos: ['Rosario'] },
        timeline: [
          { tipo: 'post', id: 'px1', subreddit: 'Rosario', created_utc: 1767366000, titulo: 'Post padre Rosario' }
        ]
      }
    ]
  };
  await win.__testHooks.loadData(customDataset, 'deferred_daily.json');
  const customData = win.RedditFeedViewerAPI.getData();
  const rosarioDaily = customData.dailyActivityBySub.get('Rosario');
  assert.ok(rosarioDaily);
  assert.deepEqual({ ...rosarioDaily.dates['2026-01-02'] }, { posts: 1, comments: 1, total: 2 });
  assert.deepEqual({ ...customData.dailyActivityByDate['2026-01-02'] }, { posts: 1, comments: 1, total: 2 });

  win.__testHooks.clearMemory();
  const cleared = win.RedditFeedViewerAPI.getData();
  assert.equal(cleared.dailyActivityBySub.size, 0, 'clearMemory debe vaciar dailyActivityBySub');
  assert.equal(cleared.dailyActivityTotals.activeDaysCount, 0, 'clearMemory debe reiniciar dailyActivityTotals');
  assert.equal(Object.keys(cleared.dailyActivityByDate).length, 0, 'clearMemory debe vaciar dailyActivityByDate');
});

test('buildCalendarViewModel: modo < 1 año (Mes-Año) vs >= 1 año (almanaque 12 meses bajo Año), toggles y escala global', async () => {
  const engine = loadActivityEngine();
  const win = createLightweightAppSandbox();
  const fixture = JSON.parse(fs.readFileSync(MINI_PERFILES, 'utf-8'));

  await win.__testHooks.loadData(fixture, 'mini_perfiles.json');
  const data = win.RedditFeedViewerAPI.getData();
  const dailyRes = engine.computeDailySubredditActivity(data);

  // 1. Muestra < 1 año (35 días: Ene–Feb 2026) -> granularidad 'month' con títulos "Enero 2026" y "Febrero 2026"
  const calCombo = engine.buildCalendarViewModel(dailyRes, { includePosts: true, includeComments: true });
  assert.equal(calCombo.granularity, 'month');
  assert.equal(calCombo.metricMode, 'combo');
  assert.equal(calCombo.levelPrefix, 'act-combo-lvl');
  assert.equal(calCombo.months.length, 2);
  assert.equal(calCombo.months[0].titleMonthYear, 'Enero 2026');
  assert.equal(calCombo.months[1].titleMonthYear, 'Febrero 2026');
  assert.equal(calCombo.months[0].monthValue, 19, 'En enero 2026 hay 19 actividades humanas (3 posts + 15 coms + 1 [deleted])');
  assert.equal(calCombo.months[1].monthValue, 5, 'En febrero 2026 hay 5 actividades humanas (2 posts + 3 coms)');

  // 2026-01-01 está antes de minDate (2026-01-02) -> inRange = false; 2026-01-02 es el día pico (8 acts -> nivel 4)
  const janCells = calCombo.months[0].weeks.flat().filter(Boolean);
  assert.equal(janCells.length, 31, 'Enero debe tener 31 celdas reales');
  const jan01 = janCells.find(c => c.date === '2026-01-01');
  const jan02 = janCells.find(c => c.date === '2026-01-02');
  assert.equal(jan01.inRange, false, '01/01/2026 precede al primer registro y debe marcarse fuera de rango');
  assert.equal(jan02.inRange, true);
  assert.equal(jan02.value, 8);
  assert.equal(jan02.level, 4);
  assert.equal(jan02.isPeak, true);
  assert.match(engine.buildCalendarDayTooltipText(jan02, 'combo', calCombo.stats), /Viernes 02\/01\/2026 ART: 1\/7 \(1 publicación · 7 comentarios\)/);

  // Formato con barra (posts/comments) sin sumar cuando están ambos toggles activos
  assert.equal(engine.formatCalendarMetricText(150, 1000, 'posts'), '150');
  assert.equal(engine.formatCalendarMetricText(150, 1000, 'comments'), '1000');
  assert.equal(engine.formatCalendarMetricText(150, 1000, 'combo'), '150/1000');
  assert.equal(engine.formatCalendarMetricText(0, 0, 'combo', { emptyWhenZero: true }), '');
  assert.equal(engine.formatCalendarMetricText(1, 0, 'combo', { emptyWhenZero: true }), '1/0');
  assert.equal(engine.formatCalendarMetricText(0, 5, 'combo', { emptyWhenZero: true }), '0/5');

  // 2. Toggle solo Posts vs solo Comentarios vs ambos falsos (fallback seguro a combo)
  const calPostsOnly = engine.buildCalendarViewModel(dailyRes, { includePosts: true, includeComments: false });
  assert.equal(calPostsOnly.metricMode, 'posts');
  assert.equal(calPostsOnly.levelPrefix, 'act-post-lvl');
  assert.equal(calPostsOnly.stats.total, 6);

  const calCommentsOnly = engine.buildCalendarViewModel(dailyRes, { includePosts: false, includeComments: true });
  assert.equal(calCommentsOnly.metricMode, 'comments');
  assert.equal(calCommentsOnly.levelPrefix, 'act-comm-lvl');
  assert.equal(calCommentsOnly.stats.total, 18);

  const calFallback = engine.buildCalendarViewModel(dailyRes, { includePosts: false, includeComments: false });
  assert.equal(calFallback.metricMode, 'combo', 'No debe permitir dejar ambos toggles apagados');

  // 3. Muestra >= 1 año (ej. Oct 2024 a Mar 2026 -> > 365 días) -> granularidad 'year' con 12 meses Ene..Dic por bloque Año
  const multiYearRes = engine.computeDailySubredditActivity({
    postById: new Map([
      ['py1', { id: 'py1', subreddit: 'argentina', _author: 'alice', created_utc: Date.parse('2024-10-15T12:00:00-03:00') / 1000 }],
      ['py2', { id: 'py2', subreddit: 'argentina', _author: 'bob', created_utc: Date.parse('2026-03-10T12:00:00-03:00') / 1000 }]
    ]),
    commentsByPostId: new Map()
  });
  assert.ok(multiYearRes.calendarDaysCount >= 365);

  const calMultiYear = engine.buildCalendarViewModel(multiYearRes, { includePosts: true, includeComments: true });
  assert.equal(calMultiYear.granularity, 'year');
  assert.deepEqual(Array.from(calMultiYear.years, y => y.titleYear), ['2024', '2025', '2026']);
  for (const yr of calMultiYear.years) {
    assert.equal(yr.months.length, 12, `El bloque ${yr.titleYear} debe dibujar siempre los 12 meses Ene..Dic`);
    assert.equal(yr.months[0].monthName, 'Enero');
    assert.equal(yr.months[11].monthName, 'Diciembre');
  }
});
