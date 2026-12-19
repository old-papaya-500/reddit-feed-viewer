/**
 * Reddit Feed Viewer - Módulo Post Modal (Detalle de Post, Multimedia, Hidratación y Árbol de Comentarios)
 */
(function () {
  'use strict';

  const App = window.__RedditFeedViewerApp;
  const { state, fn, commentsByPostId, postById, escapeHtml } = App;
  const { itemDialog, dialogTypeBadge, dialogSubBadge, dialogDate, dialogAuthorWrap, dialogTitle, dialogContext, dialogContent, dialogMedia, dialogCommentsSection, dialogCommentsTitle, dialogCommentsCountBadge, dialogCommentTree, dialogScore, dialogRedditLink, dialogCloseBtn } = App.dom;

  // =========================================================================
  // 11. Contenido del Post, Multimedia y Reconstrucción del Árbol de Comentarios
  // =========================================================================

  function renderPostBodyAndMedia(post, isFetchingRemote = false) {
    const bodyText = (post.cuerpo || post.selftext || '').trim();
    const url = post.url || post.original_url || '';
    const permalink = post.permalink || '';

    // 1. Cuerpo de texto (selftext)
    if (bodyText) {
      dialogContent.classList.remove('hidden');
      dialogContent.textContent = bodyText;
    } else if (isFetchingRemote && !state.strictOfflineMode) {
      dialogContent.classList.remove('hidden');
      dialogContent.textContent = '⏳ Recuperando contenido completo de la publicación...';
    } else {
      dialogContent.classList.add('hidden');
      dialogContent.textContent = '';
    }

    // 2. Multimedia y enlaces adjuntos (imagen, galería, video o enlace externo)
    dialogMedia.innerHTML = '';
    let hasMedia = false;

    // Si el Modo Offline Estricto está ENCENDIDO, no incrustar <img> ni <video> remotos automáticamente
    if (state.strictOfflineMode) {
      if (url && url !== permalink && !url.endsWith((post.id || '') + '/')) {
        hasMedia = true;
        const offlineCard = document.createElement('div');
        offlineCard.className = 'post-external-link-card';
        offlineCard.innerHTML = `
          <span>📴 <strong>Modo Offline Estricto:</strong> Recurso externo no descargado automáticamente (<code>${escapeHtml(url)}</code>)</span>
          <a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary" style="flex-shrink:0;">Abrir URL ↗</a>
        `;
        dialogMedia.appendChild(offlineCard);
      }
      if (hasMedia) dialogMedia.classList.remove('hidden');
      else dialogMedia.classList.add('hidden');
      return;
    }

    // A) Galería de imágenes (si se enriqueció o venía en media_files)
    if (Array.isArray(post._galleryUrls) && post._galleryUrls.length > 0) {
      hasMedia = true;
      const grid = document.createElement('div');
      grid.className = 'post-gallery-grid';
      post._galleryUrls.forEach((gUrl, idx) => {
        const item = document.createElement('div');
        item.className = 'post-gallery-item';
        item.innerHTML = `
          <a href="${escapeHtml(gUrl)}" target="_blank" rel="noopener noreferrer" title="Abrir imagen ${idx + 1} en tamaño original">
            <img src="${escapeHtml(gUrl)}" alt="Imagen ${idx + 1} de la galería" loading="lazy">
          </a>
          <span class="post-gallery-caption">Foto ${idx + 1} de ${post._galleryUrls.length}</span>
        `;
        grid.appendChild(item);
      });
      dialogMedia.appendChild(grid);
    }
    // B) Imagen directa (i.redd.it / .jpg / .png / .gif / .webp)
    else if (fn.isDirectImageUrl(url)) {
      hasMedia = true;
      const box = document.createElement('div');
      box.className = 'post-media-box';
      box.innerHTML = `
        <a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="Ver imagen en resolución completa">
          <img src="${escapeHtml(url)}" alt="${escapeHtml(post.titulo || 'Imagen del post')}" class="post-detail-image" loading="lazy">
        </a>
        <a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" class="external-link">🔍 Abrir imagen original en pestaña nueva ↗</a>
      `;
      dialogMedia.appendChild(box);
    }
    // C) Video nativo de Reddit (v.redd.it)
    else if (post._videoUrl || url.includes('v.redd.it/')) {
      hasMedia = true;
      const box = document.createElement('div');
      box.className = 'post-media-box';
      if (post._videoUrl) {
        box.innerHTML = `
          <video controls preload="metadata" class="post-detail-video" src="${escapeHtml(post._videoUrl)}"></video>
          <a href="${escapeHtml(permalink || url)}" target="_blank" rel="noopener noreferrer" class="external-link">🎬 Ver video con pista de audio en Reddit ↗</a>
        `;
      } else {
        box.innerHTML = `
          <div style="padding: 0.75rem; text-align: center;">
            <p style="margin-bottom: 0.5rem;">🎬 <strong>Video alojado en Reddit</strong></p>
            <a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary">Abrir video (${escapeHtml(url)}) ↗</a>
          </div>
        `;
      }
      dialogMedia.appendChild(box);
    }
    // D) Enlace a galería aún no desglosada o link externo (noticias, youtube, etc.)
    else if (url && url !== permalink && !url.endsWith(post.id + '/')) {
      hasMedia = true;
      const linkCard = document.createElement('div');
      linkCard.className = 'post-external-link-card';
      const isGal = url.includes('/gallery/');
      linkCard.innerHTML = `
        <span>${isGal ? '🖼️ <strong>Galería de Reddit:</strong>' : '🔗 <strong>Enlace adjunto:</strong>'} <a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a></span>
        <a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary" style="flex-shrink:0;">Abrir ↗</a>
      `;
      dialogMedia.appendChild(linkCard);
    }

    if (hasMedia) {
      dialogMedia.classList.remove('hidden');
    } else {
      dialogMedia.classList.add('hidden');
    }
  }

  async function enrichPostFromArcticShift(post, pid) {
    if (state.strictOfflineMode || !pid || post._enriched) return;
    try {
      const res = await fetch(`https://arctic-shift.photon-reddit.com/api/posts/ids?ids=${encodeURIComponent(pid)}`);
      if (!res.ok) {
        post._enriched = true;
        return;
      }
      const json = await res.json();
      const raw = json && Array.isArray(json.data) ? json.data[0] : null;
      post._enriched = true;
      if (!raw) return;

      // 1. Extraer selftext
      if (raw.selftext && typeof raw.selftext === 'string' && raw.selftext.trim()) {
        post.cuerpo = raw.selftext;
      }

      // 2. Extraer video MP4 si es v.redd.it
      const rv = (raw.media && raw.media.reddit_video) || (raw.secure_media && raw.secure_media.reddit_video);
      if (rv && rv.fallback_url) {
        post._videoUrl = rv.fallback_url;
      }

      // 3. Extraer imágenes de galería si es reddit.com/gallery/...
      if (raw.gallery_data && Array.isArray(raw.gallery_data.items) && raw.media_metadata) {
        const gUrls = [];
        raw.gallery_data.items.forEach(item => {
          const meta = raw.media_metadata[item.media_id];
          if (meta && meta.status === 'valid') {
            let ext = 'jpg';
            if (meta.m) {
              if (meta.m.includes('png')) ext = 'png';
              else if (meta.m.includes('gif')) ext = 'gif';
              else if (meta.m.includes('webp')) ext = 'webp';
            }
            gUrls.push(`https://i.redd.it/${item.media_id}.${ext}`);
          }
        });
        if (gUrls.length > 0) {
          post._galleryUrls = gUrls;
        }
      }
    } catch (_) {
      post._enriched = true;
    }
  }

  /**
   * Resuelve a qué usuario y tipo de contenido (post o comentario) responde un comentario.
   */
  function resolveReplyTarget(comment) {
    if (!comment) return null;
    const parentId = comment.parent_id || '';
    const postId = comment.post_id || (parentId.startsWith('t3_') ? parentId.slice(3) : '');

    if (parentId.startsWith('t1_')) {
      const parentCommentId = parentId.slice(3);
      const thread = postId ? commentsByPostId.get(postId) : null;
      if (thread) {
        const parentComment = thread.find(c => c.id === parentCommentId);
        if (parentComment) {
          return {
            targetType: 'comentario',
            targetAuthor: parentComment.author || '[deleted]',
            targetSnippet: (parentComment.cuerpo || '').slice(0, 220)
          };
        }
      }
      return { targetType: 'comentario', targetAuthor: '', targetSnippet: '' };
    }

    if (parentId.startsWith('t3_') || postId) {
      const parentPost = postId ? postById.get(postId) : null;
      if (parentPost) {
        return {
          targetType: 'post',
          targetAuthor: parentPost._author || parentPost.author || '',
          targetSnippet: parentPost.titulo || comment.post_titulo || ''
        };
      }
    }

    return null;
  }

  function openPostDetail(post) {
    const isPost = post.tipo === 'post' || !post.tipo;
    const author = post._author || post.author || 'usuario';
    const pid = isPost
      ? (post.id || post.post_id || '')
      : (post.post_id || (post.parent_id && post.parent_id.startsWith('t3_') ? post.parent_id.slice(3) : ''));
    state.currentModalPostId = pid;
    state.currentModalPost = post;

    dialogTypeBadge.textContent = isPost ? '📝 Publicación' : '💬 Comentario';
    dialogTypeBadge.className   = `badge ${isPost ? 'badge-post' : 'badge-comment'}`;
    dialogSubBadge.textContent  = post.subreddit ? `r/${post.subreddit}` : 'Reddit';
    dialogDate.textContent      = post.date_art || '';
    dialogScore.textContent     = (post.score || 0).toLocaleString();
    dialogRedditLink.href       = post.permalink || '#';

    // Autor con enlace a su perfil (o etiqueta neutra si es [deleted])
    const isDeletedAuthor = !author || author === '[deleted]' || author === '[removed]';
    if (isDeletedAuthor) {
      dialogAuthorWrap.innerHTML = `por <span style="color: var(--text-muted); font-style: italic;">[deleted]</span>`;
    } else {
      dialogAuthorWrap.innerHTML = `por <a href="#" class="author-user-link modal-author-link">u/${escapeHtml(author)}</a>`;
      dialogAuthorWrap.querySelector('.modal-author-link').addEventListener('click', (e) => {
        e.preventDefault();
        fn.navigateToUserProfile(author);
      });
    }

    if (isPost) {
      dialogTitle.textContent = post.titulo || 'Sin título';
      dialogContext.classList.add('hidden');

      const needsRemoteFetch = !state.strictOfflineMode && !post._enriched && pid && (!post.cuerpo || (post.url && (post.url.includes('v.redd.it/') || post.url.includes('/gallery/'))));
      renderPostBodyAndMedia(post, needsRemoteFetch);

      if (needsRemoteFetch) {
        enrichPostFromArcticShift(post, pid).then(() => {
          if (state.currentModalPostId === pid) {
            renderPostBodyAndMedia(post, false);
          }
        });
      }
    } else {
      dialogTitle.textContent = 'Comentario en debate';
      const replyInfo = resolveReplyTarget(post);
      const ctxParts = [];

      if (replyInfo && replyInfo.targetAuthor && replyInfo.targetAuthor !== '[deleted]') {
        const label = replyInfo.targetType === 'comentario'
          ? 'En respuesta al comentario de'
          : 'En respuesta a la publicación de';
        ctxParts.push(
          `<div>↳ ${label} <a href="#" class="author-user-link modal-reply-target-link" data-user="${escapeHtml(replyInfo.targetAuthor)}">u/${escapeHtml(replyInfo.targetAuthor)}</a></div>`
        );
        if (replyInfo.targetType === 'comentario' && replyInfo.targetSnippet) {
          const ellipsis = replyInfo.targetSnippet.length >= 220 ? '...' : '';
          ctxParts.push(`<div class="reply-parent-snippet">"${escapeHtml(replyInfo.targetSnippet)}${ellipsis}"</div>`);
        }
      }

      if (post.post_titulo) {
        ctxParts.push(`<div style="margin-top:0.35rem;">📌 Post: <strong>${escapeHtml(post.post_titulo)}</strong></div>`);
      }

      if (ctxParts.length > 0) {
        dialogContext.classList.remove('hidden');
        dialogContext.innerHTML = ctxParts.join('');
        const targetLink = dialogContext.querySelector('.modal-reply-target-link');
        if (targetLink) {
          targetLink.addEventListener('click', e => {
            e.preventDefault();
            fn.navigateToUserProfile(targetLink.dataset.user);
          });
        }
      } else {
        dialogContext.classList.add('hidden');
      }

      dialogMedia.classList.add('hidden');
      dialogMedia.innerHTML = '';
      dialogContent.classList.remove('hidden');
      if (post.lite && !post._hydrated) {
        if (state.strictOfflineMode) {
          dialogContent.textContent = '(Modo ligero: texto no guardado en disco. Desactivá "Offline" para consultarlo en Arctic Shift.)';
        } else {
          dialogContent.textContent = '⏳ Cargando texto del comentario desde Arctic Shift...';
          hydrateLiteComments([post]).then(() => {
            if (state.currentModalPost === post) {
              dialogContent.innerHTML = fn.renderCommentBodyHtml(post.cuerpo, {
                emptyFallback: '(Sin texto)',
                mediaUrls: post.media_urls,
                mediaMap: post._mediaMap
              });
            }
          });
        }
      } else {
        dialogContent.innerHTML = fn.renderCommentBodyHtml(post.cuerpo, {
          emptyFallback: '(Sin texto)',
          mediaUrls: post.media_urls,
          mediaMap: post._mediaMap
        });
      }
    }

    // RECONSTRUCCIÓN DEL ÁRBOL DE COMENTARIOS
    dialogCommentsSection.classList.remove('hidden');
    renderCommentTreeForPost(pid);

    if (typeof itemDialog.showModal === 'function') itemDialog.showModal();
    else itemDialog.setAttribute('open', '');
  }

  function extractHydratedCommentMedia(raw) {
    if (!raw || !raw.media_metadata || typeof raw.media_metadata !== 'object') {
      return null;
    }
    const urls = [];
    const seen = new Set();
    const map = Object.create(null);

    for (const [key, meta] of Object.entries(raw.media_metadata)) {
      if (!meta || meta.status === 'failed') continue;
      const src = meta.s || {};
      let candidate = '';
      if (meta.e === 'AnimatedImage') {
        candidate = src.gif || src.u || '';
      } else if (src.u) {
        candidate = src.u;
      } else if (meta.id && meta.m && !String(meta.id).includes('|')) {
        const ext = meta.m.includes('png') ? 'png'
          : meta.m.includes('gif') ? 'gif'
          : meta.m.includes('webp') ? 'webp'
          : 'jpg';
        candidate = `https://i.redd.it/${meta.id}.${ext}`;
      }
      if (candidate && typeof candidate === 'string') {
        const clean = candidate.replace(/&amp;/gi, '&').trim();
        if (clean) {
          map[key] = clean;
          if (meta.id) map[meta.id] = clean;
          if (!seen.has(clean)) {
            seen.add(clean);
            urls.push(clean);
          }
        }
      }
    }
    return urls.length > 0 ? { urls, map } : null;
  }

  // Hidrata bajo demanda el texto de comentarios scrapeados en modo ligero (--lite) usando Arctic Shift
  const hydratingPostIds = new Set();
  async function hydrateLiteComments(commentsList) {
    if (state.strictOfflineMode || !Array.isArray(commentsList)) return false;
    const pending = commentsList.filter(c => c && c.id && c.lite && !c._hydrated);
    if (pending.length === 0) return false;

    const byId = new Map(pending.map(c => [c.id, c]));
    const BATCH = 100;
    let updated = false;

    for (let i = 0; i < pending.length; i += BATCH) {
      const chunkIds = pending.slice(i, i + BATCH).map(c => c.id);
      try {
        const res = await fetch(`https://arctic-shift.photon-reddit.com/api/comments/ids?ids=${chunkIds.join(',')}`);
        if (res.ok) {
          const json = await res.json();
          if (json && Array.isArray(json.data)) {
            for (const raw of json.data) {
              const target = byId.get(raw.id);
              if (target) {
                target.cuerpo = raw.body || '';
                const hydratedMedia = extractHydratedCommentMedia(raw);
                if (hydratedMedia) {
                  if (!Array.isArray(target.media_urls) || target.media_urls.length === 0) {
                    target.media_urls = hydratedMedia.urls;
                  }
                  target._mediaMap = hydratedMedia.map;
                }
                target._hydrated = true;
                updated = true;
              }
            }
          }
        }
      } catch (_) {}
    }

    // Marcar restantes como intentados para no repetir llamadas infinitas si fueron borrados en origen
    pending.forEach(c => {
      if (!c._hydrated) {
        c._hydrated = true;
        if (!c.cuerpo) c.cuerpo = '(Texto no disponible en Arctic Shift)';
      }
    });
    return updated;
  }

  function renderCommentTreeForPost(postId) {
    dialogCommentTree.innerHTML = '';

    if (!postId || !commentsByPostId.has(postId)) {
      dialogCommentsTitle.textContent = '💬 Árbol de Comentarios';
      dialogCommentsCountBadge.textContent = '0 comentarios';
      dialogCommentTree.innerHTML = `
        <div class="empty-state" style="text-align: center; padding: 1.5rem;">
          No hay comentarios registrados para esta publicación en el dataset descargado.
        </div>
      `;
      return;
    }

    const comments = commentsByPostId.get(postId);
    const litePending = comments.filter(c => c && c.lite && !c._hydrated);
    dialogCommentsTitle.textContent = '💬 Árbol de Comentarios';
    dialogCommentsCountBadge.textContent = litePending.length > 0 && !state.strictOfflineMode
      ? `${comments.length} comentarios · ⏳ cargando texto...`
      : `${comments.length} comentarios`;

    if (litePending.length > 0 && !state.strictOfflineMode && !hydratingPostIds.has(postId)) {
      hydratingPostIds.add(postId);
      hydrateLiteComments(litePending).finally(() => {
        hydratingPostIds.delete(postId);
        if (state.currentModalPostId === postId && itemDialog && itemDialog.open) {
          renderCommentTreeForPost(postId);
        }
      });
    }

    // 1. Mapeo de nodos
    const nodeMap = new Map();
    comments.forEach(c => {
      nodeMap.set(c.id, {
        ...c,
        children: []
      });
    });

    // 2. Establecer jerarquía padre-hijo (t3_ = post raíz, t1_ = respuesta a comentario)
    const roots = [];
    nodeMap.forEach(node => {
      const pid = node.parent_id || '';
      if (pid.startsWith('t1_')) {
        const parentCommentId = pid.slice(3);
        const parentNode = nodeMap.get(parentCommentId);
        if (parentNode) {
          parentNode.children.push(node);
          return;
        }
      }
      roots.push(node);
    });

    // 3. Ordenamiento: mayor score primero o cronológico
    function sortNodes(list) {
      list.sort((a, b) => (b.score || 0) - (a.score || 0) || (a.created_utc || 0) - (b.created_utc || 0));
      list.forEach(n => {
        if (n.children.length > 0) sortNodes(n.children);
      });
    }
    sortNodes(roots);

    // 4. Renderizado recursivo
    roots.forEach(rootNode => {
      dialogCommentTree.appendChild(buildCommentNodeElement(rootNode));
    });
  }

  function buildCommentNodeElement(node) {
    const el = document.createElement('div');
    el.className = 'comment-node';

    const author = node.author || '[deleted]';
    const isDeleted = author === '[deleted]';
    const initial = isDeleted ? '?' : (author[0] || 'U').toUpperCase();

    const authorHtml = isDeleted
      ? `<span style="color: var(--text-muted); font-style: italic;">[deleted]</span>`
      : `<a href="#" class="author-user-link comment-tree-author" data-user="${escapeHtml(author)}">u/${escapeHtml(author)}</a>`;

    const hasCommentMedia = Array.isArray(node.media_urls) && node.media_urls.length > 0;
    const bodyDisplay = (node.cuerpo || hasCommentMedia)
      ? fn.renderCommentBodyHtml(node.cuerpo, {
          emptyFallback: '(Comentario sin texto)',
          mediaUrls: node.media_urls,
          mediaMap: node._mediaMap
        })
      : (node.lite && !node._hydrated
          ? (state.strictOfflineMode
              ? '<em style="color:var(--text-muted);">Modo ligero (Offline ON · texto no guardado en disco)</em>'
              : '<em style="color:var(--text-muted);">⏳ Cargando texto desde Arctic Shift...</em>')
          : '(Comentario sin texto)');

    el.innerHTML = `
      <div class="comment-node-header">
        <div class="comment-author-avatar">${initial}</div>
        ${authorHtml}
        <span class="comment-score-badge">▲ ${node.score || 0}</span>
        <span>${escapeHtml(node.date_art || '')}</span>
      </div>
      <div class="comment-node-body">${bodyDisplay}</div>
      <div class="comment-node-footer">
        ${node.permalink ? `<a href="${node.permalink}" target="_blank" rel="noopener noreferrer" class="external-link">Ver en Reddit ↗</a>` : ''}
      </div>
    `;

    // Clic en el autor del comentario -> ir a su perfil
    if (!isDeleted) {
      const aLink = el.querySelector('.comment-tree-author');
      if (aLink) {
        aLink.addEventListener('click', (e) => {
          e.preventDefault();
          fn.navigateToUserProfile(author);
        });
      }
    }

    // Respuestas anidadas (hilos tipo Reddit)
    if (node.children && node.children.length > 0) {
      const repliesWrap = document.createElement('div');
      repliesWrap.className = 'comment-replies';
      node.children.forEach(child => {
        repliesWrap.appendChild(buildCommentNodeElement(child));
      });
      el.appendChild(repliesWrap);
    }

    return el;
  }

  dialogCloseBtn.addEventListener('click', () => itemDialog.close());
  itemDialog.addEventListener('click', e => { if (e.target === itemDialog) itemDialog.close(); });


  Object.assign(fn, {
    resolveReplyTarget,
    openPostDetail,
    hydrateLiteComments
  });
})();
