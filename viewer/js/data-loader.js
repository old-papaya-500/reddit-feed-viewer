/**
 * Reddit Feed Viewer - Módulo Data Loader (Carga, Streaming, Staging Atómico e Indexación)
 */
(function () {
  'use strict';

  const App = window.__RedditFeedViewerApp;
  const { state, fn, userProfileMap, commentsByPostId, postById, activityBySub, dailyActivityBySub, createEmptyDailyActivityBucket, createEmptyDatasetDateRange, formatArtDateParts, ACTIVITY_UTILITY_BOTS, nowMs, createCancelController, createFileLoadAbortError, isAbortError, throwIfAborted, LoadingModal, escapeHtml } = App;
  const { fileInput, filesMenuWrap, filesMenuBtn, filesMenuDropdown, menuLoadJsonBtn, clearMemoryBtn, statusText, statusMeta, headerUserSearch, headerSearchClearBtn, headerSearchDropdown, feedActiveSearchChip, feedTitleSearch, clearTitleSearchBtn, subCheckboxList, feedDateFrom, feedDateTo, feedCounterBadge, feedEmptyState, feedItemsList, feedPagination, feedToolbar, feedBuilderFileStatus, feedBuilderFileHint, timelineCount, timelineFeed, itemDialog } = App.dom;

  // =========================================================================
  // 5. Carga e Indexación de Datos (con Staging Atómico y Cancelación Limpia)
  // =========================================================================
  async function loadData(jsonObj, sourceName, opts = {}) {
    const signal = opts && opts.signal ? opts.signal : null;
    throwIfAborted(signal);

    let list = [];
    let meta = null;

    if (Array.isArray(jsonObj)) {
      list = jsonObj;
    } else if (jsonObj && Array.isArray(jsonObj.perfiles)) {
      list = jsonObj.perfiles;
      meta = jsonObj.metadata;
    } else {
      alert('El formato del archivo no es válido.');
      return false;
    }

    function isDeletedProfile(p) {
      if (!p) return true;
      if (p.es_anonimo) return true;
      const u = String(p.usuario || '').trim().toLowerCase();
      return !u || u === '[deleted]' || u === '[removed]';
    }

    function isUtilityBotUsername(username) {
      if (!username) return false;
      return ACTIVITY_UTILITY_BOTS.has(String(username).trim().toLowerCase());
    }

    function utcToArtActivitySlot(ts) {
      const num = Number(ts);
      if (!Number.isFinite(num) || num <= 0) return -1;
      const artSec = Math.floor(num) - 10800; // ART UTC-3 fijo
      const days = Math.floor(artSec / 86400);
      const dayIdx = (((days + 3) % 7) + 7) % 7; // 1970-01-01 fue jueves (3) -> 0=Lun..6=Dom
      const secOfDay = ((artSec % 86400) + 86400) % 86400;
      const hour = Math.floor(secOfDay / 3600);
      return dayIdx * 24 + hour;
    }

    const artDayIsoCache = new Map();
    function utcToArtIsoDate(ts) {
      const num = Number(ts);
      if (!Number.isFinite(num) || num <= 0) return '';
      const artSec = Math.floor(num) - 10800; // ART UTC-3 fijo
      const days = Math.floor(artSec / 86400);
      let cached = artDayIsoCache.get(days);
      if (cached !== undefined) return cached;
      const d = new Date(days * 86400000);
      const yyyy = String(d.getUTCFullYear());
      const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
      const dd = String(d.getUTCDate()).padStart(2, '0');
      cached = `${yyyy}-${mm}-${dd}`;
      artDayIsoCache.set(days, cached);
      return cached;
    }

    // Estructuras temporales de staging: si el usuario cancela a mitad de indexación,
    // no quedan datos parciales ni se destruye un dataset previamente cargado en RAM.
    const nextProfiles = [];
    const nextSubreddits = new Set();
    const nextUserProfileMap = new Map();
    const nextCommentsByPostId = new Map();
    const nextPostById = new Map();
    const nextActivityBySub = new Map();
    const nextDailyActivityBySub = new Map();
    const nextDailyActivityTotals = createEmptyDailyActivityBucket('all');
    let nextDatasetDateRange = createEmptyDatasetDateRange();

    function getOrCreateSubActivityBucket(subName) {
      const key = subName || 'otros';
      let rec = nextActivityBySub.get(key);
      if (!rec) {
        rec = {
          subreddit: key,
          posts: new Uint32Array(168),
          comments: new Uint32Array(168),
          totalPosts: 0,
          totalComments: 0
        };
        nextActivityBySub.set(key, rec);
      }
      return rec;
    }

    function getOrCreateSubDailyBucket(subName) {
      const key = subName || 'otros';
      let rec = nextDailyActivityBySub.get(key);
      if (!rec) {
        rec = createEmptyDailyActivityBucket(key);
        nextDailyActivityBySub.set(key, rec);
      }
      return rec;
    }

    function incrementDailyBucket(bucket, dateKey, isPost) {
      let dayEntry = bucket.dates[dateKey];
      if (!dayEntry) {
        dayEntry = { posts: 0, comments: 0, total: 0 };
        bucket.dates[dateKey] = dayEntry;
        bucket.activeDaysCount++;
        if (!bucket.minDate || dateKey < bucket.minDate) bucket.minDate = dateKey;
        if (!bucket.maxDate || dateKey > bucket.maxDate) bucket.maxDate = dateKey;
      }
      if (isPost) {
        dayEntry.posts++;
        bucket.totalPosts++;
      } else {
        dayEntry.comments++;
        bucket.totalComments++;
      }
      dayEntry.total++;
    }

    function recordNaturalDateActivity(subName, dateKey, isPost) {
      if (!dateKey) return;
      incrementDailyBucket(getOrCreateSubDailyBucket(subName), dateKey, isPost);
      incrementDailyBucket(nextDailyActivityTotals, dateKey, isPost);
    }

    let minCreatedUtc = Infinity;
    let maxCreatedUtc = -Infinity;
    const deferredActivityComments = [];

    // Indexación en memoria en bloques cooperativos para no congelar la interfaz
    const total = list.length;
    const CHUNK_SIZE = 2500;
    let lastIndexYieldMs = nowMs();

    for (let i = 0; i < total; i++) {
      if ((i & 255) === 0) {
        throwIfAborted(signal);
      }

      const p = list[i];
      const deletedEntry = isDeletedProfile(p);
      const utilityBotEntry = !deletedEntry && isUtilityBotUsername(p && p.usuario);

      if (!deletedEntry && p.usuario) {
        nextProfiles.push(p);
        nextUserProfileMap.set(p.usuario.toLowerCase(), p);
      }

      if (p && p.metricas && Array.isArray(p.metricas.subreddits_activos)) {
        p.metricas.subreddits_activos.forEach(s => nextSubreddits.add(s));
      }

      if (p && Array.isArray(p.timeline)) {
        const displayAuthor = deletedEntry ? '[deleted]' : p.usuario;
        p.timeline.forEach(it => {
          if (it && (it.tipo === 'post' || it.tipo === 'comentario')) {
            const itemTs = Number(it.created_utc);
            if (Number.isFinite(itemTs) && itemTs > 0) {
              if (itemTs < minCreatedUtc) minCreatedUtc = itemTs;
              if (itemTs > maxCreatedUtc) maxCreatedUtc = itemTs;
            }
          }
          if (it.tipo === 'post') {
            it._author = displayAuthor;
            if (it.subreddit) nextSubreddits.add(it.subreddit);
            const pid = it.id || it.post_id;
            if (pid && !nextPostById.has(pid)) {
              nextPostById.set(pid, it);
              if (!utilityBotEntry) {
                const slot = utcToArtActivitySlot(it.created_utc);
                if (slot >= 0) {
                  const subKey = it.subreddit || 'otros';
                  const rec = getOrCreateSubActivityBucket(subKey);
                  rec.posts[slot]++;
                  rec.totalPosts++;
                  const dateKey = utcToArtIsoDate(it.created_utc);
                  recordNaturalDateActivity(subKey, dateKey, true);
                }
              }
            }
          } else if (it.tipo === 'comentario') {
            it.author = displayAuthor;
            if (it.subreddit) nextSubreddits.add(it.subreddit);
            let pid = it.post_id;
            if (!pid && it.parent_id && it.parent_id.startsWith('t3_')) {
              pid = it.parent_id.slice(3);
            }
            if (pid) {
              let bucket = nextCommentsByPostId.get(pid);
              if (!bucket) {
                bucket = [];
                nextCommentsByPostId.set(pid, bucket);
              }
              bucket.push(it);
              if (!utilityBotEntry) {
                const slot = utcToArtActivitySlot(it.created_utc);
                if (slot >= 0) {
                  const dateKey = utcToArtIsoDate(it.created_utc);
                  if (it.subreddit) {
                    const rec = getOrCreateSubActivityBucket(it.subreddit);
                    rec.comments[slot]++;
                    rec.totalComments++;
                    recordNaturalDateActivity(it.subreddit, dateKey, false);
                  } else {
                    deferredActivityComments.push({ pid, slot, dateKey });
                  }
                }
              }
            }
          }
        });
      }

      if (i > 0 && (i % CHUNK_SIZE === 0 || ((i & 255) === 0 && (nowMs() - lastIndexYieldMs) >= 45))) {
        throwIfAborted(signal);
        const indexPct = 85 + Math.round((i / total) * 12);
        await LoadingModal.update(
          `Indexando perfiles y comentarios: ${i.toLocaleString()} / ${total.toLocaleString()} registros...`,
          indexPct
        );
        lastIndexYieldMs = nowMs();
        throwIfAborted(signal);
      }
    }

    throwIfAborted(signal);

    // Resolver comentarios sin campo subreddit propio heredándolo de su post padre
    for (let k = 0; k < deferredActivityComments.length; k++) {
      if ((k & 4095) === 0) throwIfAborted(signal);
      const dc = deferredActivityComments[k];
      const parentPost = nextPostById.get(dc.pid);
      const resolvedSub = (parentPost && parentPost.subreddit) ? parentPost.subreddit : 'otros';
      if (resolvedSub && resolvedSub !== 'otros') nextSubreddits.add(resolvedSub);
      const rec = getOrCreateSubActivityBucket(resolvedSub);
      rec.comments[dc.slot]++;
      rec.totalComments++;
      recordNaturalDateActivity(resolvedSub, dc.dateKey, false);
    }

    if (minCreatedUtc <= maxCreatedUtc && Number.isFinite(minCreatedUtc) && Number.isFinite(maxCreatedUtc)) {
      const minParts = formatArtDateParts(minCreatedUtc);
      const maxParts = formatArtDateParts(maxCreatedUtc);
      if (minParts && maxParts) {
        nextDatasetDateRange = {
          minTs: Math.floor(minCreatedUtc),
          maxTs: Math.floor(maxCreatedUtc),
          minIsoArt: minParts.isoDate,
          maxIsoArt: maxParts.isoDate,
          minDisplayArt: minParts.displayDate,
          maxDisplayArt: maxParts.displayDate,
          minDateTimeArt: minParts.displayDateTime,
          maxDateTimeArt: maxParts.displayDateTime
        };
      }
    }

    await LoadingModal.update('Preparando filtros y feed inicial...', 98);
    throwIfAborted(signal);

    // Commit atómico al estado global una vez finalizada la indexación sin cancelaciones
    state.allProfiles = nextProfiles;
    state.availableSubreddits.clear();
    nextSubreddits.forEach(s => state.availableSubreddits.add(s));
    userProfileMap.clear();
    nextUserProfileMap.forEach((v, k) => userProfileMap.set(k, v));
    commentsByPostId.clear();
    nextCommentsByPostId.forEach((v, k) => commentsByPostId.set(k, v));
    postById.clear();
    nextPostById.forEach((v, k) => postById.set(k, v));
    activityBySub.clear();
    nextActivityBySub.forEach((v, k) => activityBySub.set(k, v));
    dailyActivityBySub.clear();
    nextDailyActivityBySub.forEach((v, k) => dailyActivityBySub.set(k, v));
    state.dailyActivityTotals = nextDailyActivityTotals;
    state.datasetDateRange = nextDatasetDateRange;

    // Si habían quedado fechas seleccionadas fuera del rango del nuevo JSON cargado, limpiarlas
    if (feedDateFrom && feedDateFrom.value && state.datasetDateRange.minIsoArt) {
      if (feedDateFrom.value < state.datasetDateRange.minIsoArt || feedDateFrom.value > state.datasetDateRange.maxIsoArt) {
        feedDateFrom.value = '';
      }
    }
    if (feedDateTo && feedDateTo.value && state.datasetDateRange.minIsoArt) {
      if (feedDateTo.value < state.datasetDateRange.minIsoArt || feedDateTo.value > state.datasetDateRange.maxIsoArt) {
        feedDateTo.value = '';
      }
    }

    statusText.textContent = `${sourceName} · ${state.allProfiles.length.toLocaleString()} perfiles indexados · ${commentsByPostId.size.toLocaleString()} hilos con comentarios`;
    statusMeta.textContent = meta
      ? `Posts: ${(meta.posts_totales_indexados || 0).toLocaleString()} · Comentarios: ${(meta.comentarios_totales_indexados || 0).toLocaleString()}`
      : '';

    fn.buildSubCheckboxes();

    if (clearMemoryBtn) clearMemoryBtn.disabled = false;

    if (window.RedditActivityController && typeof window.RedditActivityController.onDataReloaded === 'function') {
      window.RedditActivityController.onDataReloaded();
    }

    // Desbloquear el configurador de Armar Feed para que el usuario elija filtros antes de generar el Feed
    fn.setFeedBuilderDataState(true, sourceName, meta);
    fn.openFeedBuilderDialog();
    return true;
  }

  function clearMemory() {
    if (state.allProfiles.length === 0) return;
    if (!confirm('¿Vaciar todos los datos cargados en memoria RAM?')) return;

    // 1. Liberar todas las estructuras de datos en memoria
    state.allProfiles = [];
    state.availableSubreddits.clear();
    state.activeFeedSubs.clear();
    userProfileMap.clear();
    commentsByPostId.clear();
    postById.clear();
    activityBySub.clear();
    dailyActivityBySub.clear();
    state.dailyActivityTotals = createEmptyDailyActivityBucket('all');
    state.datasetDateRange = createEmptyDatasetDateRange();
    state.feedItems = [];
    state.feedPage = 0;
    state.selectedProfile = null;
    state.currentModalPost = null;
    state.currentModalPostId = null;
    state.activeTitleQuery = '';
    state.activeTitleTerms = [];
    state.activeTimelineSub = 'all';

    // 2. Cerrar modal si estaba abierto
    if (itemDialog && itemDialog.open && typeof itemDialog.close === 'function') {
      try { itemDialog.close(); } catch (_) {}
    }

    // 3. Limpiar controles e inputs
    if (fileInput) fileInput.value = '';
    if (feedTitleSearch) feedTitleSearch.value = '';
    if (clearTitleSearchBtn) clearTitleSearchBtn.classList.add('hidden');
    if (feedDateFrom) feedDateFrom.value = '';
    if (feedDateTo) feedDateTo.value = '';
    if (headerUserSearch) headerUserSearch.value = '';
    if (headerSearchClearBtn) headerSearchClearBtn.classList.add('hidden');
    if (feedActiveSearchChip) feedActiveSearchChip.classList.add('hidden');
    if (headerSearchDropdown) {
      headerSearchDropdown.innerHTML = '';
      headerSearchDropdown.classList.add('hidden');
    }

    // 4. Resetear vistas DOM
    subCheckboxList.innerHTML = '<p class="sidebar-empty-hint">Cargá un archivo JSON para ver las comunidades disponibles.</p>';
    feedItemsList.innerHTML = '';
    feedItemsList.classList.add('hidden');
    feedPagination.classList.add('hidden');
    feedCounterBadge.classList.add('hidden');
    feedEmptyState.classList.remove('hidden');
    if (feedToolbar) feedToolbar.classList.add('hidden');
    fn.hideFeedScrollDatePill();

    timelineFeed.innerHTML = '';
    timelineCount.textContent = '0 ítems';

    // 5. Limpiar estado del módulo de Actividad
    if (window.RedditActivityController && typeof window.RedditActivityController.onMemoryCleared === 'function') {
      window.RedditActivityController.onMemoryCleared();
    }

    if (clearMemoryBtn) clearMemoryBtn.disabled = true;
    statusText.textContent = 'Memoria vaciada · Esperando archivo de datos...';
    statusMeta.textContent = '';

    state.previousView = 'feed';
    fn.showView('feed');
    fn.setFeedBuilderDataState(false);
    fn.openFeedBuilderDialog();
  }

  function closeFilesMenu() {
    if (filesMenuDropdown) filesMenuDropdown.classList.add('hidden');
    if (filesMenuBtn) filesMenuBtn.setAttribute('aria-expanded', 'false');
  }

  if (filesMenuBtn && filesMenuDropdown) {
    filesMenuBtn.addEventListener('click', e => {
      e.stopPropagation();
      fn.closeVisualMenu();
      fn.closeActivityMenu();
      const willOpen = filesMenuDropdown.classList.contains('hidden');
      filesMenuDropdown.classList.toggle('hidden', !willOpen);
      filesMenuBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    });

    document.addEventListener('click', e => {
      if (filesMenuWrap && !filesMenuWrap.contains(e.target)) {
        closeFilesMenu();
      }
    });
  }

  if (menuLoadJsonBtn) {
    menuLoadJsonBtn.addEventListener('click', () => {
      closeFilesMenu();
      if (fileInput) fileInput.click();
    });
  }

  if (clearMemoryBtn) {
    clearMemoryBtn.addEventListener('click', () => {
      closeFilesMenu();
      clearMemory();
    });
  }

  const STREAMING_THRESHOLD_BYTES = 32 * 1024 * 1024;

  function readFileTextAbortable(file, signal, totalBytes, totalMB) {
    throwIfAborted(signal);

    if (typeof FileReader === 'function' && typeof Blob === 'function' && file instanceof Blob) {
      return new Promise((resolve, reject) => {
        const fr = new FileReader();
        let settled = false;
        let lastProgMs = 0;

        const cleanup = () => {
          if (signal && typeof signal.removeEventListener === 'function') {
            signal.removeEventListener('abort', onAbort);
          }
        };

        const finishReject = (err) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        };

        const onAbort = () => {
          try { fr.abort(); } catch (_) {}
          finishReject(createFileLoadAbortError());
        };

        if (signal) {
          if (signal.aborted) {
            onAbort();
            return;
          }
          if (typeof signal.addEventListener === 'function') {
            signal.addEventListener('abort', onAbort);
          }
        }

        fr.onprogress = e => {
          if (settled || !e || !e.lengthComputable || totalBytes <= 0) return;
          const now = nowMs();
          if (now - lastProgMs < 60) return;
          lastProgMs = now;
          const pct = 5 + Math.round((e.loaded / totalBytes) * 50);
          const readMB = (e.loaded / (1024 * 1024)).toFixed(1);
          const msg = `Leyendo ${file.name}: ${readMB} MB / ${totalMB} MB...`;
          statusText.textContent = msg;
          LoadingModal.update(msg, pct);
        };

        fr.onabort = () => finishReject(createFileLoadAbortError());
        fr.onerror = () => finishReject(fr.error || new Error('No se pudo leer el archivo seleccionado.'));
        fr.onload = () => {
          if (settled) return;
          if (signal && signal.aborted) {
            finishReject(createFileLoadAbortError());
            return;
          }
          settled = true;
          cleanup();
          resolve(String(fr.result || ''));
        };

        fr.readAsText(file);
      });
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        if (signal && typeof signal.removeEventListener === 'function') {
          signal.removeEventListener('abort', onAbort);
        }
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(createFileLoadAbortError());
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        if (typeof signal.addEventListener === 'function') {
          signal.addEventListener('abort', onAbort);
        }
      }
      Promise.resolve()
        .then(() => file.text())
        .then(txt => {
          if (settled) return;
          if (signal && signal.aborted) {
            onAbort();
            return;
          }
          settled = true;
          cleanup();
          resolve(txt);
        })
        .catch(err => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        });
    });
  }

  /**
   * Lector JSON por Streaming para archivos grandes (>= 32 MB hasta varios GB) con soporte de cancelación.
   * Evita el límite de V8 de 512 MB para un string único, por el cual FileReader.readAsText()
   * devolvía "" y causaba "SyntaxError: Unexpected end of JSON input".
   */
  async function parseLargeJsonFile(file, signal = null) {
    throwIfAborted(signal);
    const totalBytes = file.size || 0;
    const totalMB = (totalBytes / (1024 * 1024)).toFixed(1);

    if (totalBytes < STREAMING_THRESHOLD_BYTES || typeof file.stream !== 'function') {
      statusText.textContent = `Leyendo ${file.name} (${totalMB} MB)...`;
      await LoadingModal.update(`Leyendo ${file.name} (${totalMB} MB)...`, 25);
      throwIfAborted(signal);
      const text = await readFileTextAbortable(file, signal, totalBytes, totalMB);
      throwIfAborted(signal);
      await LoadingModal.update(`Parseando estructura JSON (${totalMB} MB)...`, 65);
      throwIfAborted(signal);
      const parsed = JSON.parse(text);
      throwIfAborted(signal);
      return parsed;
    }

    const useTextDecoderStream = typeof TextDecoderStream === 'function';
    const reader = useTextDecoderStream
      ? file.stream().pipeThrough(new TextDecoderStream()).getReader()
      : file.stream().getReader();
    const fallbackDecoder = (!useTextDecoderStream && typeof TextDecoder === 'function')
      ? new TextDecoder('utf-8')
      : null;

    const onAbort = () => {
      try {
        Promise.resolve(reader.cancel()).catch(() => {});
      } catch (_) {}
    };
    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort);
    }

    let bytesApprox = 0;
    let inString = false;
    let escapeNext = false;
    const stack = [];

    let capturing = false;
    let captureTarget = ''; // 'metadata' o 'item'
    let captureDepth = -1;
    let objChunks = [];

    let meta = null;
    const perfiles = [];
    let nextUiUpdate = 12 * 1024 * 1024;
    let lastYieldMs = nowMs();

    try {
      while (true) {
        throwIfAborted(signal);
        const { done, value: rawChunk } = await reader.read();
        throwIfAborted(signal);
        if (done) break;

        const chunk = typeof rawChunk === 'string'
          ? rawChunk
          : (fallbackDecoder ? fallbackDecoder.decode(rawChunk, { stream: true }) : String(rawChunk || ''));

        bytesApprox += (typeof rawChunk === 'string' ? chunk.length : (rawChunk.byteLength || chunk.length));
        const now = nowMs();
        if (bytesApprox >= nextUiUpdate || (now - lastYieldMs) >= 45) {
          const readMB = Math.min(totalBytes, bytesApprox) / (1024 * 1024);
          const rawPct = totalBytes > 0 ? Math.min(99, (bytesApprox / totalBytes) * 100) : 50;
          const modalPct = Math.min(84, Math.round(rawPct * 0.84));
          const msg = `Leyendo en streaming: ${readMB.toFixed(0)} MB / ${totalMB} MB · ${perfiles.length.toLocaleString()} perfiles leídos...`;
          statusText.textContent = msg;
          await LoadingModal.update(msg, modalPct);
          lastYieldMs = nowMs();
          if (bytesApprox >= nextUiUpdate) {
            nextUiUpdate = bytesApprox + 12 * 1024 * 1024;
          }
          throwIfAborted(signal);
        }

        let sliceStart = capturing ? 0 : -1;

        for (let i = 0; i < chunk.length; i++) {
          if ((i & 65535) === 0 && i > 0 && signal && signal.aborted) {
            throw createFileLoadAbortError();
          }

          const ch = chunk[i];

          if (escapeNext) {
            escapeNext = false;
            continue;
          }

          if (inString) {
            if (ch === '\\') {
              escapeNext = true;
            } else if (ch === '"') {
              inString = false;
            }
            continue;
          }

          if (ch === '"') {
            inString = true;
          } else if (ch === '{' || ch === '[') {
            stack.push(ch);

            if (!capturing && ch === '{') {
              const d = stack.length;
              if (d === 2 && stack[0] === '{' && stack[1] === '{') {
                capturing = true;
                captureTarget = 'metadata';
                captureDepth = 2;
                objChunks = [];
                sliceStart = i;
              } else if (d === 3 && stack[0] === '{' && stack[1] === '[' && stack[2] === '{') {
                capturing = true;
                captureTarget = 'item';
                captureDepth = 3;
                objChunks = [];
                sliceStart = i;
              } else if (d === 2 && stack[0] === '[' && stack[1] === '{') {
                capturing = true;
                captureTarget = 'item';
                captureDepth = 2;
                objChunks = [];
                sliceStart = i;
              }
            }
          } else if (ch === '}' || ch === ']') {
            if (capturing && ch === '}' && stack.length === captureDepth) {
              objChunks.push(chunk.slice(sliceStart, i + 1));
              const fullStr = objChunks.join('');
              const parsed = JSON.parse(fullStr);
              if (captureTarget === 'metadata') {
                meta = parsed;
              } else {
                perfiles.push(parsed);
              }
              capturing = false;
              captureTarget = '';
              captureDepth = -1;
              objChunks = [];
              sliceStart = -1;
            }
            stack.pop();
          }
        }

        if (capturing && sliceStart !== -1) {
          objChunks.push(chunk.slice(sliceStart));
        }
      }

      throwIfAborted(signal);
      if (capturing || stack.length > 0 || inString) {
        throw new Error(`El archivo JSON parece estar incompleto o truncado al final (bloques abiertos: ${stack.length}). Ejecutá "node validar_json.js" para verificarlo.`);
      }

      return meta ? { metadata: meta, perfiles } : perfiles;
    } catch (err) {
      perfiles.length = 0;
      objChunks.length = 0;
      if ((signal && signal.aborted) || isAbortError(err)) {
        try { await reader.cancel(); } catch (_) {}
        throw createFileLoadAbortError();
      }
      throw err;
    } finally {
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
    }
  }

  async function handleFileSelection(file) {
    if (!file) return false;
    if (state.activeFileLoadController) {
      state.activeFileLoadController.abort();
    }

    const hadLoadedData = state.allProfiles.length > 0 || postById.size > 0;
    const prevStatusText = statusText ? statusText.textContent : '';
    const prevStatusMeta = statusMeta ? statusMeta.textContent : '';

    const controller = createCancelController();
    state.activeFileLoadController = controller;

    const sizeMB = ((file.size || 0) / (1024 * 1024)).toFixed(1);
    statusText.textContent = `Iniciando lectura de ${file.name}...`;
    await LoadingModal.show(
      '📂 Cargando archivo JSON',
      `Preparando lectura de ${file.name} (${sizeMB} MB)...`,
      2,
      { onCancel: () => controller.abort() }
    );

    try {
      const data = await parseLargeJsonFile(file, controller.signal);
      const loadedOk = await loadData(data, file.name, { signal: controller.signal });
      if (loadedOk) {
        await LoadingModal.update('¡Carga completada!', 100);
      }
      LoadingModal.hide();
      return Boolean(loadedOk);
    } catch (err) {
      LoadingModal.hide();
      if (isAbortError(err) || controller.signal.aborted) {
        if (hadLoadedData) {
          statusText.textContent = prevStatusText;
          statusMeta.textContent = prevStatusMeta;
        } else {
          statusText.textContent = `Carga cancelada (${file.name}) · Esperando archivo de datos...`;
          statusMeta.textContent = '';
          if (feedBuilderFileStatus) feedBuilderFileStatus.textContent = 'Sin archivo cargado';
          if (feedBuilderFileHint) {
            feedBuilderFileHint.innerHTML = `Carga de <strong>${escapeHtml(file.name)}</strong> cancelada. Seleccioná un archivo <code>perfiles_usuarios.json</code> para desbloquear los filtros.`;
          }
          fn.openFeedBuilderDialog();
        }
        return false;
      }
      statusText.textContent = `Error al cargar ${file.name}`;
      alert(`Error al parsear JSON: ${err.message}`);
      return false;
    } finally {
      if (state.activeFileLoadController === controller) {
        state.activeFileLoadController = null;
      }
      if (fileInput) fileInput.value = '';
    }
  }

  fileInput.addEventListener('change', async e => {
    const files = (e && e.target && e.target.files) || (fileInput && fileInput.files);
    const file = files && files[0];
    if (!file) return;
    await handleFileSelection(file);
  });

  async function tryAutoLoad() {
    const candidates = [
      'perfiles_usuarios.json',
      '../perfiles_usuarios.json',
      '../../perfiles_usuarios.json',
      '../test run abs/release/perfiles_usuarios.json'
    ];
    for (const url of candidates) {
      if (state.activeFileLoadController) return;
      const controller = createCancelController();
      try {
        const res = await fetch(url, { signal: controller.signal });
        if (res.ok) {
          state.activeFileLoadController = controller;
          await LoadingModal.show(
            '📂 Cargando dataset automáticamente',
            `Descargando ${url}...`,
            null,
            { onCancel: () => controller.abort() }
          );
          const json = await res.json();
          throwIfAborted(controller.signal);
          await loadData(json, url, { signal: controller.signal });
          LoadingModal.hide();
          return;
        }
      } catch (err) {
        LoadingModal.hide();
        if (isAbortError(err) || controller.signal.aborted) {
          statusText.textContent = 'Carga automática cancelada · Esperando archivo de datos...';
          statusMeta.textContent = '';
          return;
        }
      } finally {
        if (state.activeFileLoadController === controller) {
          state.activeFileLoadController = null;
        }
      }
    }
  }


  Object.assign(fn, {
    loadData,
    clearMemory,
    closeFilesMenu,
    handleFileSelection,
    tryAutoLoad
  });
})();
