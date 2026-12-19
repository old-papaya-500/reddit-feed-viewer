/**
 * Reddit Feed Viewer - Módulo Omnibox (Buscador Unificado y Búsquedas Recientes)
 */
(function () {
  'use strict';

  const App = window.__RedditFeedViewerApp;
  const { state, fn, postById, escapeHtml } = App;
  const { headerUserSearch, headerSearchClearBtn, headerSearchDropdown, feedActiveSearchChip, feedActiveSearchLabel, feedActiveSearchClearBtn, feedBuilderCloseBtn } = App.dom;

  // =========================================================================
  // 7. Omnibox en Header (Buscador unificado de Títulos de Posts y Usuarios)
  // =========================================================================
  let searchDebounceTimer = null;
  const OMNIBOX_RECENT_KEY = 'reddit_feed_viewer_omnibox_recent';
  const OMNIBOX_RECENT_MAX = 5;

  function loadRecentSearches() {
    try {
      const raw = localStorage.getItem(OMNIBOX_RECENT_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      return arr
        .filter(item => item && (item.type === 'title' || item.type === 'user') && typeof item.value === 'string' && item.value.trim())
        .slice(0, OMNIBOX_RECENT_MAX);
    } catch (_) {
      return [];
    }
  }

  function saveRecentSearch(type, value) {
    const clean = String(value || '').trim();
    if (!clean || (type !== 'title' && type !== 'user')) return;
    const current = loadRecentSearches();
    const normLower = clean.toLowerCase();
    const filtered = current.filter(item => !(item.type === type && item.value.toLowerCase() === normLower));
    filtered.unshift({ type, value: clean });
    try {
      localStorage.setItem(OMNIBOX_RECENT_KEY, JSON.stringify(filtered.slice(0, OMNIBOX_RECENT_MAX)));
    } catch (_) {}
  }

  function clearRecentSearches() {
    try {
      localStorage.removeItem(OMNIBOX_RECENT_KEY);
    } catch (_) {}
  }

  function updateActiveSearchChipUI() {
    if (!feedActiveSearchChip || !feedActiveSearchLabel) return;
    if (state.activeTitleQuery) {
      feedActiveSearchLabel.textContent = `🔍 Título: "${state.activeTitleQuery}"`;
      feedActiveSearchChip.classList.remove('hidden');
    } else {
      feedActiveSearchChip.classList.add('hidden');
    }
  }

  function applyTitleFilter(rawQuery) {
    clearTimeout(searchDebounceTimer);
    state.activeTitleQuery = String(rawQuery || '').trim();
    if (state.activeTitleQuery) {
      saveRecentSearch('title', state.activeTitleQuery);
    }
    if (headerUserSearch) headerUserSearch.value = state.activeTitleQuery;
    if (headerSearchClearBtn) headerSearchClearBtn.classList.toggle('hidden', !state.activeTitleQuery);
    if (headerSearchDropdown) headerSearchDropdown.classList.add('hidden');
    updateActiveSearchChipUI();

    if (postById.size > 0) {
      state.hasGeneratedFeedOnce = true;
      if (feedBuilderCloseBtn) feedBuilderCloseBtn.classList.remove('hidden');
      fn.closeFeedBuilderDialog();
      fn.showView('feed');
      fn.generateFeed();
    }
  }

  function getMatchingUsersForOmnibox(userQuery) {
    if (!userQuery || state.allProfiles.length === 0) return [];
    const filterByActiveFeed = state.activeFeedSubs.size > 0 && state.activeFeedSubs.size < state.availableSubreddits.size;
    return state.allProfiles.filter(p => {
      if (!p.usuario.toLowerCase().includes(userQuery)) return false;
      if (filterByActiveFeed) {
        const subs = p.metricas && Array.isArray(p.metricas.subreddits_activos)
          ? p.metricas.subreddits_activos
          : [];
        if (!subs.some(s => state.activeFeedSubs.has(s))) return false;
      }
      return true;
    }).slice(0, 7);
  }

  headerUserSearch.addEventListener('input', () => {
    const hasVal = headerUserSearch.value.trim().length > 0;
    if (headerSearchClearBtn) headerSearchClearBtn.classList.toggle('hidden', !hasVal);
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(renderHeaderDropdown, 140);
  });

  headerUserSearch.addEventListener('focus', renderHeaderDropdown);

  headerUserSearch.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(searchDebounceTimer);
      headerSearchDropdown.classList.add('hidden');
      const raw = headerUserSearch.value.trim();
      if (!raw) {
        if (state.activeTitleQuery) applyTitleFilter('');
        return;
      }
      if (/^u\//i.test(raw)) {
        const cleanU = raw.replace(/^u\//i, '').toLowerCase();
        const matches = getMatchingUsersForOmnibox(cleanU);
        if (matches.length > 0) {
          saveRecentSearch('user', matches[0].usuario);
          headerSearchDropdown.classList.add('hidden');
          headerUserSearch.value = '';
          if (headerSearchClearBtn) headerSearchClearBtn.classList.add('hidden');
          fn.navigateToUserProfile(matches[0].usuario);
          return;
        }
      }
      applyTitleFilter(raw);
    } else if (e.key === 'Escape') {
      clearTimeout(searchDebounceTimer);
      headerSearchDropdown.classList.add('hidden');
    }
  });

  if (headerSearchClearBtn) {
    headerSearchClearBtn.addEventListener('click', () => {
      clearTimeout(searchDebounceTimer);
      if (headerUserSearch) headerUserSearch.value = '';
      headerSearchClearBtn.classList.add('hidden');
      headerSearchDropdown.classList.add('hidden');
      if (state.activeTitleQuery) {
        applyTitleFilter('');
      }
      if (headerUserSearch) headerUserSearch.focus();
    });
  }

  if (feedActiveSearchClearBtn) {
    feedActiveSearchClearBtn.addEventListener('click', () => {
      applyTitleFilter('');
    });
  }

  document.addEventListener('click', e => {
    if (!e.target.closest('.header-search')) {
      headerSearchDropdown.classList.add('hidden');
    }
  });

  function renderHeaderDropdown() {
    const raw = headerUserSearch.value.trim();
    headerSearchDropdown.innerHTML = '';

    if (state.allProfiles.length === 0 && postById.size === 0) {
      headerSearchDropdown.classList.add('hidden');
      return;
    }

    // Estado vacío: mostrar historial de últimos 5 buscados recientemente + botón Borrar historial
    if (!raw) {
      const recents = loadRecentSearches();
      if (recents.length === 0) {
        headerSearchDropdown.classList.add('hidden');
        return;
      }

      const headerRow = document.createElement('div');
      headerRow.className = 'dropdown-section-header';
      headerRow.innerHTML = `
        <span class="dropdown-section-label">🕒 Buscados recientemente</span>
        <button type="button" id="omniboxClearHistoryBtn" class="dropdown-clear-history-btn">Borrar historial</button>
      `;
      const clearBtn = headerRow.querySelector('#omniboxClearHistoryBtn');
      if (clearBtn) {
        clearBtn.addEventListener('click', e => {
          e.stopPropagation();
          clearRecentSearches();
          headerSearchDropdown.classList.add('hidden');
        });
      }
      headerSearchDropdown.appendChild(headerRow);

      recents.forEach(entry => {
        const row = document.createElement('div');
        row.className = 'dropdown-item dropdown-recent-item';
        row.tabIndex = 0;
        row.setAttribute('role', 'option');
        if (entry.type === 'user') {
          row.innerHTML = `
            <div class="dropdown-avatar">${(entry.value[0] || 'U').toUpperCase()}</div>
            <div class="dropdown-info">
              <span class="dropdown-username">u/${escapeHtml(entry.value)}</span>
              <span class="dropdown-meta">Perfil de usuario</span>
            </div>
            <span class="dropdown-recent-tag">Usuario</span>
          `;
        } else {
          row.innerHTML = `
            <div class="dropdown-recent-icon" aria-hidden="true">📝</div>
            <div class="dropdown-info">
              <span class="dropdown-username">"${escapeHtml(entry.value)}"</span>
              <span class="dropdown-meta">Búsqueda por título en Feed</span>
            </div>
            <span class="dropdown-recent-tag">Título</span>
          `;
        }
        const runRecent = () => {
          headerSearchDropdown.classList.add('hidden');
          if (entry.type === 'user') {
            saveRecentSearch('user', entry.value);
            headerUserSearch.value = state.activeTitleQuery || '';
            if (headerSearchClearBtn) headerSearchClearBtn.classList.toggle('hidden', !state.activeTitleQuery);
            fn.navigateToUserProfile(entry.value);
          } else {
            applyTitleFilter(entry.value);
          }
        };
        row.addEventListener('click', runRecent);
        row.addEventListener('keydown', e => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); runRecent(); }
        });
        headerSearchDropdown.appendChild(row);
      });

      headerSearchDropdown.classList.remove('hidden');
      return;
    }

    const isUserOnly = /^u\//i.test(raw);
    const userQuery = (isUserOnly ? raw.replace(/^u\//i, '') : raw).toLowerCase();

    // 1. Acción principal: Filtrar Feed por título (si no empezó con u/)
    if (!isUserOnly && postById.size > 0) {
      const actionRow = document.createElement('div');
      actionRow.className = 'dropdown-action-item';
      actionRow.tabIndex = 0;
      actionRow.setAttribute('role', 'option');
      actionRow.innerHTML = `
        <span class="dropdown-action-text">
          <span>📝</span>
          <span>Filtrar Feed por título: <strong>"${escapeHtml(raw)}"</strong></span>
        </span>
        <kbd class="dropdown-kbd">Enter</kbd>
      `;
      const runTitleSearch = () => applyTitleFilter(raw);
      actionRow.addEventListener('click', runTitleSearch);
      actionRow.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); runTitleSearch(); }
      });
      headerSearchDropdown.appendChild(actionRow);
    }

    // 2. Usuarios coincidentes en el Feed activo
    const matches = getMatchingUsersForOmnibox(userQuery);
    const filterByActiveFeed = state.activeFeedSubs.size > 0 && state.activeFeedSubs.size < state.availableSubreddits.size;

    const secLabel = document.createElement('div');
    secLabel.className = 'dropdown-section-label';
    secLabel.textContent = matches.length > 0
      ? `👤 Usuarios (${matches.length}${matches.length === 7 ? '+' : ''})`
      : '👤 Usuarios';
    headerSearchDropdown.appendChild(secLabel);

    if (matches.length === 0) {
      const subNote = filterByActiveFeed ? ' en las comunidades del feed activo' : '';
      const emptyDiv = document.createElement('div');
      emptyDiv.className = 'dropdown-no-results';
      emptyDiv.innerHTML = `Sin usuarios para "<strong>${escapeHtml(userQuery || raw)}</strong>"${subNote}`;
      headerSearchDropdown.appendChild(emptyDiv);
      headerSearchDropdown.classList.remove('hidden');
      return;
    }

    matches.forEach(p => {
      const m = p.metricas || {};
      const item = document.createElement('div');
      item.className = 'dropdown-item';
      item.tabIndex = 0;
      item.setAttribute('role', 'option');
      item.innerHTML = `
        <div class="dropdown-avatar">${(p.usuario[0] || 'U').toUpperCase()}</div>
        <div class="dropdown-info">
          <span class="dropdown-username">u/${escapeHtml(p.usuario)}</span>
          <span class="dropdown-meta">▲ ${(m.score_total || 0).toLocaleString()} · ${(m.total_interacciones || 0).toLocaleString()} acts</span>
        </div>
      `;
      const go = () => {
        saveRecentSearch('user', p.usuario);
        headerSearchDropdown.classList.add('hidden');
        headerUserSearch.value = state.activeTitleQuery || '';
        if (headerSearchClearBtn) headerSearchClearBtn.classList.toggle('hidden', !state.activeTitleQuery);
        fn.navigateToUserProfile(p.usuario);
      };
      item.addEventListener('click', go);
      item.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
      headerSearchDropdown.appendChild(item);
    });

    headerSearchDropdown.classList.remove('hidden');
  }


  Object.assign(fn, {
    loadRecentSearches,
    clearRecentSearches,
    updateActiveSearchChipUI,
    applyTitleFilter,
    renderHeaderDropdown
  });
})();
