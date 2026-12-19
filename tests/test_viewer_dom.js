const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { getViewerScriptFiles, runViewerAppInSandbox } = require('./helpers/viewer_test_utils');

const VIEWER_DIR = path.resolve(__dirname, '..', 'viewer');
const MINI_PERFILES = path.join(__dirname, 'fixtures', 'mini_perfiles.json');

// Elementos legacy opcionales consultados con guardas defensivas
const OPTIONAL_DYNAMIC_IDS = new Set([
  'feedTitleSearch', 'clearTitleSearchBtn'
]);

test('Auditoría estática DOM: todos los getElementById requeridos de los scripts de index.html existen en index.html', () => {
  const html = fs.readFileSync(path.join(VIEWER_DIR, 'index.html'), 'utf-8');
  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
  const scriptFiles = getViewerScriptFiles(html);
  assert.equal(scriptFiles.length, 10, `Se esperaban 10 scripts modulares en index.html, encontrados: ${scriptFiles.length}`);

  for (const scriptName of scriptFiles) {
    const fullPath = path.join(VIEWER_DIR, scriptName);
    assert.ok(fs.existsSync(fullPath), `Script faltante referenciado por index.html: ${scriptName}`);
    const code = fs.readFileSync(fullPath, 'utf-8');
    const refs = [...code.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)].map(m => m[1]);
    const missing = [...new Set(refs)].filter(id => !htmlIds.has(id) && !OPTIONAL_DYNAMIC_IDS.has(id));
    assert.deepEqual(missing, [], `IDs faltantes en index.html referenciados por ${scriptName}: ${missing.join(', ')}`);
  }
});

test('Auditoría estática CSS: todos los <link rel="stylesheet"> de index.html existen y tienen llaves balanceadas', () => {
  const html = fs.readFileSync(path.join(VIEWER_DIR, 'index.html'), 'utf-8');
  const hrefs = [...html.matchAll(/<link\s+[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)].map(m => m[1]);
  assert.equal(hrefs.length, 8, `Se esperaban las 8 hojas CSS públicas en index.html, encontradas: ${hrefs.length}`);

  for (const href of hrefs) {
    const fullPath = path.join(VIEWER_DIR, href);
    assert.ok(fs.existsSync(fullPath), `Hoja CSS faltante referenciada por index.html: ${href}`);
    const css = fs.readFileSync(fullPath, 'utf-8');
    assert.ok(css.trim().length > 0, `Hoja CSS vacía: ${href}`);
    const opens = (css.match(/\{/g) || []).length;
    const closes = (css.match(/\}/g) || []).length;
    assert.equal(opens, closes, `Llaves desbalanceadas en ${href} ({=${opens}, }=${closes})`);
  }
});

test('Auditoría estática JS modular: todas las referencias state.* y fn.* en viewer/js/*.js existen en __RedditFeedViewerApp', () => {
  const html = fs.readFileSync(path.join(VIEWER_DIR, 'index.html'), 'utf-8');
  const { document, windowObj } = createMockDom(html);
  const sandbox = {
    window: windowObj,
    document,
    localStorage: windowObj.localStorage,
    requestAnimationFrame: windowObj.requestAnimationFrame,
    confirm: () => true,
    alert: () => {},
    fetch: async () => ({ ok: false }),
    setTimeout, clearTimeout,
    console, Map, Set, Array, Math, Date, Object, Number, String, Boolean, JSON, RegExp, Uint8Array, Uint32Array,
    encodeURIComponent, parseInt, parseFloat, Promise
  };
  sandbox.globalThis = sandbox;
  runViewerAppInSandbox(sandbox, html);

  assert.ok(windowObj.__RedditFeedViewerApp, 'window.__RedditFeedViewerApp debe inicializarse');
  const stateKeys = new Set(Object.keys(windowObj.__RedditFeedViewerApp.state));
  const fnObj = windowObj.__RedditFeedViewerApp.fn;

  const jsScripts = getViewerScriptFiles(html).filter(src => src.startsWith('js/'));
  assert.equal(jsScripts.length, 8, `Se esperaban 8 módulos en viewer/js/, encontrados: ${jsScripts.length}`);

  for (const rel of jsScripts) {
    const code = fs.readFileSync(path.join(VIEWER_DIR, rel), 'utf-8');
    for (const m of code.matchAll(/\bstate\.([A-Za-z_$][\w$]*)/g)) {
      assert.ok(stateKeys.has(m[1]), `Propiedad state.${m[1]} no declarada en core.js (usada en ${rel})`);
    }
    for (const m of code.matchAll(/\bfn\.([A-Za-z_$][\w$]*)/g)) {
      assert.equal(typeof fnObj[m[1]], 'function', `Función fn.${m[1]} no registrada en __RedditFeedViewerApp.fn (usada en ${rel})`);
    }
  }
});

// Crea un DOM ligero en memoria con todos los IDs reales de index.html para probar flujos de app.js sin navegador
function createMockDom(html) {
  const elementsById = new Map();

  function makeClassList(initial = []) {
    const set = new Set(initial);
    return {
      add: (...cls) => cls.forEach(c => set.add(c)),
      remove: (...cls) => cls.forEach(c => set.delete(c)),
      toggle: (c, force) => {
        if (force === undefined) {
          if (set.has(c)) { set.delete(c); return false; }
          set.add(c); return true;
        }
        if (force) set.add(c); else set.delete(c);
        return Boolean(force);
      },
      contains: (c) => set.has(c),
      toArray: () => Array.from(set)
    };
  }

  function createEl(tag = 'div', id = '') {
    const listeners = new Map();
    const attrs = new Map();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      id,
      type: '',
      value: '',
      min: '',
      max: '',
      checked: false,
      disabled: false,
      open: false,
      textContent: '',
      _innerHTML: '',
      get innerHTML() { return this._innerHTML; },
      set innerHTML(val) { this._innerHTML = String(val || ''); children.length = 0; },
      style: {},
      dataset: {},
      className: '',
      classList: makeClassList(),
      children,
      appendChild(child) { children.push(child); return child; },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      addEventListener(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      dispatch(ev, eventObj = {}) {
        const list = listeners.get(ev) || [];
        const e = { preventDefault() {}, stopPropagation() {}, target: el, ...eventObj };
        list.forEach(fn => fn(e));
      },
      querySelector(sel) {
        if (sel.startsWith('.')) {
          const cls = sel.slice(1);
          const stack = [...children];
          while (stack.length) {
            const cur = stack.shift();
            if (cur && (cur.classList.contains(cls) || String(cur.className).includes(cls))) return cur;
            if (cur && cur.children) stack.push(...cur.children);
          }
        }
        return createEl('span');
      },
      querySelectorAll(sel) {
        const res = [];
        const stack = [...children];
        while (stack.length) {
          const cur = stack.shift();
          if (!cur) continue;
          const hasSubChk = cur.classList.contains('sub-chk') || String(cur.className).split(/\s+/).includes('sub-chk');
          if (sel === 'input[type="checkbox"]' && cur.type === 'checkbox') res.push(cur);
          else if (sel === '.sub-chk:checked' && hasSubChk && cur.checked) res.push(cur);
          else if (sel === '.sub-chk' && hasSubChk) res.push(cur);
          else if (sel === 'details.faq-item' && cur.tagName === 'DETAILS' && (cur.classList.contains('faq-item') || cur.className === 'faq-item')) res.push(cur);
          if (cur.children) stack.push(...cur.children);
        }
        return res;
      },
      closest() { return null; },
      contains() { return false; },
      focus() {},
      click() { this.dispatch('click'); },
      showModal() { this.open = true; },
      close() { this.open = false; },
      getBoundingClientRect() { return { top: 100, left: 0, width: 800, height: 120 }; }
    };
    if (id) elementsById.set(id, el);
    return el;
  }

  for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
    const id = m[1];
    if (!elementsById.has(id)) createEl('div', id);
  }

  if (elementsById.has('feedSortSelect')) elementsById.get('feedSortSelect').value = 'date_desc';

  const docListeners = new Map();
  const document = {
    documentElement: createEl('html'),
    body: createEl('body'),
    getElementById: (id) => elementsById.get(id) || null,
    createElement: (tag) => createEl(tag),
    querySelectorAll: () => [],
    addEventListener: (ev, fn) => {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    }
  };

  const storage = new Map();
  const windowObj = {
    document,
    matchMedia: () => ({ matches: false }),
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k)
    },
    scrollY: 0,
    innerHeight: 900,
    scrollTo: () => {},
    open: () => {},
    confirm: () => true,
    alert: () => {},
    addEventListener: () => {},
    requestAnimationFrame: (cb) => setTimeout(cb, 0)
  };

  return { document, windowObj, elementsById };
}

test('Flujo funcional completo del visor modular: Carga JSON -> Armar Feed -> Omnibox -> Perfil -> Modal -> Vaciar', async () => {
  const html = fs.readFileSync(path.join(VIEWER_DIR, 'index.html'), 'utf-8');
  const fixture = JSON.parse(fs.readFileSync(MINI_PERFILES, 'utf-8'));

  const { document, windowObj, elementsById } = createMockDom(html);
  const sandbox = {
    window: windowObj,
    document,
    localStorage: windowObj.localStorage,
    requestAnimationFrame: windowObj.requestAnimationFrame,
    confirm: () => true,
    alert: () => {},
    fetch: async () => ({ ok: false }),
    setTimeout, clearTimeout,
    console, Map, Set, Array, Math, Date, Object, Number, String, Boolean, JSON, RegExp, Uint8Array, Uint32Array,
    encodeURIComponent, parseInt, parseFloat, isFinite, Promise
  };
  sandbox.globalThis = sandbox;
  runViewerAppInSandbox(sandbox, html);

  const hooks = windowObj.__testHooks;
  assert.ok(hooks, 'Hooks de prueba inicializados correctamente');

  // 1. Estado inicial: Armar Feed bloqueado (grisado) hasta cargar JSON
  assert.equal(elementsById.get('feedBuilderFieldset').disabled, true, 'El formulario debe iniciar grisado/deshabilitado');
  assert.equal(elementsById.get('applyFeedBtn').disabled, true, 'Generar Feed debe iniciar deshabilitado');
  assert.equal(elementsById.get('feedDateRangeAvailable').classList.contains('has-range'), false, 'Sin JSON no debe marcarse rango activo');
  assert.equal(elementsById.get('feedDateFrom').min, '', 'Sin JSON no debe haber cota min en Desde');
  assert.equal(windowObj.RedditFeedViewerAPI.getData().datasetDateRange.minTs, null, 'datasetDateRange debe iniciar vacío');

  // 2. Cargar mini_perfiles.json
  await hooks.loadData(fixture, 'mini_perfiles.json');
  assert.equal(elementsById.get('feedBuilderFieldset').disabled, false, 'El formulario debe desbloquearse tras cargar JSON');
  assert.equal(elementsById.get('applyFeedBtn').disabled, false, 'Generar Feed debe habilitarse tras cargar JSON');

  const apiData = windowObj.RedditFeedViewerAPI.getData();
  assert.equal(apiData.allProfiles.length, 8, 'Solo 8 perfiles reales (excluyendo [deleted] de allProfiles)');
  assert.equal(apiData.postById.size, 6, 'Los 6 posts (incluido el [deleted]) deben estar en postById');
  assert.deepEqual({ ...apiData.datasetDateRange }, {
    minTs: 1767366000,
    maxTs: 1770307200,
    minIsoArt: '2026-01-02',
    maxIsoArt: '2026-02-05',
    minDisplayArt: '02/01/2026',
    maxDisplayArt: '05/02/2026',
    minDateTimeArt: '02/01/2026 12:00',
    maxDateTimeArt: '05/02/2026 13:00'
  }, 'Debe almacenar en memoria el primer y último registro del JSON (incluyendo [deleted]) en ART UTC-3');
  assert.equal(elementsById.get('feedDateRangeAvailable').classList.contains('has-range'), true);
  assert.match(elementsById.get('feedDateRangeAvailable').innerHTML, /02\/01\/2026.*05\/02\/2026/);
  assert.match(elementsById.get('feedDateRangeAvailable').getAttribute('title'), /02\/01\/2026 12:00 ART.*05\/02\/2026 13:00 ART/);
  assert.equal(elementsById.get('feedDateFrom').min, '2026-01-02');
  assert.equal(elementsById.get('feedDateFrom').max, '2026-02-05');
  assert.equal(elementsById.get('feedDateTo').min, '2026-01-02');
  assert.equal(elementsById.get('feedDateTo').max, '2026-02-05');
  assert.match(elementsById.get('feedBuilderFileHint').textContent, /02\/01\/2026 – 05\/02\/2026/);

  // 3. Generar Feed
  elementsById.get('applyFeedBtn').click();
  assert.equal(elementsById.get('feedItemsList').children.length, 6, 'El Feed debe renderizar los 6 posts');

  // 4. Filtro de título vía Omnibox + memoria de últimos 5 buscados recientemente + borrar historial
  hooks.applyTitleFilter('dolar');
  assert.equal(elementsById.get('feedItemsList').children.length, 1, 'Búsqueda "dolar" debe filtrar al post de economía');
  hooks.applyTitleFilter('uno');
  hooks.applyTitleFilter('dos');
  hooks.applyTitleFilter('tres');
  hooks.applyTitleFilter('cuatro');
  hooks.applyTitleFilter('cinco');
  const recents = hooks.loadRecentSearches();
  assert.equal(recents.length, 5, 'El historial del Omnibox debe guardar como máximo 5 búsquedas');
  assert.equal(recents[0].value, 'cinco', 'La búsqueda más reciente debe quedar primera');
  assert.equal(recents.some(r => r.value === 'dolar'), false, 'La 6ta búsqueda más antigua debe desplazarse fuera del límite de 5');
  hooks.applyTitleFilter('');
  assert.equal(elementsById.get('feedItemsList').children.length, 6, 'Limpiar búsqueda debe restaurar los 6 posts');
  hooks.renderHeaderDropdown();
  assert.equal(elementsById.get('headerSearchDropdown').classList.contains('hidden'), false, 'Con el input vacío y con historial, el desplegable debe mostrar los recientes');
  hooks.clearRecentSearches();
  assert.equal(hooks.loadRecentSearches().length, 0, 'Borrar historial debe vaciar los buscados recientemente');

  // 5. Abrir Perfil de usuario (protege contra regresiones en selectUser)
  const alice = apiData.userProfileMap.get('alice');
  assert.ok(alice, 'Perfil de alice debe existir');
  hooks.selectUser(alice);
  assert.equal(elementsById.get('userName').textContent, 'u/alice');
  assert.notEqual(elementsById.get('metricTotal').textContent, '0', 'Las métricas del perfil no pueden quedar vacías');
  assert.ok(elementsById.get('timelineFeed').children.length > 0, 'La línea de tiempo del perfil debe poblarse');

  // 6. Volver al Feed con preservación de vista
  elementsById.get('backBtn').click();
  assert.equal(windowObj.RedditFeedViewerAPI.getCurrentView(), 'feed');

  // 7. Abrir Modal de Post y verificar reconstrucción de árbol de comentarios
  const p002 = apiData.postById.get('p002');
  hooks.openPostDetail(p002);
  assert.ok(elementsById.get('dialogCommentTree').children.length > 0, 'El árbol de comentarios de p002 debe reconstruirse');

  // 8. Vaciar memoria
  hooks.clearMemory();
  assert.equal(elementsById.get('feedBuilderFieldset').disabled, true, 'Al vaciar memoria, Armar Feed debe volver a bloquearse');
  assert.equal(windowObj.RedditFeedViewerAPI.getData().datasetDateRange.minTs, null, 'Al vaciar memoria debe limpiarse datasetDateRange');
  assert.equal(elementsById.get('feedDateRangeAvailable').classList.contains('has-range'), false);
  assert.equal(elementsById.get('feedDateFrom').min, '');
  assert.equal(elementsById.get('feedDateTo').max, '');
});

test('Detección de rango de fechas disponible en JSON: extremos por comentario, cruce de medianoche ART, día único y recarga', async () => {
  const html = fs.readFileSync(path.join(VIEWER_DIR, 'index.html'), 'utf-8');

  const { document, windowObj, elementsById } = createMockDom(html);
  const sandbox = {
    window: windowObj,
    document,
    localStorage: windowObj.localStorage,
    requestAnimationFrame: windowObj.requestAnimationFrame,
    confirm: () => true,
    alert: () => {},
    fetch: async () => ({ ok: false }),
    setTimeout, clearTimeout,
    console, Map, Set, Array, Math, Date, Object, Number, String, Boolean, JSON, RegExp, Uint8Array, Uint32Array,
    encodeURIComponent, parseInt, parseFloat, isFinite, Promise
  };
  sandbox.globalThis = sandbox;
  runViewerAppInSandbox(sandbox, html);

  const hooks = windowObj.__testHooks;

  await hooks.loadData({
    perfiles: [
      {
        usuario: 'tester',
        metricas: { subreddits_activos: ['argentina'] },
        timeline: [
          { tipo: 'comentario', id: 'c_early', post_id: 'p_mid', subreddit: 'argentina', created_utc: 1773109800, cuerpo: 'Primero' },
          { tipo: 'post', id: 'p_mid', subreddit: 'argentina', created_utc: 1773327600, titulo: 'Post intermedio' },
          { tipo: 'comentario', id: 'c_late', post_id: 'p_mid', subreddit: 'argentina', created_utc: 1774043100, cuerpo: 'Último' }
        ]
      }
    ]
  }, 'bordes_comentarios.json');

  let range = windowObj.RedditFeedViewerAPI.getData().datasetDateRange;
  assert.equal(range.minIsoArt, '2026-03-09', '02:30 UTC debe mapear al día anterior (23:30 ART)');
  assert.equal(range.maxIsoArt, '2026-03-20');
  assert.equal(range.minDateTimeArt, '09/03/2026 23:30');
  assert.equal(range.maxDateTimeArt, '20/03/2026 18:45');

  elementsById.get('feedDateFrom').value = '2026-03-10';
  elementsById.get('feedDateTo').value = '2026-03-15';

  await hooks.loadData([
    {
      usuario: 'un_dia',
      metricas: { subreddits_activos: ['argentina'] },
      timeline: [
        { tipo: 'post', id: 'p_1', subreddit: 'argentina', created_utc: 1776265200, titulo: 'Mañana' },
        { tipo: 'comentario', id: 'c_1', post_id: 'p_1', subreddit: 'argentina', created_utc: 1776276000, cuerpo: 'Tarde' }
      ]
    }
  ], 'un_dia.json');

  range = windowObj.RedditFeedViewerAPI.getData().datasetDateRange;
  assert.equal(range.minDisplayArt, '15/04/2026');
  assert.equal(range.maxDisplayArt, '15/04/2026');
  assert.equal(
    elementsById.get('feedDateRangeAvailable').innerHTML,
    '📅 Disponible en JSON: <strong>15/04/2026</strong>',
    'Cuando min y max caen el mismo día ART no debe repetir la fecha con "al"'
  );
  assert.equal(elementsById.get('feedDateFrom').value, '', 'Fecha previa fuera del nuevo rango debe limpiarse al cambiar JSON');
  assert.equal(elementsById.get('feedDateTo').value, '', 'Fecha previa fuera del nuevo rango debe limpiarse al cambiar JSON');

  await hooks.loadData({ perfiles: [{ usuario: 'vacio', timeline: [] }] }, 'vacio.json');
  range = windowObj.RedditFeedViewerAPI.getData().datasetDateRange;
  assert.equal(range.minTs, null);
  assert.equal(elementsById.get('feedDateRangeAvailable').classList.contains('has-range'), false);
  assert.match(elementsById.get('feedDateRangeAvailable').textContent, /Sin fechas registradas/);
  assert.equal(elementsById.get('feedDateFrom').min, '');
});

test('Módulo FAQ reutilizable (faq.js) y botón global Ayuda: cobertura de pantallas públicas y referencia a Documentation/', async () => {
  const html = fs.readFileSync(path.join(VIEWER_DIR, 'index.html'), 'utf-8');
  const faqCode = fs.readFileSync(path.join(VIEWER_DIR, 'faq.js'), 'utf-8');
  const fixture = JSON.parse(fs.readFileSync(MINI_PERFILES, 'utf-8'));

  const { document, windowObj, elementsById } = createMockDom(html);
  const sandbox = {
    window: windowObj,
    document,
    localStorage: windowObj.localStorage,
    requestAnimationFrame: windowObj.requestAnimationFrame,
    navigator: { clipboard: { writeText: async () => {} } },
    confirm: () => true,
    alert: () => {},
    fetch: async () => ({ ok: false }),
    setTimeout, clearTimeout,
    console, Map, Set, Array, Math, Date, Object, Number, String, Boolean, JSON, RegExp, Uint8Array, Uint32Array,
    encodeURIComponent, parseInt, parseFloat, isFinite, Promise
  };
  sandbox.globalThis = sandbox;
  const ctx = runViewerAppInSandbox(sandbox, html);
  vm.runInContext(faqCode, ctx);

  const ctrl = windowObj.RedditFaqController;
  assert.ok(ctrl, 'RedditFaqController debe registrarse en window');
  assert.deepEqual(
    ctrl.getSectionIds().sort(),
    ['activity', 'feed', 'profile', 'scraping'],
    'Deben existir las 4 secciones contextuales públicas del visor'
  );

  const faqDialog = elementsById.get('faqDialog');
  const docRefEl = elementsById.get('faqDialogDocRef');
  const accordion = elementsById.get('faqAccordionSection');
  const helpBtn = elementsById.get('headerHelpBtn');

  // 1. Botón del Paso 1 (#feedBuilderFaqBtn) -> scraping
  elementsById.get('feedBuilderFaqBtn').click();
  assert.equal(faqDialog.open, true);
  assert.equal(ctrl.getActiveSectionId(), 'scraping');
  assert.equal(accordion.children.length, 6);
  assert.ok(docRefEl.textContent.includes('README.md'));
  ctrl.closeFaq();

  // 2. En Feed -> #headerHelpBtn abre guía de Feed (Documentation/GUIA_FEED.md)
  helpBtn.click();
  assert.equal(ctrl.getActiveSectionId(), 'feed');
  assert.ok(docRefEl.textContent.includes('Documentation/GUIA_FEED.md'));
  ctrl.closeFaq();

  // 3. En Actividad -> #headerHelpBtn abre guía de Actividad (Documentation/GUIA_ACTIVIDAD.md)
  elementsById.get('tabActivity').click();
  elementsById.get('activityMenuDailyBtn').click();
  helpBtn.click();
  assert.equal(ctrl.getActiveSectionId(), 'activity');
  assert.ok(docRefEl.textContent.includes('Documentation/GUIA_ACTIVIDAD.md'));
  ctrl.closeFaq();

  // 4. En Perfil de usuario -> #headerHelpBtn abre guía de Perfil (Documentation/GUIA_PERFILES.md)
  await windowObj.__testHooks.loadData(fixture, 'mini_perfiles.json');
  const alice = windowObj.RedditFeedViewerAPI.getData().userProfileMap.get('alice');
  windowObj.__testHooks.selectUser(alice);
  helpBtn.click();
  assert.equal(ctrl.getActiveSectionId(), 'profile');
  assert.ok(docRefEl.textContent.includes('Documentation/GUIA_PERFILES.md'));
  assert.equal(accordion.children[0].open, true, 'En Perfil el primer acordeón debe abrirse');

  // 5. Expandir todo y Contraer todo
  const toggleAllBtn = elementsById.get('faqToggleAllBtn');
  toggleAllBtn.click();
  assert.equal(toggleAllBtn.getAttribute('aria-expanded'), 'true');
  assert.ok(accordion.children.every(d => d.open === true));
  toggleAllBtn.click();
  assert.equal(toggleAllBtn.getAttribute('aria-expanded'), 'false');
  assert.ok(accordion.children.every(d => d.open === false));

  // 6. Verificar reseteo automático de scrollTop al tope tras showModal() al cambiar de sección
  const faqBody = elementsById.get('faqDialogBody');
  let internalScrollTop = 280;
  Object.defineProperty(faqBody, 'scrollTop', {
    get: () => internalScrollTop,
    set: (val) => { if (faqDialog.open) internalScrollTop = val; }
  });
  elementsById.get('tabFeed').click();
  helpBtn.click();
  assert.equal(faqBody.scrollTop, 0, 'Al abrir el modal FAQ, el scroll debe volver a 0 después de showModal()');
  internalScrollTop = 340;
  faqDialog.close();
  windowObj.__testHooks.selectUser(alice);
  helpBtn.click();
  assert.equal(faqBody.scrollTop, 0, 'Al reabrir en otra sección tras dejarlo scrolleado, debe volver al tope (0)');

  elementsById.get('faqDialogCloseBtn').click();
  assert.equal(faqDialog.open, false);
});

test('Pestaña Actividad (activity.js + visor modular): menú de vistas (Diaria y Calendario), herencia híbrida desde Armar Feed, toggles posts/comentarios y vaciado', async () => {
  const html = fs.readFileSync(path.join(VIEWER_DIR, 'index.html'), 'utf-8');
  const activityCode = fs.readFileSync(path.join(VIEWER_DIR, 'activity.js'), 'utf-8');
  const fixture = JSON.parse(fs.readFileSync(MINI_PERFILES, 'utf-8'));

  const { document, windowObj, elementsById } = createMockDom(html);
  const sandbox = {
    window: windowObj,
    document,
    localStorage: windowObj.localStorage,
    requestAnimationFrame: windowObj.requestAnimationFrame,
    confirm: () => true,
    alert: () => {},
    fetch: async () => ({ ok: false }),
    setTimeout, clearTimeout,
    console, Map, Set, Array, Math, Date, Object, Number, String, Boolean, JSON, RegExp, Uint8Array, Uint32Array,
    encodeURIComponent, parseInt, parseFloat, isFinite, Promise
  };
  sandbox.globalThis = sandbox;
  const ctx = runViewerAppInSandbox(sandbox, html);
  vm.runInContext(activityCode, ctx);

  assert.ok(windowObj.RedditActivityController, 'RedditActivityController debe registrarse en window');

  // 1. Menú desplegable en #tabActivity (Vista diaria / Vista por calendario) y estado vacío inicial
  assert.equal(elementsById.get('activityMenuDropdown').classList.contains('hidden'), true);
  elementsById.get('tabActivity').click();
  assert.equal(elementsById.get('activityMenuDropdown').classList.contains('hidden'), false, 'Clic en Actividad debe abrir el menú de vistas');
  assert.equal(elementsById.get('tabActivity').getAttribute('aria-expanded'), 'true');

  elementsById.get('activityMenuDailyBtn').click();
  assert.equal(elementsById.get('activityMenuDropdown').classList.contains('hidden'), true, 'Elegir una vista debe cerrar el menú');
  assert.equal(elementsById.get('sectionActivity').classList.contains('hidden'), false);
  assert.equal(elementsById.get('activityEmptyState').classList.contains('hidden'), false);
  assert.equal(elementsById.get('activityPanelsWrap').classList.contains('hidden'), true);
  assert.equal(elementsById.get('activityCalendarWrap').classList.contains('hidden'), true);

  // 2. Cargar mini_perfiles.json -> se renderizan ambas tablas 7x24 en Vista diaria con las 2 comunidades
  await windowObj.__testHooks.loadData(fixture, 'mini_perfiles.json');
  assert.equal(elementsById.get('activityEmptyState').classList.contains('hidden'), true);
  assert.equal(elementsById.get('activityPanelsWrap').classList.contains('hidden'), false);
  assert.equal(elementsById.get('activityCalendarWrap').classList.contains('hidden'), true);
  assert.equal(elementsById.get('activityPostsGridWrap').children.length, 1, 'Debe montar la tabla semántica de Posts');
  assert.equal(elementsById.get('activityCommentsGridWrap').children.length, 1, 'Debe montar la tabla semántica de Comentarios');
  assert.match(elementsById.get('activityOverviewBar').innerHTML, /Posts:<\/strong>\s*6/);
  assert.match(elementsById.get('activityOverviewBar').innerHTML, /Comentarios:<\/strong>\s*18/);

  // 2b. Cambiar a "Vista por calendario" desde el menú -> renderiza tarjetas Mes-Año (< 1 año) y toggles Posts/Comentarios
  elementsById.get('tabActivity').click();
  elementsById.get('activityMenuCalendarBtn').click();
  assert.equal(windowObj.RedditActivityController.getViewMode(), 'calendar');
  assert.equal(elementsById.get('activityMenuCalendarBtn').getAttribute('aria-checked'), 'true');
  assert.equal(elementsById.get('activityMenuDailyBtn').getAttribute('aria-checked'), 'false');
  assert.equal(elementsById.get('activityPanelsWrap').classList.contains('hidden'), true);
  assert.equal(elementsById.get('activityCalendarWrap').classList.contains('hidden'), false);
  assert.match(elementsById.get('activityHeadingTitle').textContent, /Calendario/);
  assert.equal(elementsById.get('activityCalendarGridWrap').children.length, 1, 'Debe montar la grilla de meses');
  const monthsGrid = elementsById.get('activityCalendarGridWrap').children[0];
  assert.equal(monthsGrid.children.length, 2, 'mini_perfiles abarca Enero 2026 y Febrero 2026 (2 tarjetas Mes-Año)');

  // Toggles independientes de Publicaciones y Comentarios (formato posts/comentarios separado por barra)
  const calPostsBtn = elementsById.get('activityCalTogglePostsBtn');
  const calCommsBtn = elementsById.get('activityCalToggleCommentsBtn');
  assert.equal(calPostsBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(calCommsBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(elementsById.get('activityCalendarCard').classList.contains('is-combo'), true);
  assert.equal(monthsGrid.children[0].children[0].children[1].textContent, '4/15', 'Enero 2026 debe mostrar 4/15 (posts/comentarios) cuando ambos están activos');
  assert.match(elementsById.get('activityCalendarInsights').innerHTML, /1\/7 \(posts\/coms\)/);

  calCommsBtn.click();
  assert.equal(calPostsBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(calCommsBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(elementsById.get('activityCalendarCard').classList.contains('is-posts'), true);
  assert.equal(elementsById.get('activityCalendarGridWrap').children[0].children[0].children[0].children[1].textContent, '4');

  calPostsBtn.click();
  assert.equal(calPostsBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(calCommsBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(elementsById.get('activityCalendarCard').classList.contains('is-comments'), true);
  assert.equal(elementsById.get('activityCalendarGridWrap').children[0].children[0].children[0].children[1].textContent, '15');

  calPostsBtn.click();
  assert.equal(calPostsBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(calCommsBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(elementsById.get('activityCalendarGridWrap').children[0].children[0].children[0].children[1].textContent, '4/15');

  // Volver a Vista diaria para probar herencia de filtros desde Armar Feed
  elementsById.get('tabActivity').click();
  elementsById.get('activityMenuDailyBtn').click();

  // 3. Configurar Armar Feed (solo AskArgentina + febrero 2026) -> Actividad hereda ese alcance
  const feedChks = elementsById.get('subCheckboxList').querySelectorAll('.sub-chk');
  feedChks.forEach(c => { c.checked = (c.value === 'AskArgentina'); });
  elementsById.get('feedDateFrom').value = '2026-02-01';
  elementsById.get('feedDateTo').value = '2026-02-28';
  elementsById.get('applyFeedBtn').click();

  elementsById.get('tabActivity').click();
  elementsById.get('activityMenuDailyBtn').click();
  assert.equal(elementsById.get('activitySubMultiLabel').textContent, 'r/AskArgentina');
  assert.equal(elementsById.get('activityDateFrom').value, '2026-02-01');
  assert.match(elementsById.get('activityOverviewBar').innerHTML, /Posts:<\/strong>\s*1/);
  assert.match(elementsById.get('activityOverviewBar').innerHTML, /Comentarios:<\/strong>\s*3/);
  const feedCountBefore = elementsById.get('feedItemsList').children.length;

  // 4. Explorar libremente en Actividad ("Todas" + limpiar fechas) sin mutar el Feed
  elementsById.get('activitySubsAllBtn').click();
  elementsById.get('activityClearDatesBtn').click();
  assert.equal(elementsById.get('activitySubMultiLabel').textContent, 'Todas (2)');
  assert.match(elementsById.get('activityOverviewBar').innerHTML, /Posts:<\/strong>\s*6/);
  assert.equal(elementsById.get('feedItemsList').children.length, feedCountBefore, 'Explorar en Actividad no debe alterar el Feed');

  // 5. Botón "↺ Sincronizar con Feed" restaura el filtro de Armar Feed
  elementsById.get('activitySyncFeedBtn').click();
  assert.equal(elementsById.get('activitySubMultiLabel').textContent, 'r/AskArgentina');
  assert.equal(elementsById.get('activityDateFrom').value, '2026-02-01');

  // 6. Toggle "123 Mostrar valores" actualiza aria-pressed y clase CSS en ambas vistas
  const toggleBtn = elementsById.get('activityToggleValuesBtn');
  assert.equal(toggleBtn.getAttribute('aria-pressed'), 'false');
  toggleBtn.click();
  assert.equal(toggleBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(elementsById.get('activityPanelsWrap').classList.contains('show-cell-values'), true);
  assert.equal(elementsById.get('activityCalendarWrap').classList.contains('show-cell-values'), true);

  // 7. Vaciar memoria resetea la pestaña Actividad al estado inicial
  windowObj.__testHooks.clearMemory();
  assert.equal(elementsById.get('activityPanelsWrap').classList.contains('hidden'), true);
  assert.equal(elementsById.get('activityCalendarWrap').classList.contains('hidden'), true);
  assert.equal(elementsById.get('activityEmptyState').classList.contains('hidden'), false);
});

test('Cancelación de carga de JSON: modal inicial, streaming >= 32 MB con Esc, preservación de dataset previo e invisibilidad sin onCancel', async () => {
  const html = fs.readFileSync(path.join(VIEWER_DIR, 'index.html'), 'utf-8');
  const fixture = JSON.parse(fs.readFileSync(MINI_PERFILES, 'utf-8'));

  const { document, windowObj, elementsById } = createMockDom(html);
  const alerts = [];
  const sandbox = {
    window: windowObj,
    document,
    localStorage: windowObj.localStorage,
    requestAnimationFrame: windowObj.requestAnimationFrame,
    AbortController,
    TextDecoder,
    TextDecoderStream,
    confirm: () => true,
    alert: (msg) => { alerts.push(String(msg)); },
    fetch: async () => ({ ok: false }),
    setTimeout, clearTimeout,
    console, Map, Set, Array, Math, Date, Object, Number, String, Boolean, JSON, RegExp, Uint8Array, Uint32Array,
    encodeURIComponent, parseInt, parseFloat, isFinite, Promise
  };
  sandbox.globalThis = sandbox;
  runViewerAppInSandbox(sandbox, html);

  const hooks = windowObj.__testHooks;
  const loadingDialog = elementsById.get('loadingDialog');
  const loadingActions = elementsById.get('loadingActions');
  const loadingCancelBtn = elementsById.get('loadingCancelBtn');
  const fileInput = elementsById.get('fileInput');

  // 1. Cancelar lectura en el modal inicial con clic en #loadingCancelBtn (< 32 MB)
  fileInput.value = 'C:\\fakepath\\enorme_inicial.json';
  const slowSmallFile = {
    name: 'enorme_inicial.json',
    size: 8 * 1024 * 1024,
    text: () => new Promise(() => {})
  };

  const pLoad1 = hooks.handleFileSelection(slowSmallFile);
  await new Promise(r => setTimeout(r, 25));

  assert.equal(loadingDialog.open, true, 'El modal de carga debe estar abierto');
  assert.equal(loadingActions.classList.contains('hidden'), false, 'El contenedor del botón Cancelar carga debe ser visible');
  assert.equal(loadingCancelBtn.disabled, false, 'El botón Cancelar carga debe estar habilitado');
  assert.equal(windowObj.RedditFeedViewerAPI.isFileLoading(), true, 'Debe informar carga de archivo en curso');

  loadingCancelBtn.click();
  const res1 = await pLoad1;

  assert.equal(res1, false, 'La carga cancelada debe resolver en false');
  assert.equal(alerts.length, 0, 'Cancelar carga no debe disparar ningún alert() de error');
  assert.equal(loadingDialog.open, false, 'El modal de carga debe cerrarse tras cancelar');
  assert.equal(loadingActions.classList.contains('hidden'), true, 'Las acciones de cancelación deben ocultarse al cerrar');
  assert.equal(fileInput.value, '', 'fileInput.value debe limpiarse para permitir re-seleccionar el mismo archivo');
  assert.equal(windowObj.RedditFeedViewerAPI.getData().allProfiles.length, 0, 'No deben quedar perfiles en memoria');
  assert.equal(elementsById.get('feedBuilderFieldset').disabled, true, 'El modal inicial debe seguir bloqueado sin JSON');
  assert.equal(elementsById.get('feedBuilderDialog').open, true, 'El modal inicial Armar Feed debe permanecer abierto');
  assert.match(elementsById.get('statusText').textContent, /Carga cancelada \(enorme_inicial\.json\)/);
  assert.match(elementsById.get('feedBuilderFileHint').innerHTML, /enorme_inicial\.json.*cancelada/);

  // 2. Cancelar lectura por Streaming (>= 32 MB) presionando Escape (evento cancel en #loadingDialog)
  let streamReaderCancelled = false;
  let chunkCalls = 0;
  const bigStreamFile = {
    name: 'dataset_gigante.json',
    size: 64 * 1024 * 1024,
    stream() {
      return {
        pipeThrough() { return this; },
        getReader() {
          return {
            async read() {
              chunkCalls++;
              if (chunkCalls === 1) {
                return { done: false, value: '{"metadata":{"posts_totales_indexados":999},"perfiles":[' + JSON.stringify(fixture.perfiles[0]) + ',' };
              }
              await new Promise(r => setTimeout(r, 40));
              return { done: false, value: JSON.stringify(fixture.perfiles[1]) + ',' };
            },
            async cancel() {
              streamReaderCancelled = true;
            }
          };
        }
      };
    }
  };

  const pLoad2 = hooks.handleFileSelection(bigStreamFile);
  await new Promise(r => setTimeout(r, 30));
  assert.equal(loadingDialog.open, true);

  let defaultPreventedOnEsc = false;
  loadingDialog.dispatch('cancel', {
    preventDefault() { defaultPreventedOnEsc = true; }
  });
  const res2 = await pLoad2;

  assert.equal(defaultPreventedOnEsc, true, 'Escape debe interceptarse con preventDefault() para cancelar controladamente');
  assert.equal(res2, false);
  assert.equal(streamReaderCancelled, true, 'Debe invocar reader.cancel() sobre el stream del archivo grande');
  assert.equal(alerts.length, 0, 'Cancelar streaming con Escape no debe disparar alert()');
  assert.equal(windowObj.RedditFeedViewerAPI.getData().allProfiles.length, 0, 'Los perfiles leídos parcialmente en el stream deben descartarse');

  // 3. Preservación atómica del dataset previo si se cancela a mitad de la indexación cooperativa (> 2500 perfiles)
  await hooks.loadData(fixture, 'mini_perfiles.json');
  const prevStatus = elementsById.get('statusText').textContent;
  assert.equal(windowObj.RedditFeedViewerAPI.getData().allProfiles.length, 8);
  assert.equal(windowObj.RedditFeedViewerAPI.getData().postById.size, 6);

  const syntheticProfiles = Array.from({ length: 3000 }, (_, idx) => ({
    usuario: `synth_user_${idx}`,
    es_anonimo: false,
    metricas: { subreddits_activos: ['TestSub'] },
    timeline: [
      { tipo: 'post', id: `sp_${idx}`, subreddit: 'TestSub', titulo: `Post ${idx}`, created_utc: 1768000000 + idx, score: 1 }
    ]
  }));
  const largeIndexFile = {
    name: 'reemplazo_3000.json',
    size: 5 * 1024 * 1024,
    text: async () => JSON.stringify({ metadata: { posts_totales_indexados: 3000, comentarios_totales_indexados: 0 }, perfiles: syntheticProfiles })
  };

  const pLoad3 = hooks.handleFileSelection(largeIndexFile);
  for (let tries = 0; tries < 40; tries++) {
    const pctAttr = elementsById.get('loadingProgressBar').getAttribute('value');
    if (Number(pctAttr) >= 85) break;
    await new Promise(r => setTimeout(r, 5));
  }
  assert.ok(Number(elementsById.get('loadingProgressBar').getAttribute('value')) >= 85, 'Debe alcanzar el progreso de indexación cooperativa (>= 85%)');

  windowObj.RedditFeedViewerAPI.cancelActiveFileLoad();
  const res3 = await pLoad3;

  assert.equal(res3, false);
  assert.equal(alerts.length, 0);
  const dataAfterAbort = windowObj.RedditFeedViewerAPI.getData();
  assert.equal(dataAfterAbort.allProfiles.length, 8, 'El dataset previo (8 perfiles) debe permanecer intacto tras cancelar indexación');
  assert.equal(dataAfterAbort.postById.size, 6, 'Los 6 posts previos deben permanecer intactos');
  assert.equal(dataAfterAbort.userProfileMap.has('synth_user_0'), false, 'Ningún perfil del archivo abortado debe filtrarse a memoria');
  assert.equal(elementsById.get('statusText').textContent, prevStatus, 'El texto de estado previo debe restaurarse intacto');
  assert.equal(elementsById.get('feedBuilderFieldset').disabled, false, 'El configurador debe seguir desbloqueado con el dataset previo');

  // 4. Cuando LoadingModal se invoca sin onCancel, el botón Cancelar carga permanece oculto
  await windowObj.RedditLoadingModal.show('⏳ Procesando tarea', 'Procesando...', 40);
  assert.equal(loadingActions.classList.contains('hidden'), true, 'Sin onCancel no debe mostrarse el botón Cancelar carga');
  assert.equal(windowObj.RedditLoadingModal.requestCancel(), false);
  windowObj.RedditLoadingModal.hide();
});

test('Nuevos órdenes del Feed: Más comentados (comments_desc) y Más polémicos (controversial_desc) + sincronización UI', async () => {
  const html = fs.readFileSync(path.join(VIEWER_DIR, 'index.html'), 'utf-8');

  // 1. Verificar que index.html expone los 5 modos tanto en chips como en #feedSortSelect
  const chipModes = Array.from(html.matchAll(/data-feed-sort="([^"]+)"/g), m => m[1]);
  assert.deepEqual(
    chipModes,
    ['date_desc', 'date_asc', 'score_desc', 'comments_desc', 'controversial_desc'],
    'Los chips de orden rápido del Feed deben incluir los 5 modos esperados'
  );
  const selectBlock = html.match(/<select[^>]*id="feedSortSelect"[^>]*>([\s\S]*?)<\/select>/);
  assert.ok(selectBlock, 'Debe existir #feedSortSelect en index.html');
  const selectModes = Array.from(selectBlock[1].matchAll(/<option\s+value="([^"]+)"/g), m => m[1]);
  assert.deepEqual(
    selectModes,
    ['date_desc', 'date_asc', 'score_desc', 'comments_desc', 'controversial_desc'],
    '#feedSortSelect debe incluir exactamente las mismas 5 opciones que los chips'
  );

  // 2. Instanciar DOM mockeado con los 5 chips reales de [data-feed-sort]
  const { document, windowObj, elementsById } = createMockDom(html);
  const mockChips = chipModes.map((mode, idx) => {
    const btn = document.createElement('button');
    btn.dataset.feedSort = mode;
    if (idx === 0) {
      btn.classList.add('active');
      btn.setAttribute('aria-pressed', 'true');
    } else {
      btn.setAttribute('aria-pressed', 'false');
    }
    return btn;
  });
  document.querySelectorAll = (sel) => (sel === '[data-feed-sort]' ? mockChips : []);

  const sandbox = {
    window: windowObj,
    document,
    localStorage: windowObj.localStorage,
    requestAnimationFrame: windowObj.requestAnimationFrame,
    confirm: () => true,
    alert: () => {},
    fetch: async () => ({ ok: false }),
    setTimeout, clearTimeout,
    console, Map, Set, Array, Math, Date, Object, Number, String, Boolean, JSON, RegExp, Uint8Array, Uint32Array,
    encodeURIComponent, parseInt, parseFloat, Promise
  };
  sandbox.globalThis = sandbox;
  runViewerAppInSandbox(sandbox, html);

  const hooks = windowObj.__testHooks;

  await hooks.loadData({
    perfiles: [
      {
        usuario: 'autor_test',
        metricas: { subreddits_activos: ['argentina'] },
        timeline: [
          { tipo: 'post', id: 'p_viral',   subreddit: 'argentina', titulo: 'Post Viral',    score: 500, num_comments: 40, created_utc: 1770000200 },
          { tipo: 'post', id: 'p_neg',     subreddit: 'argentina', titulo: 'Post Negativo', score: -4,  num_comments: 25, created_utc: 1770000300 },
          { tipo: 'post', id: 'p_zero',    subreddit: 'argentina', titulo: 'Post Score 0',  score: 0,   num_comments: 10, created_utc: 1770000400 },
          { tipo: 'post', id: 'p_tie_old', subreddit: 'argentina', titulo: 'Post Empate Viejo', score: 5, num_comments: 10, created_utc: 1770000100 },
          { tipo: 'post', id: 'p_tie_new', subreddit: 'argentina', titulo: 'Post Empate Nuevo', score: 5, num_comments: 10, created_utc: 1770000500 },
          { tipo: 'post', id: 'p_indexed', subreddit: 'argentina', titulo: 'Post Indexado', score: 10,  num_comments: 1,  created_utc: 1770000600 },
          { tipo: 'comentario', id: 'c1', post_id: 'p_indexed', subreddit: 'argentina', created_utc: 1770000610, cuerpo: 'Uno' },
          { tipo: 'comentario', id: 'c2', post_id: 'p_indexed', subreddit: 'argentina', created_utc: 1770000620, cuerpo: 'Dos' },
          { tipo: 'comentario', id: 'c3', post_id: 'p_indexed', subreddit: 'argentina', created_utc: 1770000630, cuerpo: 'Tres' }
        ]
      }
    ]
  }, 'sort_modes.json');

  const extractRenderedTitles = () =>
    elementsById.get('feedItemsList').children.map(card => {
      const m = card.innerHTML.match(/<h4[^>]*>([^<]+)<\/h4>/);
      return m ? m[1] : '';
    });

  // Generar Feed inicial (date_desc)
  elementsById.get('applyFeedBtn').click();
  assert.equal(elementsById.get('feedItemsList').children.length, 6);

  // 3. Clic en chip "Más comentados" (comments_desc)
  const commentsChip = mockChips.find(b => b.dataset.feedSort === 'comments_desc');
  commentsChip.click();
  assert.equal(elementsById.get('feedSortSelect').value, 'comments_desc', 'El select debe sincronizarse al hacer clic en el chip comments_desc');
  assert.equal(commentsChip.classList.contains('active'), true);
  assert.equal(commentsChip.getAttribute('aria-pressed'), 'true');
  assert.equal(mockChips.find(b => b.dataset.feedSort === 'date_desc').getAttribute('aria-pressed'), 'false');
  assert.deepEqual(
    extractRenderedTitles(),
    ['Post Viral', 'Post Negativo', 'Post Empate Nuevo', 'Post Empate Viejo', 'Post Score 0', 'Post Indexado'],
    'comments_desc debe ordenar por cantidad de comentarios desc, desempatando por score desc y fecha desc'
  );

  // Verificar que p_indexed usa los 3 comentarios reales de commentsByPostId (y no num_comments=1)
  const pIndexed = windowObj.RedditFeedViewerAPI.getData().postById.get('p_indexed');
  assert.equal(hooks.getPostCommentCount(pIndexed), 3);

  // 4. Cambiar #feedSortSelect a "Más polémicos" (controversial_desc)
  const feedSortSelect = elementsById.get('feedSortSelect');
  feedSortSelect.value = 'controversial_desc';
  feedSortSelect.dispatch('change');
  const polemicChip = mockChips.find(b => b.dataset.feedSort === 'controversial_desc');
  assert.equal(polemicChip.classList.contains('active'), true, 'El chip controversial_desc debe activarse al cambiar el select');
  assert.equal(polemicChip.getAttribute('aria-pressed'), 'true');
  assert.equal(commentsChip.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(
    extractRenderedTitles(),
    ['Post Score 0', 'Post Negativo', 'Post Empate Nuevo', 'Post Empate Viejo', 'Post Indexado', 'Post Viral'],
    'controversial_desc debe ordenar por comentarios / (|score| + 1) desc, manejando score=0, negativos y desempates'
  );
});

test('Imágenes, GIFs nativos de Giphy y emotes en comentarios: detección URL/Markdown, Offline Estricto, hidratación --lite y render en vistas', async () => {
  const html = fs.readFileSync(path.join(VIEWER_DIR, 'index.html'), 'utf-8');
  const { document, windowObj, elementsById } = createMockDom(html);

  const sandbox = {
    window: windowObj,
    document,
    localStorage: windowObj.localStorage,
    requestAnimationFrame: windowObj.requestAnimationFrame,
    confirm: () => true,
    alert: () => {},
    fetch: async () => ({ ok: false }),
    setTimeout, clearTimeout,
    console, Map, Set, Array, Math, Date, Object, Number, String, Boolean, JSON, RegExp, Uint8Array, Uint32Array,
    encodeURIComponent, parseInt, parseFloat, Promise
  };
  sandbox.globalThis = sandbox;
  runViewerAppInSandbox(sandbox, html);

  const api = windowObj.RedditFeedViewerAPI;
  assert.equal(typeof api.isDirectImageUrl, 'function');
  assert.equal(typeof api.extractCommentImages, 'function');
  assert.equal(typeof api.renderCommentBodyHtml, 'function');

  // 1. Pruebas unitarias de isDirectImageUrl
  const previewUrlEncoded = 'https://preview.redd.it/ffluirj3ycnf1.png?width=420&amp;format=png&amp;auto=webp&amp;s=a1298573b1c1a7a18f99da6a63aafb1a262386d';
  const previewUrlDecoded = 'https://preview.redd.it/ffluirj3ycnf1.png?width=420&format=png&auto=webp&s=a1298573b1c1a7a18f99da6a63aafb1a262386d';
  assert.equal(api.isDirectImageUrl(previewUrlEncoded), true);
  assert.equal(api.isDirectImageUrl('https://preview.redd.it/abc123?width=640&format=pjpg&s=deadbeef'), true);
  assert.equal(api.isDirectImageUrl('https://i.redd.it/xyz987.webp'), true);
  assert.equal(api.isDirectImageUrl('https://i.imgur.com/sample.jpg'), true);
  assert.equal(api.isDirectImageUrl('https://example.com/photo.avif'), true);
  assert.equal(api.isDirectImageUrl('https://i.giphy.com/media/3hBTH8bV4n5RKZXQe6/giphy.gif'), true);
  assert.equal(api.isDirectImageUrl('https://media2.giphy.com/media/s2qXK8wAvkHTO/giphy.gif'), true);
  assert.equal(api.isDirectImageUrl('https://preview.redd.it/clip.gif?format=mp4&s=1234'), false, 'Debe excluir previews format=mp4');
  assert.equal(api.isDirectImageUrl('https://i.imgur.com/clip.gifv'), false, 'Debe excluir .gifv');
  assert.equal(api.isDirectImageUrl('https://v.redd.it/video123'), false, 'Debe excluir v.redd.it');
  assert.equal(api.isDirectImageUrl('javascript:alert(1).png'), false, 'Debe rechazar esquemas no http(s)');
  assert.equal(api.isDirectImageUrl('https://www.reddit.com/r/argentina/comments/abc/'), false);

  // 2. Pruebas unitarias de extractCommentImages (URL suelta, Markdown, deduplicación, Giphy y emotes)
  const onlyImg = api.extractCommentImages(previewUrlEncoded);
  assert.equal(onlyImg.cleanedText, '');
  assert.equal(onlyImg.images.length, 1);
  assert.equal(onlyImg.images[0].url, previewUrlDecoded, 'Debe decodificar &amp; a & en URLs firmadas');

  const mixed = api.extractCommentImages(
    'Mirá ![meme épico](https://i.redd.it/meme1.png) y también [esta captura](https://i.imgur.com/cap2.jpg) o https://i.redd.it/meme1.png.'
  );
  assert.equal(mixed.images.length, 2, 'Debe deduplicar URL repetida');
  assert.equal(mixed.images[0].alt, 'meme épico');
  assert.equal(mixed.images[1].alt, 'esta captura');
  assert.ok(mixed.cleanedText.includes('esta captura'), 'Debe conservar el texto legible de enlaces Markdown');
  assert.ok(!mixed.cleanedText.includes('https://i.redd.it/meme1.png'), 'Debe ocultar la URL cruda de la imagen');

  const giphyConverted = api.extractCommentImages('No hace falta\n\n![gif](giphy|3hBTH8bV4n5RKZXQe6|downsized)');
  assert.equal(giphyConverted.cleanedText, 'No hace falta', 'Debe limpiar el token ![gif](giphy|...) del texto');
  assert.equal(giphyConverted.images.length, 1);
  assert.equal(giphyConverted.images[0].url, 'https://i.giphy.com/media/3hBTH8bV4n5RKZXQe6/giphy.gif');

  const giphyPlainAndShare = api.extractCommentImages(
    'Uno ![gif](giphy|s2qXK8wAvkHTO) y dos https://giphy.com/gifs/reaction-chad-3hBTH8bV4n5RKZXQe6!'
  );
  assert.equal(giphyPlainAndShare.images.length, 2);
  assert.equal(giphyPlainAndShare.images[0].url, 'https://i.giphy.com/media/s2qXK8wAvkHTO/giphy.gif');
  assert.equal(giphyPlainAndShare.images[1].url, 'https://i.giphy.com/media/3hBTH8bV4n5RKZXQe6/giphy.gif');

  const giphyDedupMirror = api.extractCommentImages(
    'No hace falta\n\n![gif](giphy|3hBTH8bV4n5RKZXQe6|downsized)',
    { mediaUrls: ['https://external-preview.redd.it/BP9n1aWQnTynO7QwNDFHw.gif?width=378&s=3cbbb5dd'] }
  );
  assert.equal(giphyDedupMirror.images.length, 1, 'No debe duplicar el espejo external-preview.redd.it del mismo GIF Giphy');
  assert.equal(giphyDedupMirror.images[0].url, 'https://i.giphy.com/media/3hBTH8bV4n5RKZXQe6/giphy.gif');

  const emoteAndMediaId = api.extractCommentImages(
    'Vamos ![img](emote|t5_2xrd1|2974) ![img](1r220hihh2bg1) ![img](emote|free_emotes_pack|upvote)',
    {
      mediaUrls: [
        'https://reddit-econ-prod-assets-permanent.s3.amazonaws.com/asset-manager/t5_2xrd1/2974.png',
        'https://preview.redd.it/1r220hihh2bg1.jpeg?width=750&format=pjpg&auto=webp&s=48024b'
      ]
    }
  );
  assert.equal(emoteAndMediaId.cleanedText, 'Vamos', 'Debe limpiar tokens ![img](emote|...) y ![img](media_id) resueltos');
  assert.equal(emoteAndMediaId.images.length, 3);
  assert.ok(emoteAndMediaId.images[0].url.includes('2974.png'));
  assert.ok(emoteAndMediaId.images[1].url.includes('1r220hihh2bg1.jpeg'));
  assert.ok(emoteAndMediaId.images[2].url.includes('free_emotes_pack/upvote.gif'));

  // 3. Pruebas unitarias de renderCommentBodyHtml (online, compact + truncado >260, offline, XSS)
  const longTextWithImg = `${'A'.repeat(300)} ${previewUrlDecoded}`;
  const htmlCompact = api.renderCommentBodyHtml(longTextWithImg, { maxLength: 260, compact: true, offline: false });
  assert.ok(htmlCompact.includes('comment-media-list--compact'), 'Modo compacto debe aplicar clase --compact');
  assert.ok(htmlCompact.includes('<img src="https://preview.redd.it/ffluirj3ycnf1.png?width=420&amp;format=png&amp;auto=webp&amp;s=a1298573b1c1a7a18f99da6a63aafb1a262386d"'), 'La imagen debe sobrevivir al truncado de 260 caracteres');
  assert.ok(htmlCompact.includes('loading="lazy"'), 'Debe usar loading="lazy"');
  assert.ok(htmlCompact.includes('decoding="async"'), 'Debe usar decoding="async"');
  assert.ok(htmlCompact.includes('referrerpolicy="no-referrer"'), 'Debe usar referrerpolicy="no-referrer"');
  assert.ok(htmlCompact.includes('…'), 'El texto acompañante debe truncarse con elipsis');

  const htmlOffline = api.renderCommentBodyHtml(previewUrlDecoded, { offline: true });
  assert.ok(!htmlOffline.includes('<img '), 'Con Modo Offline Estricto no debe emitir ningún <img>');
  assert.ok(htmlOffline.includes('comment-image-offline'), 'Debe mostrar contenedor offline');
  assert.ok(htmlOffline.includes('Modo Offline Estricto activo'), 'Debe indicar explícitamente Modo Offline Estricto activo');

  const htmlXss = api.renderCommentBodyHtml('<script>alert(1)</script> ![<img onerror=x>](https://i.redd.it/safe.png)', { offline: false });
  assert.ok(!htmlXss.includes('<script>'), 'Debe escapar HTML en el texto del comentario');
  assert.ok(htmlXss.includes('&lt;script&gt;'));

  // 4. Integración DOM: Árbol de comentarios, Timeline de Perfil, hidratación --lite con media_metadata y toggle Offline
  windowObj.fetch = async (reqUrl) => {
    if (String(reqUrl).includes('c_lite_emote')) {
      return {
        ok: true,
        json: async () => ({
          data: [
            {
              id: 'c_lite_emote',
              body: 'Hidratado ![img](emote|t5_2qlht|9988)',
              media_metadata: {
                'emote|t5_2qlht|9988': {
                  status: 'valid',
                  e: 'Image',
                  m: 'image/png',
                  s: { u: 'https://reddit-econ-prod-assets-permanent.s3.amazonaws.com/asset-manager/t5_2qlht/9988.png' }
                }
              }
            }
          ]
        })
      };
    }
    return { ok: false, json: async () => ({}) };
  };
  sandbox.fetch = windowObj.fetch;

  const datasetMedia = {
    perfiles: [
      {
        usuario: 'autor_img',
        metricas: { subreddits_activos: ['argentina'], total_posts: 1, total_comentarios: 2, total_interacciones: 3, score_total: 1055 },
        timeline: [
          {
            tipo: 'post',
            id: 'p_img_1',
            subreddit: 'argentina',
            titulo: 'Post con comentario con imagen y GIF',
            cuerpo: 'Texto del post',
            score: 40,
            num_comments: 2,
            created_utc: 1768400000,
            date_art: '14/01/2026 11:13:20',
            permalink: 'https://www.reddit.com/r/argentina/comments/p_img_1/'
          },
          {
            tipo: 'comentario',
            id: 'c_img_1',
            post_id: 'p_img_1',
            parent_id: 't3_p_img_1',
            subreddit: 'argentina',
            post_titulo: 'Post con comentario con imagen y GIF',
            cuerpo: `Mirá esto ${previewUrlEncoded}\n\n![gif](giphy|3hBTH8bV4n5RKZXQe6|downsized)`,
            media_urls: ['https://external-preview.redd.it/BP9n1aWQnTynO7QwNDFHw.gif?width=378&s=3cbbb5dd'],
            score: 1011,
            created_utc: 1768403600,
            date_art: '14/01/2026 12:13:20',
            permalink: 'https://www.reddit.com/r/argentina/comments/p_img_1/comment/c_img_1/'
          },
          {
            tipo: 'comentario',
            id: 'c_lite_emote',
            post_id: 'p_img_1',
            parent_id: 't3_p_img_1',
            subreddit: 'argentina',
            post_titulo: 'Post con comentario con imagen y GIF',
            lite: true,
            score: 4,
            created_utc: 1768404200,
            date_art: '14/01/2026 12:23:20',
            permalink: 'https://www.reddit.com/r/argentina/comments/p_img_1/comment/c_lite_emote/'
          }
        ]
      }
    ]
  };

  await windowObj.__testHooks.loadData(datasetMedia, 'img_comments.json');
  await api.hydrateLiteComments([datasetMedia.perfiles[0].timeline[2]]);

  // 4a. Árbol de comentarios en el modal
  api.openPostDetail(datasetMedia.perfiles[0].timeline[0]);
  const treeHtml = elementsById.get('dialogCommentTree').children.map(ch => ch.innerHTML).join('\n');
  assert.ok(treeHtml.includes('comment-inline-image'), 'El árbol de comentarios debe renderizar <img>');
  assert.ok(treeHtml.includes('preview.redd.it/ffluirj3ycnf1.png'), 'Debe contener la URL de la imagen en el árbol');
  assert.ok(treeHtml.includes('https://i.giphy.com/media/3hBTH8bV4n5RKZXQe6/giphy.gif'), 'Debe renderizar el GIF Giphy convertido en el árbol');
  assert.ok(!treeHtml.includes('![gif](giphy|'), 'No debe quedar el token crudo ![gif](giphy|...) en el DOM');
  assert.ok(!treeHtml.includes('BP9n1aWQnTynO7QwNDFHw.gif'), 'No debe duplicar el GIF con el espejo external-preview.redd.it');
  assert.ok(treeHtml.includes('t5_2qlht/9988.png'), 'Debe renderizar el emote hidratado en modo --lite');

  // 4b. Timeline del perfil + toggle Offline Estricto en vivo
  api.navigateToUserProfile('autor_img');
  const timelineHtml = elementsById.get('timelineFeed').children.map(ch => ch.innerHTML).join('\n');
  assert.ok(timelineHtml.includes('comment-inline-image'), 'El timeline de perfil debe renderizar <img> en comentarios');

  elementsById.get('offlineToggle').click();
  const timelineOfflineHtml = elementsById.get('timelineFeed').children.map(ch => ch.innerHTML).join('\n');
  assert.ok(!timelineOfflineHtml.includes('<img '), 'Al activar Offline ON no debe haber <img> en el timeline de perfil');
  assert.ok(timelineOfflineHtml.includes('Modo Offline Estricto activo'), 'Al activar Offline ON debe mostrar el placeholder offline');
});
