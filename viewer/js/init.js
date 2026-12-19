/**
 * Reddit Feed Viewer - API Pública (window.RedditFeedViewerAPI) y Bootstrap
 */
(function () {
  'use strict';

  const App = window.__RedditFeedViewerApp;
  const {
    state,
    fn,
    userProfileMap,
    postById,
    commentsByPostId,
    activityBySub,
    dailyActivityBySub,
    LoadingModal
  } = App;
  const { feedDateFrom, feedDateTo } = App.dom;

  // =========================================================================
  // API interna para módulos complementarios (activity, faq)
  // =========================================================================
  window.RedditFeedViewerAPI = {
    getData: () => ({
      allProfiles: state.allProfiles,
      availableSubreddits: state.availableSubreddits,
      userProfileMap,
      postById,
      commentsByPostId,
      activityBySub,
      dailyActivityBySub,
      dailyActivityByDate: state.dailyActivityTotals.dates,
      dailyActivityTotals: state.dailyActivityTotals,
      datasetDateRange: { ...state.datasetDateRange }
    }),
    getFeedFilterState: () => ({
      hasGeneratedFeedOnce: state.hasGeneratedFeedOnce,
      subreddits: new Set(state.activeFeedSubs),
      dateFrom: feedDateFrom ? feedDateFrom.value : '',
      dateTo: feedDateTo ? feedDateTo.value : ''
    }),
    getCurrentView: () => state.currentView,
    resolveContextualFaqSection: fn.resolveContextualFaqSection,
    navigateToUserProfile: fn.navigateToUserProfile,
    openPostDetail: fn.openPostDetail,
    hydrateLiteComments: fn.hydrateLiteComments,
    isDirectImageUrl: fn.isDirectImageUrl,
    extractCommentImages: fn.extractCommentImages,
    renderCommentBodyHtml: fn.renderCommentBodyHtml,
    isStrictOffline: () => state.strictOfflineMode,
    isFileLoading: () => Boolean(state.activeFileLoadController),
    cancelActiveFileLoad: () => LoadingModal.requestCancel(),
    openFaq: (sectionId = 'scraping') => {
      if (window.RedditFaqController && typeof window.RedditFaqController.openFaq === 'function') {
        window.RedditFaqController.openFaq(sectionId);
      }
    }
  };

  // =========================================================================
  // Secuencia de Inicialización
  // =========================================================================
  fn.initTheme();
  fn.initOfflineMode();
  fn.closeFilesMenu();
  fn.closeVisualMenu();
  fn.closeActivityMenu();
  fn.syncActivityMenuUI('daily');
  fn.showView('feed');
  fn.setFeedBuilderDataState(false);
  fn.openFeedBuilderDialog();
  fn.tryAutoLoad();
})();
