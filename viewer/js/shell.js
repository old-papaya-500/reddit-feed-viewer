/**
 * Reddit Feed Viewer - Módulo Shell (Temas, Offline, Navegación y Ayuda)
 */
(function () {
  'use strict';

  const App = window.__RedditFeedViewerApp;
  const { state, fn, savedScrollByView, userProfileMap } = App;
  const {
    tabFeed,
    activityMenuWrap,
    tabActivity,
    activityMenuDropdown,
    activityMenuDailyBtn,
    activityMenuCalendarBtn,
    sectionFeed,
    sectionActivity,
    sectionProfile,
    offlineToggle,
    offlineIcon,
    offlineLabel,
    visualMenuWrap,
    visualMenuBtn,
    visualMenuDropdown,
    stylePresetItems,
    headerHelpBtn,
    themeToggle,
    themeIcon,
    themeToggleLabel,
    backBtn,
    backBtnText,
    itemDialog
  } = App.dom;

  // =========================================================================
  // 1. Temas Claro / Oscuro y Estilos Visuales (Menú unificado "Apariencia")
  // =========================================================================
  function fitHeaderDropdownInViewport(dropdownEl) {
    if (!dropdownEl || typeof dropdownEl.getBoundingClientRect !== 'function') return;
    dropdownEl.style.left = '';
    dropdownEl.style.right = '';
    const rect = dropdownEl.getBoundingClientRect();
    const vw = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 1280;
    if (rect.left < 8) {
      dropdownEl.style.left = '0';
      dropdownEl.style.right = 'auto';
    } else if (rect.right > vw - 8) {
      dropdownEl.style.left = 'auto';
      dropdownEl.style.right = '0';
    }
  }

  function closeVisualMenu() {
    if (visualMenuDropdown) visualMenuDropdown.classList.add('hidden');
    if (visualMenuBtn) visualMenuBtn.setAttribute('aria-expanded', 'false');
  }

  function closeActivityMenu() {
    if (activityMenuDropdown) activityMenuDropdown.classList.add('hidden');
    if (tabActivity) tabActivity.setAttribute('aria-expanded', 'false');
  }

  function updateThemeToggleUI(isDark) {
    if (themeIcon) themeIcon.textContent = isDark ? '☀️' : '🌙';
    if (themeToggleLabel) themeToggleLabel.textContent = isDark ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro';
  }

  function applyStylePreset(val) {
    if (!val || val === 'default') {
      document.documentElement.removeAttribute('data-style');
      val = 'default';
    } else {
      document.documentElement.setAttribute('data-style', val);
    }
    localStorage.setItem('reddit_feed_viewer_style_preset', val);
    stylePresetItems.forEach(item => {
      const active = item.dataset.stylePreset === val;
      item.classList.toggle('is-active', active);
      item.setAttribute('aria-checked', active ? 'true' : 'false');
    });
  }

  function initTheme() {
    const saved = localStorage.getItem('reddit_feed_viewer_theme');
    let isDarkNow;
    if (saved) {
      document.documentElement.setAttribute('data-theme', saved);
      isDarkNow = saved === 'dark';
    } else {
      isDarkNow = window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    updateThemeToggleUI(isDarkNow);

    if (themeToggle) {
      themeToggle.addEventListener('click', () => {
        const cur = document.documentElement.getAttribute('data-theme');
        const next = (cur === 'dark') ? 'light' : (cur === 'light') ? 'dark'
          : (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'light' : 'dark');
        document.documentElement.setAttribute('data-theme', next);
        localStorage.setItem('reddit_feed_viewer_theme', next);
        updateThemeToggleUI(next === 'dark');
        closeVisualMenu();
      });
    }

    const savedStyle = localStorage.getItem('reddit_feed_viewer_style_preset') || 'default';
    applyStylePreset(savedStyle);

    stylePresetItems.forEach(item => {
      item.addEventListener('click', () => {
        applyStylePreset(item.dataset.stylePreset);
        closeVisualMenu();
      });
    });

    if (visualMenuBtn && visualMenuDropdown) {
      visualMenuBtn.addEventListener('click', e => {
        e.stopPropagation();
        fn.closeFilesMenu();
        closeActivityMenu();
        const willOpen = visualMenuDropdown.classList.contains('hidden');
        visualMenuDropdown.classList.toggle('hidden', !willOpen);
        visualMenuBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        if (willOpen) fitHeaderDropdownInViewport(visualMenuDropdown);
      });

      document.addEventListener('click', e => {
        if (visualMenuWrap && !visualMenuWrap.contains(e.target)) {
          closeVisualMenu();
        }
      });
    }
  }

  // =========================================================================
  // 2. Modo Offline Estricto (bloquea cualquier tráfico hacia servidores externos)
  // =========================================================================
  function updateOfflineButtonUI() {
    if (!offlineToggle) return;
    offlineToggle.setAttribute('aria-pressed', state.strictOfflineMode ? 'true' : 'false');
    if (state.strictOfflineMode) {
      offlineToggle.classList.add('is-offline');
      offlineIcon.textContent = '📴';
      offlineLabel.textContent = 'Offline: ON';
    } else {
      offlineToggle.classList.remove('is-offline');
      offlineIcon.textContent = '🌐';
      offlineLabel.textContent = 'Offline: OFF';
    }
  }

  function initOfflineMode() {
    const saved = localStorage.getItem('reddit_feed_viewer_strict_offline');
    state.strictOfflineMode = saved === 'true';
    updateOfflineButtonUI();

    if (offlineToggle) {
      offlineToggle.addEventListener('click', () => {
        state.strictOfflineMode = !state.strictOfflineMode;
        localStorage.setItem('reddit_feed_viewer_strict_offline', state.strictOfflineMode ? 'true' : 'false');
        updateOfflineButtonUI();

        if (itemDialog && itemDialog.open && state.currentModalPost) {
          fn.openPostDetail(state.currentModalPost);
        }
        if (state.currentView === 'profile' && state.selectedProfile) {
          fn.renderUserTimeline();
        }
      });
    }
  }

  // =========================================================================
  // 3. Navegación entre Secciones (Feed, Actividad y Perfil)
  // =========================================================================
  function showView(name, opts = {}) {
    if (state.currentView && state.currentView !== name) {
      savedScrollByView[state.currentView] = window.scrollY || window.pageYOffset || 0;
    }
    state.currentView = name;

    document.body.classList.toggle('view-feed', name === 'feed');
    if (name !== 'feed') fn.hideFeedScrollDatePill();
    sectionFeed.classList.add('hidden');
    if (sectionActivity) sectionActivity.classList.add('hidden');
    sectionProfile.classList.add('hidden');
    tabFeed.classList.remove('active');
    if (tabActivity) tabActivity.classList.remove('active');
    tabFeed.removeAttribute('aria-current');
    if (tabActivity) tabActivity.removeAttribute('aria-current');

    if (name === 'feed') {
      sectionFeed.classList.remove('hidden');
      tabFeed.classList.add('active');
      tabFeed.setAttribute('aria-current', 'page');
    } else if (name === 'activity' && sectionActivity) {
      sectionActivity.classList.remove('hidden');
      if (tabActivity) {
        tabActivity.classList.add('active');
        tabActivity.setAttribute('aria-current', 'page');
      }
      if (window.RedditActivityController && typeof window.RedditActivityController.onSectionVisible === 'function') {
        window.RedditActivityController.onSectionVisible();
      }
    } else if (name === 'profile') {
      sectionProfile.classList.remove('hidden');
      if (state.previousView === 'activity') backBtnText.textContent = 'Volver a Actividad';
      else backBtnText.textContent = 'Volver al Feed';
    }

    if (opts.restoreScroll && savedScrollByView[name] > 0) {
      const targetY = savedScrollByView[name];
      window.scrollTo({ top: targetY, behavior: 'auto' });
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => window.scrollTo({ top: targetY, behavior: 'auto' }));
      }
    } else {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }

  function syncActivityMenuUI(mode) {
    const isCal = mode === 'calendar';
    if (activityMenuDailyBtn) {
      activityMenuDailyBtn.classList.toggle('is-active', !isCal);
      activityMenuDailyBtn.setAttribute('aria-checked', !isCal ? 'true' : 'false');
    }
    if (activityMenuCalendarBtn) {
      activityMenuCalendarBtn.classList.toggle('is-active', isCal);
      activityMenuCalendarBtn.setAttribute('aria-checked', isCal ? 'true' : 'false');
    }
  }

  function openActivityMode(mode) {
    const normalized = mode === 'calendar' ? 'calendar' : 'daily';
    syncActivityMenuUI(normalized);
    closeActivityMenu();
    if (window.RedditActivityController && typeof window.RedditActivityController.setViewMode === 'function') {
      window.RedditActivityController.setViewMode(normalized);
    }
    state.previousView = 'activity';
    showView('activity');
  }

  tabFeed.addEventListener('click', () => { closeActivityMenu(); state.previousView = 'feed'; showView('feed'); });
  if (tabActivity && activityMenuDropdown) {
    tabActivity.addEventListener('click', e => {
      e.stopPropagation();
      fn.closeFilesMenu();
      closeVisualMenu();
      const willOpen = activityMenuDropdown.classList.contains('hidden');
      activityMenuDropdown.classList.toggle('hidden', !willOpen);
      tabActivity.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      if (willOpen) fitHeaderDropdownInViewport(activityMenuDropdown);
    });

    tabActivity.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        fn.closeFilesMenu();
        closeVisualMenu();
        activityMenuDropdown.classList.remove('hidden');
        tabActivity.setAttribute('aria-expanded', 'true');
        fitHeaderDropdownInViewport(activityMenuDropdown);
        if (activityMenuDailyBtn && typeof activityMenuDailyBtn.focus === 'function') {
          activityMenuDailyBtn.focus();
        }
      } else if (e.key === 'Escape' && !activityMenuDropdown.classList.contains('hidden')) {
        e.preventDefault();
        closeActivityMenu();
      }
    });

    activityMenuDropdown.addEventListener('keydown', e => {
      const items = [activityMenuDailyBtn, activityMenuCalendarBtn].filter(Boolean);
      if (items.length === 0) return;
      const idx = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const next = items[(idx + 1 + items.length) % items.length];
        if (next && typeof next.focus === 'function') next.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const prev = items[(idx - 1 + items.length) % items.length];
        if (prev && typeof prev.focus === 'function') prev.focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        if (items[0] && typeof items[0].focus === 'function') items[0].focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        const last = items[items.length - 1];
        if (last && typeof last.focus === 'function') last.focus();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeActivityMenu();
        if (typeof tabActivity.focus === 'function') tabActivity.focus();
      } else if (e.key === 'Tab') {
        closeActivityMenu();
      }
    });

    document.addEventListener('click', e => {
      if (activityMenuWrap && typeof activityMenuWrap.contains === 'function' && !activityMenuWrap.contains(e.target)) {
        closeActivityMenu();
      }
    });
  } else if (tabActivity) {
    tabActivity.addEventListener('click', () => { state.previousView = 'activity'; showView('activity'); });
  }

  if (activityMenuDailyBtn) {
    activityMenuDailyBtn.addEventListener('click', () => openActivityMode('daily'));
  }
  if (activityMenuCalendarBtn) {
    activityMenuCalendarBtn.addEventListener('click', () => openActivityMode('calendar'));
  }

  backBtn.addEventListener('click', () => showView(state.previousView, { restoreScroll: true }));

  // =========================================================================
  // 4. Navegación a Perfil de Usuario desde cualquier Enlace
  // =========================================================================
  function navigateToUserProfile(username) {
    if (!username || username === '[deleted]') return;

    const profile = userProfileMap.get(username.toLowerCase());
    if (profile) {
      if (itemDialog && typeof itemDialog.close === 'function') {
        try { itemDialog.close(); } catch (_) {}
      }
      if (sectionActivity && !sectionActivity.classList.contains('hidden')) {
        state.previousView = 'activity';
      } else if (sectionProfile && !sectionProfile.classList.contains('hidden')) {
        // Mantener el origen previo (feed / activity) al saltar entre perfiles
      } else {
        state.previousView = 'feed';
      }
      fn.selectUser(profile);
    } else {
      window.open(`https://www.reddit.com/user/${encodeURIComponent(username)}/`, '_blank', 'noopener,noreferrer');
    }
  }

  function resolveContextualFaqSection() {
    if (state.currentView === 'activity') return 'activity';
    if (state.currentView === 'profile') return 'profile';
    return 'feed';
  }

  if (headerHelpBtn) {
    headerHelpBtn.addEventListener('click', () => {
      fn.closeFilesMenu();
      closeVisualMenu();
      closeActivityMenu();
      const targetSection = resolveContextualFaqSection();
      if (window.RedditFaqController && typeof window.RedditFaqController.openFaq === 'function') {
        window.RedditFaqController.openFaq(targetSection);
      }
    });
  }

  Object.assign(fn, {
    fitHeaderDropdownInViewport,
    closeVisualMenu,
    closeActivityMenu,
    updateThemeToggleUI,
    applyStylePreset,
    initTheme,
    updateOfflineButtonUI,
    initOfflineMode,
    showView,
    syncActivityMenuUI,
    openActivityMode,
    navigateToUserProfile,
    resolveContextualFaqSection
  });
})();
