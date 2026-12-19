/**
 * Reddit Feed Viewer - Módulo Feed (Feed Builder, Generación, Paginación, Cards e Imágenes en Comentarios)
 */
(function () {
  'use strict';

  const App = window.__RedditFeedViewerApp;
  const { state, fn, savedScrollByView, commentsByPostId, postById, FEED_PAGE_SIZE, escapeHtml } = App;
  const { fileInput, feedTitleSearch, clearTitleSearchBtn, subCheckboxList, subsSelectAll, subsSelectNone, feedDateRangeAvailable, feedDateFrom, feedDateTo, clearDatesBtn, feedSortSelect, applyFeedBtn, feedCounterBadge, feedItemCount, feedEmptyState, feedItemsList, feedPagination, feedLoadMore, feedPaginationInfo, feedScrollDatePill, feedToolbar, feedToolbarCount, feedSortChips, openFeedBuilderBtn, emptyOpenBuilderBtn, feedBuilderDialog, feedBuilderCloseBtn, feedBuilderFileBar, feedBuilderFileStatus, feedBuilderFileHint, feedBuilderUploadBtn, feedBuilderFieldset } = App.dom;

  // =========================================================================
  // 8. Feed Builder: Checkboxes de Comunidades y Rango de Fechas
  // =========================================================================
  function buildSubCheckboxes() {
    subCheckboxList.innerHTML = '';

    if (state.availableSubreddits.size === 0) {
      subCheckboxList.innerHTML = '<p class="sidebar-empty-hint">No hay comunidades disponibles.</p>';
      return;
    }

    // Contar posts por comunidad (incluyendo posts de autores [deleted] presentes en postById)
    const subPostCounts = new Map();
    postById.forEach(it => {
      const sub = it.subreddit || 'otros';
      subPostCounts.set(sub, (subPostCounts.get(sub) || 0) + 1);
    });

    const sorted = Array.from(state.availableSubreddits).sort();
    sorted.forEach(sub => {
      const id = `sub-chk-${sub}`;
      const count = subPostCounts.get(sub) || 0;

      const wrapper = document.createElement('div');
      wrapper.className = 'sub-checkbox-item';

      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.id = id;
      chk.value = sub;
      chk.checked = true; // seleccionadas por defecto
      chk.className = 'sub-chk';

      const lbl = document.createElement('label');
      lbl.htmlFor = id;
      lbl.textContent = `r/${sub}`;

      const cnt = document.createElement('span');
      cnt.className = 'sub-checkbox-count';
      cnt.textContent = count.toLocaleString();

      wrapper.appendChild(chk);
      wrapper.appendChild(lbl);
      wrapper.appendChild(cnt);
      subCheckboxList.appendChild(wrapper);
    });
  }

  subsSelectAll.addEventListener('click', () => {
    subCheckboxList.querySelectorAll('.sub-chk').forEach(c => { c.checked = true; });
  });

  subsSelectNone.addEventListener('click', () => {
    subCheckboxList.querySelectorAll('.sub-chk').forEach(c => { c.checked = false; });
  });

  clearDatesBtn.addEventListener('click', () => {
    feedDateFrom.value = '';
    feedDateTo.value = '';
  });

  // =========================================================================
  // 9. Feed Builder: Generar Feed (Solo Posts por Defecto + Buscador por Título)
  // =========================================================================
  let titleSearchDebounce = null;

  function normalizeSearchText(str) {
    if (!str) return '';
    return String(str)
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
  }

  function highlightTitleHtml(rawTitle, terms) {
    const safeTitle = escapeHtml(rawTitle || '(Sin título)');
    if (!terms || terms.length === 0) return safeTitle;

    // Resaltado seguro tolerante a mayúsculas/tildes sobre el texto original
    const escapedTerms = terms
      .filter(Boolean)
      .map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .map(t => t
        .replace(/a/g, '[aáàäâ]')
        .replace(/e/g, '[eéèëê]')
        .replace(/i/g, '[iíìïî]')
        .replace(/o/g, '[oóòöô]')
        .replace(/u/g, '[uúùüû]')
        .replace(/n/g, '[nñ]')
      );
    if (escapedTerms.length === 0) return safeTitle;

    try {
      const rx = new RegExp(`(${escapedTerms.join('|')})`, 'gi');
      return safeTitle.replace(rx, '<mark class="title-highlight">$1</mark>');
    } catch (_) {
      return safeTitle;
    }
  }

  // =========================================================================
  // 8b. Control del Modal Amplio "Armar Feed"
  // =========================================================================

  function openFeedBuilderDialog() {
    if (!feedBuilderDialog) return;
    if (!feedBuilderDialog.open) {
      if (typeof feedBuilderDialog.showModal === 'function') feedBuilderDialog.showModal();
      else feedBuilderDialog.setAttribute('open', '');
    }
  }

  function closeFeedBuilderDialog() {
    if (!feedBuilderDialog) return;
    try {
      if (feedBuilderDialog.open && typeof feedBuilderDialog.close === 'function') {
        feedBuilderDialog.close();
      } else {
        feedBuilderDialog.removeAttribute('open');
      }
    } catch (_) {}
  }

  function updateFeedDateRangeUI(loaded) {
    const hasValidRange = Boolean(loaded && state.datasetDateRange.minTs !== null && state.datasetDateRange.maxTs !== null);
    const minIso = hasValidRange ? state.datasetDateRange.minIsoArt : '';
    const maxIso = hasValidRange ? state.datasetDateRange.maxIsoArt : '';

    if (feedDateFrom) {
      feedDateFrom.min = minIso;
      feedDateFrom.max = maxIso;
    }
    if (feedDateTo) {
      feedDateTo.min = minIso;
      feedDateTo.max = maxIso;
    }

    if (!feedDateRangeAvailable) return;

    if (!loaded) {
      feedDateRangeAvailable.classList.remove('has-range');
      feedDateRangeAvailable.removeAttribute('title');
      feedDateRangeAvailable.textContent = 'Cargá un archivo JSON para detectar el período disponible.';
      return;
    }

    if (!hasValidRange) {
      feedDateRangeAvailable.classList.remove('has-range');
      feedDateRangeAvailable.removeAttribute('title');
      feedDateRangeAvailable.textContent = 'Sin fechas registradas en el archivo cargado.';
      return;
    }

    const sameDay = state.datasetDateRange.minDisplayArt === state.datasetDateRange.maxDisplayArt;
    feedDateRangeAvailable.classList.add('has-range');
    feedDateRangeAvailable.setAttribute(
      'title',
      `Primer registro: ${state.datasetDateRange.minDateTimeArt} ART · Último registro: ${state.datasetDateRange.maxDateTimeArt} ART`
    );
    if (sameDay) {
      feedDateRangeAvailable.innerHTML = `📅 Disponible en JSON: <strong>${escapeHtml(state.datasetDateRange.minDisplayArt)}</strong>`;
    } else {
      feedDateRangeAvailable.innerHTML = `📅 Disponible en JSON: <strong>${escapeHtml(state.datasetDateRange.minDisplayArt)}</strong> al <strong>${escapeHtml(state.datasetDateRange.maxDisplayArt)}</strong>`;
    }
  }

  function setFeedBuilderDataState(loaded, sourceName = '', meta = null) {
    if (feedBuilderFieldset) feedBuilderFieldset.disabled = !loaded;
    if (applyFeedBtn) applyFeedBtn.disabled = !loaded;
    if (feedBuilderFileBar) feedBuilderFileBar.classList.toggle('is-loaded', loaded);
    updateFeedDateRangeUI(loaded);

    if (!loaded) {
      state.hasGeneratedFeedOnce = false;
      if (feedBuilderCloseBtn) feedBuilderCloseBtn.classList.add('hidden');
      if (feedBuilderFileStatus) feedBuilderFileStatus.textContent = 'Sin archivo cargado';
      if (feedBuilderFileHint) {
        feedBuilderFileHint.innerHTML = 'Seleccioná un archivo <code>perfiles_usuarios.json</code> para desbloquear los filtros.';
      }
      if (feedBuilderUploadBtn) {
        feedBuilderUploadBtn.textContent = '📂 Cargar JSON';
        feedBuilderUploadBtn.className = 'btn btn-primary';
      }
    } else {
      if (feedBuilderFileStatus) feedBuilderFileStatus.textContent = `✅ ${sourceName || 'Dataset cargado'}`;
      if (feedBuilderFileHint) {
        const postsCnt = (meta && meta.posts_totales_indexados) ? meta.posts_totales_indexados : postById.size;
        const commsCnt = (meta && meta.comentarios_totales_indexados) ? meta.comentarios_totales_indexados : commentsByPostId.size;
        const hasRange = state.datasetDateRange.minTs !== null && state.datasetDateRange.maxTs !== null;
        const sameDay = hasRange && state.datasetDateRange.minDisplayArt === state.datasetDateRange.maxDisplayArt;
        const rangeSuffix = hasRange
          ? ` · 📅 ${sameDay ? state.datasetDateRange.minDisplayArt : `${state.datasetDateRange.minDisplayArt} – ${state.datasetDateRange.maxDisplayArt}`}`
          : '';
        feedBuilderFileHint.textContent = `${postsCnt.toLocaleString()} publicaciones · ${state.allProfiles.length.toLocaleString()} perfiles · ${commsCnt.toLocaleString()} comentarios indexados${rangeSuffix}.`;
      }
      if (feedBuilderUploadBtn) {
        feedBuilderUploadBtn.textContent = '📂 Cambiar JSON';
        feedBuilderUploadBtn.className = 'btn btn-secondary';
      }
      if (feedBuilderCloseBtn) {
        feedBuilderCloseBtn.classList.toggle('hidden', !state.hasGeneratedFeedOnce);
      }
    }
  }

  if (feedBuilderUploadBtn) {
    feedBuilderUploadBtn.addEventListener('click', () => {
      if (fileInput) fileInput.click();
    });
  }
  if (openFeedBuilderBtn) {
    openFeedBuilderBtn.addEventListener('click', openFeedBuilderDialog);
  }
  if (emptyOpenBuilderBtn) {
    emptyOpenBuilderBtn.addEventListener('click', openFeedBuilderDialog);
  }
  if (feedBuilderCloseBtn) {
    feedBuilderCloseBtn.addEventListener('click', closeFeedBuilderDialog);
  }
  if (feedBuilderDialog) {
    // Evitar cerrar con Escape si todavía no se cargó ningún archivo ni se generó el feed inicial
    feedBuilderDialog.addEventListener('cancel', e => {
      if (!state.hasGeneratedFeedOnce) e.preventDefault();
    });
    feedBuilderDialog.addEventListener('click', e => {
      if (e.target === feedBuilderDialog && state.hasGeneratedFeedOnce) {
        closeFeedBuilderDialog();
      }
    });
  }

  if (feedTitleSearch) {
    feedTitleSearch.addEventListener('input', () => {
      const hasVal = feedTitleSearch.value.trim().length > 0;
      if (clearTitleSearchBtn) clearTitleSearchBtn.classList.toggle('hidden', !hasVal);
    });

    feedTitleSearch.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (postById.size > 0) applyFeedAndCloseBuilder();
      }
    });
  }

  if (clearTitleSearchBtn) {
    clearTitleSearchBtn.addEventListener('click', () => {
      feedTitleSearch.value = '';
      clearTitleSearchBtn.classList.add('hidden');
      feedTitleSearch.focus();
    });
  }

  function applyFeedAndCloseBuilder() {
    if (postById.size === 0) return;
    state.hasGeneratedFeedOnce = true;
    if (feedBuilderCloseBtn) feedBuilderCloseBtn.classList.remove('hidden');
    fn.showView('feed');
    generateFeed();
    if (window.RedditActivityController && typeof window.RedditActivityController.onFeedFiltersApplied === 'function') {
      window.RedditActivityController.onFeedFiltersApplied({
        subreddits: new Set(state.activeFeedSubs),
        dateFrom: feedDateFrom ? feedDateFrom.value : '',
        dateTo: feedDateTo ? feedDateTo.value : ''
      });
    }
    closeFeedBuilderDialog();
  }

  applyFeedBtn.addEventListener('click', applyFeedAndCloseBuilder);

  function generateFeed() {
    if (state.allProfiles.length === 0) {
      alert('Primero cargá un archivo perfiles_usuarios.json.');
      return;
    }

    const selectedSubs = new Set(
      Array.from(subCheckboxList.querySelectorAll('.sub-chk:checked')).map(c => c.value)
    );
    state.activeFeedSubs = new Set(selectedSubs);
    const sortMode = feedSortSelect.value;

    const rawQuery = state.activeTitleQuery || (feedTitleSearch ? feedTitleSearch.value.trim() : '');
    const normQuery = normalizeSearchText(rawQuery);
    state.activeTitleTerms = normQuery ? normQuery.split(/\s+/).filter(Boolean) : [];
    fn.updateActiveSearchChipUI();

    let fromTs = null;
    let toTs   = null;
    if (feedDateFrom.value) {
      fromTs = new Date(feedDateFrom.value + 'T00:00:00-03:00').getTime() / 1000;
    }
    if (feedDateTo.value) {
      toTs = new Date(feedDateTo.value + 'T23:59:59-03:00').getTime() / 1000;
    }

    // Recorrer directamente el índice postById (20x más rápido que escanear todos los comentarios)
    const postsList = [];
    postById.forEach(it => {
      // Filtro por subreddit
      const sub = it.subreddit || '';
      if (selectedSubs.size > 0 && !selectedSubs.has(sub)) return;

      // Filtro por fechas
      const ts = it.created_utc || 0;
      if (fromTs !== null && ts < fromTs) return;
      if (toTs   !== null && ts > toTs)   return;

      // Filtro por palabras clave en el título (multi-palabra AND, sin distinguir tildes)
      if (state.activeTitleTerms.length > 0) {
        if (it._titleNorm === undefined) {
          it._titleNorm = normalizeSearchText(it.titulo || '');
        }
        for (let i = 0; i < state.activeTitleTerms.length; i++) {
          if (!it._titleNorm.includes(state.activeTitleTerms[i])) return;
        }
      }

      postsList.push(it);
    });

    // Ordenamiento
    postsList.sort((a, b) => compareFeedPosts(a, b, sortMode));

    state.feedItems = postsList;
    state.feedPage  = 0;
    savedScrollByView.feed = 0;

    feedItemCount.textContent = postsList.length.toLocaleString();
    feedCounterBadge.classList.remove('hidden');

    feedEmptyState.classList.add('hidden');
    feedItemsList.innerHTML = '';
    feedItemsList.classList.remove('hidden');
    syncFeedSortUI(sortMode);

    if (postsList.length === 0) {
      if (feedToolbar) feedToolbar.classList.add('hidden');
      feedItemsList.innerHTML = '<div class="empty-state" style="text-align:center;padding:3rem;">No se encontraron publicaciones con esos filtros.</div>';
      feedPagination.classList.add('hidden');
      return;
    }

    if (feedToolbar) {
      feedToolbar.classList.remove('hidden');
      if (feedToolbarCount) {
        feedToolbarCount.textContent = `${postsList.length.toLocaleString()} publicaciones`;
      }
    }

    renderFeedPage();
  }

  function getPostCommentCount(it) {
    if (!it) return 0;
    const pid = it.id || it.post_id || '';
    if (pid && commentsByPostId.has(pid)) {
      return commentsByPostId.get(pid).length;
    }
    return Math.max(0, Number(it.num_comments) || 0);
  }

  function getPostControversyRatio(it) {
    if (!it) return 0;
    const comments = getPostCommentCount(it);
    const score = Number(it.score) || 0;
    return comments / (Math.abs(score) + 1);
  }

  function compareFeedPosts(a, b, sortMode) {
    if (sortMode === 'date_asc') {
      return (a.created_utc || 0) - (b.created_utc || 0);
    }
    if (sortMode === 'score_desc') {
      const diff = (Number(b.score) || 0) - (Number(a.score) || 0);
      if (diff !== 0) return diff;
      return (b.created_utc || 0) - (a.created_utc || 0);
    }
    if (sortMode === 'comments_desc') {
      const diff = getPostCommentCount(b) - getPostCommentCount(a);
      if (diff !== 0) return diff;
      const scoreDiff = (Number(b.score) || 0) - (Number(a.score) || 0);
      if (scoreDiff !== 0) return scoreDiff;
      return (b.created_utc || 0) - (a.created_utc || 0);
    }
    if (sortMode === 'controversial_desc') {
      const diff = getPostControversyRatio(b) - getPostControversyRatio(a);
      if (Math.abs(diff) > 1e-12) return diff > 0 ? 1 : -1;
      const commentsDiff = getPostCommentCount(b) - getPostCommentCount(a);
      if (commentsDiff !== 0) return commentsDiff;
      return (b.created_utc || 0) - (a.created_utc || 0);
    }
    return (b.created_utc || 0) - (a.created_utc || 0); // date_desc por defecto
  }

  function syncFeedSortUI(sortMode) {
    if (feedSortSelect && feedSortSelect.value !== sortMode) {
      feedSortSelect.value = sortMode;
    }
    feedSortChips.forEach(btn => {
      const isActive = btn.dataset.feedSort === sortMode;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });
  }

  // Reordena al instante el feed ya cargado sin volver a filtrar todo el dataset
  function resortLoadedFeed(sortMode) {
    syncFeedSortUI(sortMode);
    if (!state.feedItems || state.feedItems.length === 0) return;

    state.feedItems.sort((a, b) => compareFeedPosts(a, b, sortMode));

    state.feedPage = 0;
    feedItemsList.innerHTML = '';
    hideFeedScrollDatePill();
    renderFeedPage();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  feedSortChips.forEach(btn => {
    btn.addEventListener('click', () => {
      resortLoadedFeed(btn.dataset.feedSort);
    });
  });

  if (feedSortSelect) {
    feedSortSelect.addEventListener('change', () => {
      if (state.feedItems.length > 0) {
        resortLoadedFeed(feedSortSelect.value);
      } else {
        syncFeedSortUI(feedSortSelect.value);
      }
    });
  }

  function renderFeedPage() {
    const start = state.feedPage * FEED_PAGE_SIZE;
    const slice = state.feedItems.slice(start, start + FEED_PAGE_SIZE);

    slice.forEach(it => {
      const card = buildPostCard(it);
      feedItemsList.appendChild(card);
    });

    state.feedPage++;
    const shown = Math.min(state.feedPage * FEED_PAGE_SIZE, state.feedItems.length);

    if (shown < state.feedItems.length) {
      feedPagination.classList.remove('hidden');
      feedPaginationInfo.textContent = `Mostrando ${shown.toLocaleString()} de ${state.feedItems.length.toLocaleString()} publicaciones`;
    } else {
      feedPagination.classList.add('hidden');
      feedPaginationInfo.textContent = '';
    }
  }

  feedLoadMore.addEventListener('click', renderFeedPage);

  // Indicador flotante de Mes y Año al desplazarse en el Feed (estilo Google Photos)
  const MONTHS_ES = [
    'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
    'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
  ];
  let feedScrollHideTimer = null;
  let feedScrollRafPending = false;

  function hideFeedScrollDatePill() {
    if (feedScrollDatePill) feedScrollDatePill.classList.remove('is-visible');
    if (feedScrollHideTimer) {
      clearTimeout(feedScrollHideTimer);
      feedScrollHideTimer = null;
    }
  }

  function updateFeedScrollDatePill() {
    feedScrollRafPending = false;
    if (!feedScrollDatePill) return;

    const isFeedActive = document.body.classList.contains('view-feed') &&
      feedItemsList && !feedItemsList.classList.contains('hidden');
    const cards = isFeedActive ? feedItemsList.children : null;
    const isChronoSort = !feedSortSelect || feedSortSelect.value === 'date_desc' || feedSortSelect.value === 'date_asc';

    if (!isFeedActive || !isChronoSort || !cards || cards.length < 6) {
      hideFeedScrollDatePill();
      return;
    }

    const docEl = document.documentElement;
    const maxScroll = Math.max(0, docEl.scrollHeight - window.innerHeight);
    if (maxScroll < 300) {
      hideFeedScrollDatePill();
      return;
    }

    // Búsqueda binaria O(log N) de la tarjeta más cercana al tope visible (120px)
    const anchorY = 120;
    let lo = 0;
    let hi = cards.length - 1;
    let bestIdx = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const top = cards[mid].getBoundingClientRect().top;
      if (top <= anchorY) {
        bestIdx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    const ts = Number(cards[bestIdx] && cards[bestIdx].dataset ? cards[bestIdx].dataset.ts : 0);
    if (!ts) return;

    // Convertir a Hora Argentina (ART, UTC-3)
    const art = new Date((ts - 10800) * 1000);
    const label = `${MONTHS_ES[art.getUTCMonth()]} ${art.getUTCFullYear()}`;
    if (feedScrollDatePill.textContent !== label) {
      feedScrollDatePill.textContent = label;
    }

    // Posicionar verticalmente acompañando la barra de scroll (estilo Google Photos)
    const progress = Math.max(0, Math.min(1, window.scrollY / maxScroll));
    const minTop = 84;
    const maxTop = Math.max(minTop, window.innerHeight - 54);
    const pillTop = Math.round(minTop + progress * (maxTop - minTop));
    feedScrollDatePill.style.top = `${pillTop}px`;
    feedScrollDatePill.classList.add('is-visible');

    if (feedScrollHideTimer) clearTimeout(feedScrollHideTimer);
    feedScrollHideTimer = setTimeout(() => {
      feedScrollDatePill.classList.remove('is-visible');
    }, 1350);
  }

  window.addEventListener('scroll', () => {
    if (!feedScrollDatePill || !document.body.classList.contains('view-feed')) return;
    if (!feedScrollRafPending) {
      feedScrollRafPending = true;
      requestAnimationFrame(updateFeedScrollDatePill);
    }
  }, { passive: true });

  // =========================================================================
  // 10. Construcción de Tarjeta de Publicación en el Feed e Imágenes en Comentarios
  // =========================================================================
  function normalizeCommentImageUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    const decoded = rawUrl.trim().replace(/&amp;/gi, '&');
    if (!/^https?:\/\//i.test(decoded)) return '';
    return decoded;
  }

  // Convierte tokens nativos de Giphy en Reddit (giphy|<id> o giphy|<id>|<variante>)
  // y enlaces de página giphy.com/gifs/(slug-)<id> a la URL directa del GIF en CDN.
  function resolveGiphyCommentUrl(rawTarget) {
    if (!rawTarget || typeof rawTarget !== 'string') return '';
    const trimmed = rawTarget.trim().replace(/&amp;/gi, '&');
    const tokenMatch = trimmed.match(/^giphy\|([A-Za-z0-9_-]+)(?:\|[A-Za-z0-9_-]+)?$/i);
    if (tokenMatch) {
      return `https://i.giphy.com/media/${tokenMatch[1]}/giphy.gif`;
    }
    const shareMatch = trimmed.match(/^https?:\/\/(?:www\.)?giphy\.com\/gifs\/(?:[A-Za-z0-9_-]+-)?([A-Za-z0-9]{10,32})\/?(?:[?#][^\s]*)?$/i);
    if (shareMatch) {
      return `https://i.giphy.com/media/${shareMatch[1]}/giphy.gif`;
    }
    return '';
  }

  function isDirectImageUrl(url) {
    const normalized = normalizeCommentImageUrl(url);
    if (!normalized) return false;
    const lower = normalized.toLowerCase();
    const [withoutHash] = lower.split('#');
    const [cleanPath, query = ''] = withoutHash.split('?');

    // Excluir formatos explícitos de video (ej. gifv, mp4 o previews animados mp4 de Reddit)
    if (
      cleanPath.endsWith('.mp4') ||
      cleanPath.endsWith('.webm') ||
      cleanPath.endsWith('.mov') ||
      cleanPath.endsWith('.gifv') ||
      cleanPath.endsWith('.m3u8') ||
      /(?:^|&)format=mp4(?:&|$)/i.test(query)
    ) {
      return false;
    }

    if (
      cleanPath.endsWith('.jpg') ||
      cleanPath.endsWith('.jpeg') ||
      cleanPath.endsWith('.png') ||
      cleanPath.endsWith('.gif') ||
      cleanPath.endsWith('.webp') ||
      cleanPath.endsWith('.avif')
    ) {
      return true;
    }

    // Hosts dedicados de imágenes de Reddit / Imgur / CDN de Giphy (incluye preview.redd.it con firma)
    const hostMatch = normalized.match(/^https?:\/\/([^/?#]+)(\/[^?#]*)?/i);
    if (hostMatch) {
      const host = hostMatch[1].toLowerCase();
      const pathname = hostMatch[2] || '';
      if (
        pathname.length > 1 &&
        (host === 'i.redd.it' ||
          host === 'preview.redd.it' ||
          host === 'external-preview.redd.it' ||
          host === 'i.imgur.com' ||
          host === 'i.giphy.com' ||
          /^media[0-4]?\.giphy\.com$/.test(host))
      ) {
        return true;
      }
    }
    return false;
  }

  function stripTrailingUrlPunctuation(url) {
    let clean = url;
    let trailing = '';
    while (clean.length > 0) {
      const last = clean[clean.length - 1];
      if ('.,;:!?]}>"\''.includes(last)) {
        trailing = last + trailing;
        clean = clean.slice(0, -1);
      } else if (last === ')') {
        const opens = (clean.match(/\(/g) || []).length;
        const closes = (clean.match(/\)/g) || []).length;
        if (closes > opens) {
          trailing = last + trailing;
          clean = clean.slice(0, -1);
        } else {
          break;
        }
      } else {
        break;
      }
    }
    return { clean, trailing };
  }

  function extractCommentImages(rawText, options = {}) {
    const hasText = typeof rawText === 'string' && rawText.length > 0;
    const rawMediaUrls = options && Array.isArray(options.mediaUrls) ? options.mediaUrls : [];
    const mediaMap = options && options.mediaMap && typeof options.mediaMap === 'object' ? options.mediaMap : null;

    if (!hasText && rawMediaUrls.length === 0) {
      return { cleanedText: '', images: [] };
    }

    const images = [];
    const seen = new Set();
    const pushImage = (rawUrl, altText) => {
      const giphyConverted = resolveGiphyCommentUrl(rawUrl);
      const normalized = normalizeCommentImageUrl(giphyConverted || rawUrl);
      if (!normalized || !isDirectImageUrl(normalized)) return false;
      if (!seen.has(normalized)) {
        seen.add(normalized);
        const cleanAlt = (altText || '').trim();
        images.push({
          url: normalized,
          alt: cleanAlt && !/^https?:\/\//i.test(cleanAlt) ? cleanAlt : 'Imagen en comentario'
        });
      }
      return true;
    };

    const extraMediaUrls = [];
    for (let i = 0; i < rawMediaUrls.length; i++) {
      const norm = normalizeCommentImageUrl(rawMediaUrls[i]);
      if (norm && isDirectImageUrl(norm) && !extraMediaUrls.includes(norm)) {
        extraMediaUrls.push(norm);
      }
    }
    const consumedExtraUrls = new Set();
    let resolvedGiphyTokens = 0;

    const matchTokenAgainstExtraUrls = (rawToken) => {
      if (mediaMap && mediaMap[rawToken]) {
        const mapped = normalizeCommentImageUrl(mediaMap[rawToken]);
        if (mapped && isDirectImageUrl(mapped)) {
          consumedExtraUrls.add(mapped);
          return mapped;
        }
      }

      const lowerToken = rawToken.toLowerCase();
      if (/^[a-z0-9]{8,32}$/i.test(rawToken)) {
        for (let i = 0; i < extraMediaUrls.length; i++) {
          const u = extraMediaUrls[i];
          if (!consumedExtraUrls.has(u) && u.toLowerCase().includes(lowerToken)) {
            consumedExtraUrls.add(u);
            return u;
          }
        }
      }

      const emoteMatch = rawToken.match(/^emote\|([A-Za-z0-9_-]+)\|([A-Za-z0-9_-]+)$/i);
      if (emoteMatch) {
        const pack = emoteMatch[1].toLowerCase();
        const emoteId = emoteMatch[2].toLowerCase();
        for (let i = 0; i < extraMediaUrls.length; i++) {
          const u = extraMediaUrls[i];
          const lu = u.toLowerCase();
          if (!consumedExtraUrls.has(u) && (lu.includes(emoteId) || lu.includes(pack))) {
            consumedExtraUrls.add(u);
            return u;
          }
        }
        for (let i = 0; i < extraMediaUrls.length; i++) {
          const u = extraMediaUrls[i];
          if (!consumedExtraUrls.has(u) && !/^https?:\/\/external-preview\.redd\.it\//i.test(u)) {
            consumedExtraUrls.add(u);
            return u;
          }
        }
        if (pack === 'free_emotes_pack') {
          return `https://www.redditstatic.com/marketplace-assets/v1/core/emotes/snoomoji_emotes/free_emotes_pack/${emoteMatch[2]}.gif`;
        }
      }

      return '';
    };

    let text = hasText ? rawText : '';

    // 0. Tokens inline nativos de Reddit sin esquema http(s): ![gif](giphy|ID|...), ![img](emote|...), ![img](media_id)
    if (text) {
      text = text.replace(/!\[([^\]]*)\]\((?!https?:\/\/)([^\s)]+)\)/gi, (match, alt, token) => {
        const cleanToken = (token || '').trim();
        if (!cleanToken) return match;

        const giphyUrl = resolveGiphyCommentUrl(cleanToken);
        if (giphyUrl) {
          resolvedGiphyTokens++;
          if (mediaMap && mediaMap[cleanToken]) {
            const mappedMirror = normalizeCommentImageUrl(mediaMap[cleanToken]);
            if (mappedMirror) consumedExtraUrls.add(mappedMirror);
          }
          return pushImage(giphyUrl, alt || 'GIF') ? '' : match;
        }

        const resolvedExtra = matchTokenAgainstExtraUrls(cleanToken);
        if (resolvedExtra && pushImage(resolvedExtra, alt || 'Imagen en comentario')) {
          return '';
        }

        return match;
      });
    }

    // 1. Imágenes en sintaxis Markdown: ![alt](https://...)
    if (text) {
      text = text.replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/gi, (match, alt, url) => {
        const normOrig = normalizeCommentImageUrl(url);
        if (normOrig) consumedExtraUrls.add(normOrig);
        return pushImage(url, alt) ? '' : match;
      });
    }

    // 2. Enlaces Markdown que apuntan a una imagen directa: [label](https://...)
    if (text) {
      text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/gi, (match, label, url) => {
        const normOrig = normalizeCommentImageUrl(url);
        if (!pushImage(url, label)) return match;
        if (normOrig) consumedExtraUrls.add(normOrig);
        const trimmedLabel = (label || '').trim();
        const normLabel = normalizeCommentImageUrl(trimmedLabel);
        if (!trimmedLabel || (normLabel && normLabel === normOrig)) return '';
        return trimmedLabel;
      });
    }

    // 3. URLs sueltas en el texto plano
    if (text) {
      text = text.replace(/https?:\/\/[^\s<>"'`]+/gi, (match) => {
        const { clean, trailing } = stripTrailingUrlPunctuation(match);
        const normOrig = normalizeCommentImageUrl(clean);
        if (pushImage(clean, '')) {
          if (normOrig) consumedExtraUrls.add(normOrig);
          return trailing && !'.,;:!?'.includes(trailing) ? trailing : '';
        }
        return match;
      });
    }

    // 4. Adjuntar media_urls restantes del comentario (evitando duplicar el espejo external-preview.redd.it de Giphy)
    let giphyMirrorsToSkip = resolvedGiphyTokens;
    for (let i = 0; i < extraMediaUrls.length; i++) {
      const u = extraMediaUrls[i];
      if (consumedExtraUrls.has(u) || seen.has(u)) continue;
      if (giphyMirrorsToSkip > 0 && /^https?:\/\/external-preview\.redd\.it\/[^?#]+\.gif(?:[?#]|$)/i.test(u)) {
        giphyMirrorsToSkip--;
        continue;
      }
      pushImage(u, 'Imagen en comentario');
    }

    const cleanedText = text
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    return { cleanedText, images };
  }

  function renderCommentBodyHtml(rawText, options = {}) {
    const {
      maxLength = 0,
      compact = false,
      offline = state.strictOfflineMode,
      emptyFallback = '',
      mediaUrls = null,
      mediaMap = null
    } = options;

    const { cleanedText, images } = extractCommentImages(rawText, { mediaUrls, mediaMap });
    let displayText = cleanedText;
    if (maxLength > 0 && displayText.length > maxLength) {
      displayText = displayText.slice(0, Math.max(1, maxLength - 1)).trimEnd() + '…';
    }

    if (images.length === 0) {
      return displayText ? escapeHtml(displayText) : escapeHtml(emptyFallback);
    }

    const textHtml = displayText
      ? `<div class="comment-body-text">${escapeHtml(displayText)}</div>`
      : '';

    const mediaItemsHtml = images.map((img) => {
      const safeUrl = escapeHtml(img.url);
      const safeAlt = escapeHtml(img.alt);
      if (offline) {
        return (
          `<div class="comment-image-offline" data-comment-img-offline="true">` +
            `<span class="comment-image-offline-icon" aria-hidden="true">📴</span>` +
            `<div class="comment-image-offline-info">` +
              `<span class="comment-image-offline-title">Imagen oculta — Modo Offline Estricto activo</span>` +
              `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer" class="comment-image-fallback-link">${safeUrl} ↗</a>` +
            `</div>` +
          `</div>`
        );
      }
      return (
        `<figure class="comment-image-card">` +
          `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer" class="comment-image-link" title="Abrir imagen original en pestaña nueva">` +
            `<img src="${safeUrl}" alt="${safeAlt}" class="comment-inline-image" loading="lazy" decoding="async" referrerpolicy="no-referrer">` +
          `</a>` +
          `<div class="comment-image-fallback hidden" role="status">` +
            `<span>🖼️ No se pudo cargar la imagen.</span>` +
            `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer" class="comment-image-fallback-link">Abrir enlace original ↗</a>` +
          `</div>` +
        `</figure>`
      );
    }).join('');

    const compactClass = compact ? ' comment-media-list--compact' : '';
    return `${textHtml}<div class="comment-media-list${compactClass}">${mediaItemsHtml}</div>`;
  }

  // Fallback global (fase capture) para imágenes de comentarios que fallen al cargar (403/404/expiradas)
  document.addEventListener('error', (event) => {
    const target = event.target;
    if (!target || target.tagName !== 'IMG' || !target.classList || !target.classList.contains('comment-inline-image')) {
      return;
    }
    const card = typeof target.closest === 'function' ? target.closest('.comment-image-card') : null;
    if (!card) return;
    card.classList.add('comment-image-card--error');
    const link = card.querySelector('.comment-image-link');
    const fallback = card.querySelector('.comment-image-fallback');
    if (link) link.classList.add('hidden');
    if (fallback) fallback.classList.remove('hidden');
  }, true);

  function detectPostMediaBadge(it) {
    const url = it.url || it.original_url || '';
    const permalink = it.permalink || '';
    if (!url) return '';
    if (isDirectImageUrl(url)) return '<span class="badge">🖼️ Imagen</span>';
    if (url.includes('v.redd.it/') || (it.post_type === 'video')) return '<span class="badge">🎬 Video</span>';
    if (url.includes('/gallery/') || (it.post_type === 'gallery')) return '<span class="badge">🖼️ Galería</span>';
    if (permalink && url !== permalink && !url.includes('reddit.com/r/')) {
      return '<span class="badge">🔗 Enlace externo</span>';
    }
    return '';
  }

  function buildPostCard(it) {
    const card = document.createElement('article');
    card.className = 'timeline-item timeline-item-post';
    card.dataset.ts = String(it.created_utc || 0);

    const author = it._author || it.author || '[deleted]';
    const isDeletedAuthor = author === '[deleted]' || author === '[removed]';
    const initial = isDeletedAuthor ? '?' : (author[0] || 'U').toUpperCase();
    const commentsForThisPost = getPostCommentCount(it);
    const subLabel = it.subreddit ? `r/${it.subreddit}` : '';
    const mediaBadge = detectPostMediaBadge(it);
    const bodyText = it.cuerpo || it.selftext || '';
    const authorLinkHtml = isDeletedAuthor
      ? `<span style="color: var(--text-muted); font-style: italic;">[deleted]</span>`
      : `<a href="#" class="author-user-link feed-author-link" data-user="${escapeHtml(author)}">u/${escapeHtml(author)}</a>`;

    card.innerHTML = `
      <div class="feed-item-author">
        <div class="feed-item-author-avatar">${initial}</div>
        <span>Publicado por </span>
        ${authorLinkHtml}
      </div>

      <div class="timeline-item-header">
        <div class="timeline-item-meta">
          <span class="badge badge-post">📝 POST</span>
          ${subLabel ? `<span class="badge badge-sub">${escapeHtml(subLabel)}</span>` : ''}
          ${it.flair ? `<span class="badge badge-flair">${escapeHtml(it.flair)}</span>` : ''}
          ${mediaBadge}
          <span>${escapeHtml(it.date_art || '')}</span>
        </div>
        <span class="timeline-score">▲ ${it.score || 0}</span>
      </div>

      <div class="timeline-item-main">
        <h4 class="timeline-post-title post-clickable-title" style="cursor: pointer;" title="Abrir publicación y ver árbol de comentarios">${highlightTitleHtml(it.titulo || '(Sin título)', state.activeTitleTerms)}</h4>
        ${bodyText ? `<div class="timeline-post-selftext-preview">${escapeHtml(bodyText)}</div>` : ''}
      </div>

      <div class="timeline-item-footer">
        <button type="button" class="btn btn-secondary view-discussion-btn" style="font-size: 0.78rem; padding: 0.35rem 0.7rem;">
          💬 Ver contenido y discusión (${commentsForThisPost} comentarios) ↗
        </button>
        ${it.permalink ? `<a href="${it.permalink}" target="_blank" rel="noopener noreferrer" class="external-link">Abrir en Reddit ↗</a>` : ''}
      </div>
    `;

    // Clic en el nombre del autor -> ir al perfil completo
    const authorLink = card.querySelector('.feed-author-link');
    if (authorLink) {
      authorLink.addEventListener('click', (e) => {
        e.preventDefault();
        fn.navigateToUserProfile(author);
      });
    }

    // Clic en el título o en el botón "Ver discusión" -> abrir post y reconstruir árbol
    const openPost = () => fn.openPostDetail(it);
    card.querySelector('.post-clickable-title').addEventListener('click', openPost);
    card.querySelector('.view-discussion-btn').addEventListener('click', openPost);

    return card;
  }


  Object.assign(fn, {
    buildSubCheckboxes,
    openFeedBuilderDialog,
    closeFeedBuilderDialog,
    updateFeedDateRangeUI,
    setFeedBuilderDataState,
    generateFeed,
    resortLoadedFeed,
    getPostCommentCount,
    getPostControversyRatio,
    compareFeedPosts,
    hideFeedScrollDatePill,
    isDirectImageUrl,
    extractCommentImages,
    renderCommentBodyHtml
  });
})();
