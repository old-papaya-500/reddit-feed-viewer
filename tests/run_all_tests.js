#!/usr/bin/env node
// run_all_tests.js - Runner unificado de pruebas automatizadas (Node.js puro, cero dependencias)
// Uso:
//   node tests/run_all_tests.js                     -> ejecuta toda la suite
//   node tests/run_all_tests.js --changed           -> ejecuta solo suites afectadas por cambios locales/rama
//   node tests/run_all_tests.js --changed --base X  -> compara contra ref/SHA X (usado en CI)
const path = require('path');
const { spawnSync } = require('child_process');

const RELEASE_DIR = path.resolve(__dirname, '..');

const ALL_SUITES = [
  'test_pipeline.js',
  'test_buscar.js',
  'test_scrapear_comentarios.js',
  'test_descargar_media.js',
  'test_viewer_dom.js',
  'test_activity_engine.js'
];

function parseRunnerArgs(argv) {
  const opts = { changed: false, base: null, listOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--changed') opts.changed = true;
    else if (a === '--list-only') opts.listOnly = true;
    else if (a === '--base' && argv[i + 1]) {
      opts.base = argv[++i];
    }
  }
  return opts;
}

function runGit(args) {
  const res = spawnSync('git', args, { cwd: RELEASE_DIR, encoding: 'utf-8' });
  if (res.status !== 0) return null;
  return res.stdout.trim();
}

function getChangedFiles(baseRef) {
  const files = new Set();

  // 1. Cambios no commiteados / untracked en working tree
  const statusOut = runGit(['status', '--porcelain']);
  if (statusOut === null) return null;
  for (const line of statusOut.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let filePart = line.slice(3).trim();
    if (filePart.includes(' -> ')) {
      filePart = filePart.split(' -> ').pop().trim();
    }
    filePart = filePart.replace(/^"|"$/g, '').replace(/\\/g, '/');
    if (filePart) files.add(filePart);
  }

  // 2. Cambios commiteados contra --base o contra rama base pública
  let diffBase = baseRef;
  if (diffBase && /^0+$/.test(diffBase)) {
    return null; // primer push / SHA nulo en GitHub Actions -> correr suite completa por seguridad
  }
  if (!diffBase) {
    const currentBranch = runGit(['rev-parse', '--abbrev-ref', 'HEAD']);
    if (currentBranch && currentBranch !== 'public' && currentBranch !== 'main') {
      if (runGit(['rev-parse', '--verify', 'public']) !== null) {
        diffBase = 'public';
      } else if (runGit(['rev-parse', '--verify', 'main']) !== null) {
        diffBase = 'main';
      }
    }
  }

  if (diffBase) {
    const diffOut = runGit(['diff', '--name-only', `${diffBase}...HEAD`])
      ?? runGit(['diff', '--name-only', `${diffBase}..HEAD`]);
    if (diffOut === null) return null;
    for (const line of diffOut.split(/\r?\n/)) {
      const clean = line.trim().replace(/\\/g, '/');
      if (clean) files.add(clean);
    }
  }

  return Array.from(files);
}

function selectSuitesForFiles(changedFiles) {
  const selected = new Set();

  for (const raw of changedFiles) {
    const f = raw.replace(/^\.\//, '');

    // Infraestructura compartida o fixtures -> correr toda la suite
    if (
      f === 'tests/run_all_tests.js' ||
      f.startsWith('tests/helpers/') ||
      f.startsWith('tests/fixtures/') ||
      f === '.github/workflows/ci.yml'
    ) {
      return [...ALL_SUITES];
    }

    if (f === 'buscar.js' || f === 'tests/test_buscar.js') {
      selected.add('test_buscar.js');
      selected.add('test_pipeline.js');
    } else if (f === 'scrapear_comentarios.js' || f === 'tests/test_scrapear_comentarios.js') {
      selected.add('test_scrapear_comentarios.js');
      selected.add('test_pipeline.js');
    } else if (
      f === 'descargar_media_post.js' ||
      f === 'descargar_media_comments.js' ||
      f === 'descargar_contenido.js' ||
      f === 'tests/test_descargar_media.js'
    ) {
      selected.add('test_descargar_media.js');
      selected.add('test_pipeline.js');
    } else if (
      f === 'consolidar_perfiles.js' ||
      f === 'validar_json.js' ||
      f === 'tests/test_pipeline.js'
    ) {
      selected.add('test_pipeline.js');
    } else if (f === 'viewer/activity.js' || f === 'tests/test_activity_engine.js') {
      selected.add('test_activity_engine.js');
      selected.add('test_viewer_dom.js');
      selected.add('test_pipeline.js');
    } else if (f.startsWith('viewer/') || f === 'tests/test_viewer_dom.js') {
      selected.add('test_viewer_dom.js');
      selected.add('test_activity_engine.js');
      selected.add('test_pipeline.js');
    } else if (f.endsWith('.js')) {
      // Cualquier otro archivo .js nuevo -> validar sintaxis y pipeline
      selected.add('test_pipeline.js');
    }
  }

  return ALL_SUITES.filter(s => selected.has(s));
}

function main() {
  const opts = parseRunnerArgs(process.argv.slice(2));
  let suitesToRun = [...ALL_SUITES];

  console.log('========================================================');
  console.log('   Reddit Feed Viewer — Pruebas Automatizadas (Node)    ');
  console.log('========================================================\n');

  if (opts.changed) {
    const changedFiles = getChangedFiles(opts.base);
    if (changedFiles === null) {
      console.log('[Modo --changed]: No se pudo consultar git; ejecutando suite completa por seguridad.\n');
    } else {
      suitesToRun = selectSuitesForFiles(changedFiles);
      console.log(`[Modo --changed]: ${changedFiles.length} archivo(s) modificado(s) detectado(s).`);
      if (suitesToRun.length === 0) {
        console.log('[Sin cambios relevantes en código/tests]: Se omite la ejecución de pruebas.\n');
        process.exit(0);
      }
      console.log(`[Suites seleccionadas (${suitesToRun.length}/${ALL_SUITES.length})]: ${suitesToRun.join(', ')}\n`);
    }
  }

  if (opts.listOnly) {
    console.log(suitesToRun.join('\n'));
    process.exit(0);
  }

  const testFiles = suitesToRun.map(name => path.join(__dirname, name));
  const isolationArgs = process.allowedNodeEnvironmentFlags.has('--test-isolation')
    ? ['--test-isolation=none']
    : [];

  const res = spawnSync(process.execPath, ['--test', ...isolationArgs, ...testFiles], {
    stdio: 'inherit'
  });

  if (res.status === 0 && suitesToRun.includes('test_viewer_dom.js')) {
    console.log('\n[QA Visual] Nota: test_viewer_dom.js valida JS e IDs DOM, pero no CSS ni layout.');
    console.log('Ante cambios visuales en viewer/, verificá viewer/index.html en navegador con tests/fixtures/mini_perfiles.json antes de commitear.');
  }

  process.exit(res.status === null ? 1 : res.status);
}

module.exports = { ALL_SUITES, getChangedFiles, selectSuitesForFiles };

if (require.main === module) {
  main();
}
