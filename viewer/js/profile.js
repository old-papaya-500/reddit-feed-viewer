/**
 * Reddit Feed Viewer - Módulo Perfil de Usuario (Ficha, Filtro por Subreddit y Línea de Tiempo)
 */
(function () {
  'use strict';

  const App = window.__RedditFeedViewerApp;
  const { state, fn, escapeHtml } = App;
  const { userName, userAvatar, userDates, redditProfileLink, metricScore, metricTotal, metricPosts, metricComments, metricAvg, userSubreddits, userFlairs, profileFilterNotice, profileSubMultiWrap, profileSubMultiBtn, profileSubMultiLabel, profileSubMultiPanel, profileSubsAllBtn, profileSubsNoneBtn, profileSubCheckboxes, timelineSortChips, timelineChips, timelineCount, timelineFeed } = App.dom;

  // =========================================================================
  // Vista de Perfil de Usuario Seleccionado (Multiple-Choice por Subreddit)
  // =========================================================================
  let allCurrentProfileSubs = [];
  let selectedProfileSubs = new Set();

  if (profileSubMultiBtn && profileSubMultiPanel) {
    profileSubMultiBtn.addEventListener('click', e => {
      e.stopPropagation();
      const willOpen = profileSubMultiPanel.classList.contains('hidden');
      profileSubMultiPanel.classList.toggle('hidden', !willOpen);
      profileSubMultiBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    });

    document.addEventListener('click', e => {
      if (profileSubMultiWrap && !profileSubMultiWrap.contains(e.target)) {
        profileSubMultiPanel.classList.add('hidden');
        profileSubMultiBtn.setAttribute('aria-expanded', 'false');
      }
    });
  }

  if (profileSubsAllBtn) {
    profileSubsAllBtn.addEventListener('click', () => {
      selectedProfileSubs = new Set(allCurrentProfileSubs);
      syncProfileCheckboxesDOM();
      applyProfileSubFilters();
    });
  }

  if (profileSubsNoneBtn) {
    profileSubsNoneBtn.addEventListener('click', () => {
      selectedProfileSubs.clear();
      syncProfileCheckboxesDOM();
      applyProfileSubFilters();
    });
  }

  function syncProfileCheckboxesDOM() {
    if (!profileSubCheckboxes) return;
    profileSubCheckboxes.querySelectorAll('input[type="checkbox"]').forEach(chk => {
      chk.checked = selectedProfileSubs.has(chk.value);
    });
  }

  function applyProfileSubFilters() {
    if (!state.selectedProfile) return;
    const m = state.selectedProfile.metricas || {};
    const totalSubsCount = allCurrentProfileSubs.length;
    const selectedCount = selectedProfileSubs.size;
    const isAllSelected = totalSubsCount > 0 && selectedCount === totalSubsCount;
    const hasFilterActive = totalSubsCount > 0 && !isAllSelected;

    // 1. Actualizar etiqueta del botón multiple-choice
    if (profileSubMultiLabel) {
      if (totalSubsCount === 0) {
        profileSubMultiLabel.textContent = 'Sin subreddits';
      } else if (isAllSelected) {
        profileSubMultiLabel.textContent = `Todos (${totalSubsCount})`;
      } else if (selectedCount === 0) {
        profileSubMultiLabel.textContent = 'Ninguno seleccionado';
      } else {
        profileSubMultiLabel.textContent = `${selectedCount} de ${totalSubsCount} seleccionados`;
      }
    }

    // 2. Barra de "Subreddits activos" (NO clickeables, solo los seleccionados + aviso de filtro)
    userSubreddits.innerHTML = '';
    const selectedList = allCurrentProfileSubs.filter(s => selectedProfileSubs.has(s));
    if (selectedList.length > 0) {
      selectedList.forEach(s => {
        const badge = document.createElement('span');
        badge.className = 'badge badge-sub';
        badge.textContent = `r/${s}`;
        userSubreddits.appendChild(badge);
      });
    } else {
      userSubreddits.innerHTML = '<span class="status-meta">Ningún subreddit seleccionado</span>';
    }

    if (profileFilterNotice) {
      if (hasFilterActive) {
        profileFilterNotice.textContent = `🔎 Filtro activo (${selectedCount}/${totalSubsCount})`;
        profileFilterNotice.classList.remove('hidden');
      } else {
        profileFilterNotice.classList.add('hidden');
      }
    }

    // 3. Recalcular métricas y fechas según subreddits seleccionados
    if (isAllSelected || totalSubsCount === 0) {
      userDates.textContent = `Actividad registrada: ${m.primera_actividad_art || '?'} ➜ ${m.ultima_actividad_art || '?'}`;
      metricScore.textContent    = (m.score_total || 0).toLocaleString();
      metricTotal.textContent    = (m.total_interacciones || 0).toLocaleString();
      metricPosts.textContent    = (m.total_posts || 0).toLocaleString();
      metricComments.textContent = (m.total_comentarios || 0).toLocaleString();
      metricAvg.textContent      = m.score_promedio !== undefined ? `${m.score_promedio} pts` : '0 pts';
    } else {
      const selectedLower = new Set(Array.from(selectedProfileSubs).map(s => s.toLowerCase()));
      const filtered = (state.selectedProfile.timeline || []).filter(
        it => selectedLower.has((it.subreddit || 'otros').toLowerCase())
      );

      let scoreSum = 0;
      let postsCnt = 0;
      let commsCnt = 0;
      filtered.forEach(it => {
        scoreSum += (it.score || 0);
        if (it.tipo === 'post') postsCnt++;
        else commsCnt++;
      });

      const sortedByDate = filtered.slice().sort((a, b) => (a.created_utc || 0) - (b.created_utc || 0));
      const firstDate = sortedByDate[0] ? sortedByDate[0].date_art : '-';
      const lastDate  = sortedByDate[sortedByDate.length - 1] ? sortedByDate[sortedByDate.length - 1].date_art : '-';
      const avg = filtered.length > 0 ? (scoreSum / filtered.length).toFixed(2) : '0';

      userDates.textContent      = `Filtrado (${selectedCount} de ${totalSubsCount} subs): ${firstDate} ➜ ${lastDate}`;
      metricScore.textContent    = scoreSum.toLocaleString();
      metricTotal.textContent    = filtered.length.toLocaleString();
      metricPosts.textContent    = postsCnt.toLocaleString();
      metricComments.textContent = commsCnt.toLocaleString();
      metricAvg.textContent      = `${avg} pts`;
    }

    // 4. Actualizar línea de tiempo
    renderUserTimeline();
  }

  function selectUser(profile) {
    state.selectedProfile = profile;
    const m = profile.metricas || {};
    fn.showView('profile');

    if (profileSubMultiPanel) profileSubMultiPanel.classList.add('hidden');
    if (profileSubMultiBtn) profileSubMultiBtn.setAttribute('aria-expanded', 'false');

    userName.textContent = `u/${profile.usuario}`;
    userAvatar.textContent = (profile.usuario[0] || 'U').toUpperCase();
    redditProfileLink.href = `https://www.reddit.com/user/${encodeURIComponent(profile.usuario)}/`;

    // Flairs
    userFlairs.innerHTML = '';
    (m.flairs_utilizados || []).filter(Boolean).forEach(f => {
      const badge = document.createElement('span');
      badge.className = 'badge badge-flair';
      badge.textContent = f;
      userFlairs.appendChild(badge);
    });
    if (!m.flairs_utilizados || m.flairs_utilizados.length === 0) {
      userFlairs.innerHTML = '<span class="status-meta">Sin flairs</span>';
    }

    // Recolectar subreddits del usuario y conteos
    const subCounts = new Map();
    (profile.timeline || []).forEach(it => {
      const sub = it.subreddit || 'otros';
      subCounts.set(sub, (subCounts.get(sub) || 0) + 1);
    });
    allCurrentProfileSubs = Array.from(subCounts.keys()).sort();

    // Selección inicial: si el Feed activo filtra un subconjunto de comunidades donde el usuario participó, preseleccionar esas; sino todas
    const filterByActiveFeed = state.activeFeedSubs.size > 0 && state.activeFeedSubs.size < state.availableSubreddits.size;
    if (filterByActiveFeed) {
      const matchingSubs = allCurrentProfileSubs.filter(s => state.activeFeedSubs.has(s));
      selectedProfileSubs = new Set(matchingSubs.length > 0 ? matchingSubs : allCurrentProfileSubs);
    } else {
      selectedProfileSubs = new Set(allCurrentProfileSubs);
    }

    // Poblar checkboxes del multiple-choice
    if (profileSubCheckboxes) {
      profileSubCheckboxes.innerHTML = '';
      allCurrentProfileSubs.forEach(sub => {
        const id = `prof-sub-chk-${sub}`;
        const row = document.createElement('div');
        row.className = 'sub-checkbox-item';

        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.id = id;
        chk.value = sub;
        chk.checked = selectedProfileSubs.has(sub);
        chk.addEventListener('change', () => {
          if (chk.checked) selectedProfileSubs.add(sub);
          else selectedProfileSubs.delete(sub);
          applyProfileSubFilters();
        });

        const lbl = document.createElement('label');
        lbl.htmlFor = id;
        lbl.textContent = `r/${sub}`;

        const cnt = document.createElement('span');
        cnt.className = 'sub-checkbox-count';
        cnt.textContent = (subCounts.get(sub) || 0).toLocaleString();

        row.appendChild(chk);
        row.appendChild(lbl);
        row.appendChild(cnt);
        profileSubCheckboxes.appendChild(row);
      });
    }

    applyProfileSubFilters();
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function renderUserTimeline() {
    if (!state.selectedProfile || !Array.isArray(state.selectedProfile.timeline)) {
      timelineFeed.innerHTML = '<div class="empty-state">Sin actividades registradas.</div>';
      timelineCount.textContent = '0 ítems';
      return;
    }

    let items = state.selectedProfile.timeline.slice();

    if (state.activeTimelineFilter !== 'all') {
      items = items.filter(it => it.tipo === state.activeTimelineFilter);
    }
    if (allCurrentProfileSubs.length > 0 && selectedProfileSubs.size < allCurrentProfileSubs.length) {
      const selectedLower = new Set(Array.from(selectedProfileSubs).map(s => s.toLowerCase()));
      items = items.filter(it => selectedLower.has((it.subreddit || 'otros').toLowerCase()));
    }

    items.sort((a, b) => {
      if (state.currentSortOrder === 'asc')   return (a.created_utc || 0) - (b.created_utc || 0);
      if (state.currentSortOrder === 'score') return (b.score || 0)       - (a.score || 0);
      return (b.created_utc || 0) - (a.created_utc || 0);
    });

    timelineCount.textContent = `${items.length.toLocaleString()} ítems`;
    timelineFeed.innerHTML = '';

    if (items.length === 0) {
      timelineFeed.innerHTML = '<div class="empty-state">No hay actividades para este filtro.</div>';
      return;
    }

    items.forEach(it => {
      const isPost = it.tipo === 'post';
      const card = document.createElement('article');
      card.className = `timeline-item ${isPost ? 'timeline-item-post' : 'timeline-item-comment'}`;

      const badgeClass = isPost ? 'badge-post' : 'badge-comment';
      const badgeIcon  = isPost ? '📝 PUBLICACIÓN' : '💬 COMENTARIO';
      const subLabel   = it.subreddit ? `r/${it.subreddit}` : '';

      let bodyHtml = '';
      if (isPost) {
        bodyHtml = `
          <h4 class="timeline-post-title post-clickable-title" style="cursor: pointer;">${escapeHtml(it.titulo || '(Sin título)')}</h4>
          ${it.cuerpo ? `<div class="timeline-post-selftext-preview">${escapeHtml(it.cuerpo)}</div>` : ''}
        `;
      } else {
        const replyInfo = fn.resolveReplyTarget(it);
        let replyTargetHtml = '';
        if (replyInfo && replyInfo.targetAuthor && replyInfo.targetAuthor !== '[deleted]') {
          replyTargetHtml = `<span>↳ 💬 En respuesta a <a href="#" class="author-user-link timeline-reply-link" data-user="${escapeHtml(replyInfo.targetAuthor)}">u/${escapeHtml(replyInfo.targetAuthor)}</a></span>`;
          if (it.post_titulo) {
            replyTargetHtml += `<span>· Post: <strong>${escapeHtml(it.post_titulo)}</strong></span>`;
          }
        } else if (it.post_titulo) {
          replyTargetHtml = `<span>↳ 💬 En respuesta al post:</span> <strong>${escapeHtml(it.post_titulo)}</strong>`;
        }

        const contextHtml = replyTargetHtml
          ? `<div class="timeline-context-quote" style="flex-wrap:wrap;">${replyTargetHtml}</div>`
          : '';
        bodyHtml = `
          ${contextHtml}
          <div class="timeline-comment-bubble">${fn.renderCommentBodyHtml(it.cuerpo, { emptyFallback: '(Comentario sin texto)', mediaUrls: it.media_urls, mediaMap: it._mediaMap })}</div>
        `;
      }

      card.innerHTML = `
        <div class="timeline-item-header">
          <div class="timeline-item-meta">
            <span class="badge ${badgeClass}">${badgeIcon}</span>
            ${subLabel ? `<span class="badge badge-sub">${escapeHtml(subLabel)}</span>` : ''}
            ${it.flair ? `<span class="badge badge-flair">${escapeHtml(it.flair)}</span>` : ''}
            <span>${escapeHtml(it.date_art || '')}</span>
          </div>
          <span class="timeline-score">▲ ${it.score || 0}</span>
        </div>

        <div class="timeline-item-main">${bodyHtml}</div>

        <div class="timeline-item-footer">
          <span class="action-link view-dialog-btn">Ver en detalle y discusión ↗</span>
          ${it.permalink ? `<a href="${it.permalink}" target="_blank" rel="noopener noreferrer" class="external-link">Abrir en Reddit ↗</a>` : ''}
        </div>
      `;

      const openItem = () => fn.openPostDetail({ ...it, _author: state.selectedProfile.usuario });
      card.querySelector('.view-dialog-btn').addEventListener('click', openItem);
      const titleLink = card.querySelector('.post-clickable-title');
      if (titleLink) titleLink.addEventListener('click', openItem);

      const replyLink = card.querySelector('.timeline-reply-link');
      if (replyLink) {
        replyLink.addEventListener('click', e => {
          e.preventDefault();
          fn.navigateToUserProfile(replyLink.dataset.user);
        });
      }

      timelineFeed.appendChild(card);
    });
  }

  timelineSortChips.forEach(btn => {
    btn.addEventListener('click', () => {
      timelineSortChips.forEach(c => c.classList.remove('active'));
      btn.classList.add('active');
      state.currentSortOrder = btn.dataset.timelineSort;
      renderUserTimeline();
    });
  });
  timelineChips.forEach(chip => {
    chip.addEventListener('click', () => {
      timelineChips.forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      state.activeTimelineFilter = chip.dataset.type;
      renderUserTimeline();
    });
  });


  Object.assign(fn, {
    selectUser,
    renderUserTimeline
  });
})();
