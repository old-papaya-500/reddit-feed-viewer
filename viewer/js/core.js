/**
 * Reddit Feed Viewer - Módulo Core (Estado global, refs DOM, LoadingModal y utilidades)
 */
(function () {
  'use strict';

  // =========================================================================
  // 1. Estado Global Compartido (mutable entre módulos)
  // =========================================================================
  const savedScrollByView = { feed: 0, activity: 0, profile: 0 };

  // Índices globales para búsquedas instantáneas en memoria
  const userProfileMap = new Map();     // username.toLowerCase() -> perfil
  const commentsByPostId = new Map();   // postId -> Array de comentarios
  const postById = new Map();           // postId -> objeto post
  const activityBySub = new Map();      // subreddit -> { posts: Uint32Array(168), comments: Uint32Array(168), totalPosts, totalComments }
  const dailyActivityBySub = new Map(); // subreddit -> { subreddit, dates, minDate, maxDate, activeDaysCount, totalPosts, totalComments }
  const FEED_PAGE_SIZE = 50;

  // =========================================================================
  // 2. Referencias DOM (cacheadas una sola vez al cargar)
  // =========================================================================
  const dom = {
    tabFeed: document.getElementById('tabFeed'),
    activityMenuWrap: document.getElementById('activityMenuWrap'),
    tabActivity: document.getElementById('tabActivity'),
    activityMenuDropdown: document.getElementById('activityMenuDropdown'),
    activityMenuDailyBtn: document.getElementById('activityMenuDailyBtn'),
    activityMenuCalendarBtn: document.getElementById('activityMenuCalendarBtn'),
    sectionFeed: document.getElementById('sectionFeed'),
    sectionActivity: document.getElementById('sectionActivity'),
    sectionProfile: document.getElementById('sectionProfile'),

    fileInput: document.getElementById('fileInput'),
    filesMenuWrap: document.getElementById('filesMenuWrap'),
    filesMenuBtn: document.getElementById('filesMenuBtn'),
    filesMenuDropdown: document.getElementById('filesMenuDropdown'),
    menuLoadJsonBtn: document.getElementById('menuLoadJsonBtn'),
    clearMemoryBtn: document.getElementById('clearMemoryBtn'),
    offlineToggle: document.getElementById('offlineToggle'),
    offlineIcon: document.getElementById('offlineIcon'),
    offlineLabel: document.getElementById('offlineLabel'),
    visualMenuWrap: document.getElementById('visualMenuWrap'),
    visualMenuBtn: document.getElementById('visualMenuBtn'),
    visualMenuDropdown: document.getElementById('visualMenuDropdown'),
    stylePresetItems: document.querySelectorAll('[data-style-preset]'),
    headerHelpBtn: document.getElementById('headerHelpBtn'),
    themeToggle: document.getElementById('themeToggle'),
    themeIcon: document.getElementById('themeIcon'),
    themeToggleLabel: document.getElementById('themeToggleLabel'),
    statusText: document.getElementById('statusText'),
    statusMeta: document.getElementById('statusMeta'),

    // Header Search (Omnibox: Posts + Usuarios)
    headerUserSearch: document.getElementById('headerUserSearch'),
    headerSearchClearBtn: document.getElementById('headerSearchClearBtn'),
    headerSearchDropdown: document.getElementById('headerSearchDropdown'),
    feedActiveSearchChip: document.getElementById('feedActiveSearchChip'),
    feedActiveSearchLabel: document.getElementById('feedActiveSearchLabel'),
    feedActiveSearchClearBtn: document.getElementById('feedActiveSearchClearBtn'),

    // Feed Builder
    feedTitleSearch: document.getElementById('feedTitleSearch'),
    clearTitleSearchBtn: document.getElementById('clearTitleSearchBtn'),
    subCheckboxList: document.getElementById('subCheckboxList'),
    subsSelectAll: document.getElementById('subsSelectAll'),
    subsSelectNone: document.getElementById('subsSelectNone'),
    feedDateRangeAvailable: document.getElementById('feedDateRangeAvailable'),
    feedDateFrom: document.getElementById('feedDateFrom'),
    feedDateTo: document.getElementById('feedDateTo'),
    clearDatesBtn: document.getElementById('clearDatesBtn'),
    feedSortSelect: document.getElementById('feedSortSelect'),
    applyFeedBtn: document.getElementById('applyFeedBtn'),
    feedCounterBadge: document.getElementById('feedCounterBadge'),
    feedItemCount: document.getElementById('feedItemCount'),
    feedEmptyState: document.getElementById('feedEmptyState'),
    feedItemsList: document.getElementById('feedItemsList'),
    feedPagination: document.getElementById('feedPagination'),
    feedLoadMore: document.getElementById('feedLoadMore'),
    feedPaginationInfo: document.getElementById('feedPaginationInfo'),
    feedScrollDatePill: document.getElementById('feedScrollDatePill'),
    feedToolbar: document.getElementById('feedToolbar'),
    feedToolbarCount: document.getElementById('feedToolbarCount'),
    feedSortChips: document.querySelectorAll('[data-feed-sort]'),

    // Modal Amplio de Armar Feed
    openFeedBuilderBtn: document.getElementById('openFeedBuilderBtn'),
    emptyOpenBuilderBtn: document.getElementById('emptyOpenBuilderBtn'),
    feedBuilderDialog: document.getElementById('feedBuilderDialog'),
    feedBuilderCloseBtn: document.getElementById('feedBuilderCloseBtn'),
    feedBuilderFileBar: document.getElementById('feedBuilderFileBar'),
    feedBuilderFileStatus: document.getElementById('feedBuilderFileStatus'),
    feedBuilderFileHint: document.getElementById('feedBuilderFileHint'),
    feedBuilderUploadBtn: document.getElementById('feedBuilderUploadBtn'),
    feedBuilderFieldset: document.getElementById('feedBuilderFieldset'),

    // Perfil de Usuario
    backBtn: document.getElementById('backBtn'),
    backBtnText: document.getElementById('backBtnText'),
    userName: document.getElementById('userName'),
    userAvatar: document.getElementById('userAvatar'),
    userDates: document.getElementById('userDates'),
    redditProfileLink: document.getElementById('redditProfileLink'),
    metricScore: document.getElementById('metricScore'),
    metricTotal: document.getElementById('metricTotal'),
    metricPosts: document.getElementById('metricPosts'),
    metricComments: document.getElementById('metricComments'),
    metricAvg: document.getElementById('metricAvg'),
    userSubreddits: document.getElementById('userSubreddits'),
    userFlairs: document.getElementById('userFlairs'),
    profileFilterNotice: document.getElementById('profileFilterNotice'),
    profileSubMultiWrap: document.getElementById('profileSubMultiWrap'),
    profileSubMultiBtn: document.getElementById('profileSubMultiBtn'),
    profileSubMultiLabel: document.getElementById('profileSubMultiLabel'),
    profileSubMultiPanel: document.getElementById('profileSubMultiPanel'),
    profileSubsAllBtn: document.getElementById('profileSubsAllBtn'),
    profileSubsNoneBtn: document.getElementById('profileSubsNoneBtn'),
    profileSubCheckboxes: document.getElementById('profileSubCheckboxes'),
    timelineSortChips: document.querySelectorAll('[data-timeline-sort]'),
    timelineChips: document.querySelectorAll('.timeline-filters .chip'),
    timelineCount: document.getElementById('timelineCount'),
    timelineFeed: document.getElementById('timelineFeed'),

    // Modal Dialog Nativo
    itemDialog: document.getElementById('itemDialog'),
    dialogTypeBadge: document.getElementById('dialogTypeBadge'),
    dialogSubBadge: document.getElementById('dialogSubBadge'),
    dialogDate: document.getElementById('dialogDate'),
    dialogAuthorWrap: document.getElementById('dialogAuthorWrap'),
    dialogAuthorLink: document.getElementById('dialogAuthorLink'),
    dialogTitle: document.getElementById('dialogTitle'),
    dialogContext: document.getElementById('dialogContext'),
    dialogContent: document.getElementById('dialogContent'),
    dialogMedia: document.getElementById('dialogMedia'),
    dialogCommentsSection: document.getElementById('dialogCommentsSection'),
    dialogCommentsTitle: document.getElementById('dialogCommentsTitle'),
    dialogCommentsCountBadge: document.getElementById('dialogCommentsCountBadge'),
    dialogCommentTree: document.getElementById('dialogCommentTree'),
    dialogScore: document.getElementById('dialogScore'),
    dialogRedditLink: document.getElementById('dialogRedditLink'),
    dialogCloseBtn: document.getElementById('dialogCloseBtn'),

    // Modal de Loading Global
    loadingDialog: document.getElementById('loadingDialog'),
    loadingTitle: document.getElementById('loadingTitle'),
    loadingDetail: document.getElementById('loadingDetail'),
    loadingProgressBar: document.getElementById('loadingProgressBar'),
    loadingPercent: document.getElementById('loadingPercent'),
    loadingActions: document.getElementById('loadingActions'),
    loadingCancelBtn: document.getElementById('loadingCancelBtn'),
  };

  // =========================================================================
  // 3. Helpers base, Cancelación y LoadingModal
  // =========================================================================
  const fn = {};
  const state = {
    allProfiles: [],
    availableSubreddits: new Set(),
    selectedProfile: null,
    previousView: 'feed',
    currentView: 'feed',
    dailyActivityTotals: null,
    datasetDateRange: null,
    feedItems: [],
    feedPage: 0,
    activeFeedSubs: new Set(),
    activeTimelineFilter: 'all',
    activeTimelineSub: 'all',
    currentSortOrder: 'desc',
    strictOfflineMode: false,
    activeFileLoadController: null,
    activeTitleQuery: '',
    activeTitleTerms: [],
    hasGeneratedFeedOnce: false,
    currentModalPostId: null,
    currentModalPost: null
  };

  function createEmptyDailyActivityBucket(subreddit = 'all') {
    return {
      subreddit,
      dates: Object.create(null),
      minDate: '',
      maxDate: '',
      activeDaysCount: 0,
      totalPosts: 0,
      totalComments: 0
    };
  }

  function createEmptyDatasetDateRange() {
    return {
      minTs: null,
      maxTs: null,
      minIsoArt: '',
      maxIsoArt: '',
      minDisplayArt: '',
      maxDisplayArt: '',
      minDateTimeArt: '',
      maxDateTimeArt: ''
    };
  }

  function formatArtDateParts(utcSeconds) {
    const num = Number(utcSeconds);
    if (!Number.isFinite(num) || num <= 0) return null;
    const artMs = (Math.floor(num) - 10800) * 1000; // ART UTC-3 fijo (-3 * 3600)
    const d = new Date(artMs);
    const yyyy = String(d.getUTCFullYear());
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const min = String(d.getUTCMinutes()).padStart(2, '0');
    return {
      isoDate: `${yyyy}-${mm}-${dd}`,
      displayDate: `${dd}/${mm}/${yyyy}`,
      displayDateTime: `${dd}/${mm}/${yyyy} ${hh}:${min}`
    };
  }

  const ACTIVITY_UTILITY_BOTS = new Set([
    'automoderator',
    'robo-tina',
    'canillitabot',
    'empleadoestatalbot'
  ]);

  function nowMs() {
    return (typeof performance !== 'undefined' && typeof performance.now === 'function')
      ? performance.now()
      : Date.now();
  }

  function createCancelController() {
    if (typeof AbortController === 'function') {
      return new AbortController();
    }
    const listeners = new Set();
    const signal = {
      aborted: false,
      addEventListener(ev, cb) {
        if (ev === 'abort' && typeof cb === 'function') listeners.add(cb);
      },
      removeEventListener(ev, cb) {
        if (ev === 'abort') listeners.delete(cb);
      }
    };
    return {
      signal,
      abort() {
        if (signal.aborted) return;
        signal.aborted = true;
        Array.from(listeners).forEach(cb => {
          try { cb(); } catch (_) {}
        });
        listeners.clear();
      }
    };
  }

  function createFileLoadAbortError() {
    const err = new Error('Carga de archivo cancelada por el usuario.');
    err.name = 'AbortError';
    err.isUserCancel = true;
    return err;
  }

  function isAbortError(err) {
    if (!err) return false;
    return Boolean(err.isUserCancel || err.name === 'AbortError' || err.code === 20);
  }

  function throwIfAborted(signal) {
    if (signal && signal.aborted) {
      throw createFileLoadAbortError();
    }
  }

  const {
    loadingDialog,
    loadingTitle,
    loadingDetail,
    loadingProgressBar,
    loadingPercent,
    loadingActions,
    loadingCancelBtn
  } = dom;

  const LoadingModal = {
    _onCancel: null,
    _isCancelling: false,
    async yieldToUI() {
      await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
    },
    _configureCancel(onCancel, cancelLabel) {
      if (typeof onCancel === 'function') {
        this._onCancel = onCancel;
        this._isCancelling = false;
        if (loadingActions) loadingActions.classList.remove('hidden');
        if (loadingCancelBtn) {
          loadingCancelBtn.disabled = false;
          loadingCancelBtn.textContent = cancelLabel || '✕ Cancelar carga';
        }
      } else {
        this._onCancel = null;
        this._isCancelling = false;
        if (loadingActions) loadingActions.classList.add('hidden');
        if (loadingCancelBtn) {
          loadingCancelBtn.disabled = false;
          loadingCancelBtn.textContent = '✕ Cancelar carga';
        }
      }
    },
    async show(title, detail = 'Por favor esperá un instante...', pct = null, opts = {}) {
      if (!loadingDialog) return;
      const wasOpen = Boolean(loadingDialog.open);
      if (loadingTitle) loadingTitle.textContent = title || 'Procesando...';
      if (loadingDetail) loadingDetail.textContent = detail || '';
      this._configureCancel(opts && opts.onCancel, opts && opts.cancelLabel);
      this._setProgress(pct);
      if (!wasOpen) {
        if (typeof loadingDialog.showModal === 'function') loadingDialog.showModal();
        else loadingDialog.setAttribute('open', '');
      } else if (this._onCancel && loadingCancelBtn && typeof loadingCancelBtn.focus === 'function') {
        loadingCancelBtn.focus();
      }
      await this.yieldToUI();
    },
    async update(detail, pct = null, title = null) {
      if (!loadingDialog) return;
      if (this._isCancelling) return;
      if (title && loadingTitle) loadingTitle.textContent = title;
      if (detail !== undefined && detail !== null && loadingDetail) loadingDetail.textContent = detail;
      this._setProgress(pct);
      await new Promise(r => setTimeout(r, 0));
    },
    requestCancel() {
      if (!this._onCancel || this._isCancelling) return false;
      this._isCancelling = true;
      if (loadingCancelBtn) {
        loadingCancelBtn.disabled = true;
        loadingCancelBtn.textContent = 'Cancelando carga...';
      }
      if (loadingDetail) {
        loadingDetail.textContent = 'Deteniendo lectura y liberando memoria temporal...';
      }
      const cb = this._onCancel;
      try {
        cb();
      } catch (_) {}
      return true;
    },
    isCancellable() {
      return Boolean(this._onCancel && !this._isCancelling);
    },
    _setProgress(pct) {
      if (!loadingProgressBar || !loadingPercent) return;
      if (pct === null || pct === undefined || Number.isNaN(pct)) {
        loadingProgressBar.removeAttribute('value');
        loadingPercent.textContent = '';
      } else {
        const clamped = Math.max(0, Math.min(100, Math.round(pct)));
        loadingProgressBar.setAttribute('value', String(clamped));
        loadingPercent.textContent = `${clamped}%`;
      }
    },
    hide() {
      this._configureCancel(null);
      if (!loadingDialog) return;
      try {
        if (loadingDialog.open && typeof loadingDialog.close === 'function') {
          loadingDialog.close();
        } else {
          loadingDialog.removeAttribute('open');
        }
      } catch (_) {}
    }
  };

  if (loadingCancelBtn) {
    loadingCancelBtn.addEventListener('click', () => {
      LoadingModal.requestCancel();
    });
  }

  if (loadingDialog) {
    loadingDialog.addEventListener('cancel', e => {
      e.preventDefault();
      LoadingModal.requestCancel();
    });
  }

  window.RedditLoadingModal = LoadingModal;

  // =========================================================================
  // 4. Utilidades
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

  state.dailyActivityTotals = createEmptyDailyActivityBucket('all');
  state.datasetDateRange = createEmptyDatasetDateRange();

  window.__RedditFeedViewerApp = {
    state,
    dom,
    fn,
    savedScrollByView,
    userProfileMap,
    commentsByPostId,
    postById,
    activityBySub,
    dailyActivityBySub,
    createEmptyDailyActivityBucket,
    createEmptyDatasetDateRange,
    formatArtDateParts,
    ACTIVITY_UTILITY_BOTS,
    FEED_PAGE_SIZE,
    nowMs,
    createCancelController,
    createFileLoadAbortError,
    isAbortError,
    throwIfAborted,
    LoadingModal,
    escapeHtml
  };
})();
