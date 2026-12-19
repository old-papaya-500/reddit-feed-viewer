const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const consolidar = require('../consolidar_perfiles.js');
const validador = require('../validar_json.js');
const runner = require('./run_all_tests.js');
const { runScript, withTempDir } = require('./helpers/cli_test_utils.js');

const RELEASE_DIR = path.resolve(__dirname, '..');
const FIXTURES_DIR = path.join(__dirname, 'fixtures');

function collectJsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['node_modules', '.git', 'resultados', 'tests'].includes(entry.name)) continue;
      out.push(...collectJsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      out.push(full);
    }
  }
  return out;
}

test('Sintaxis válida (node --check) en todos los scripts .js de la suite y viewer/', () => {
  const jsFiles = collectJsFiles(RELEASE_DIR);
  assert.ok(jsFiles.length >= 9, `Se esperaban al menos 9 archivos .js, encontrados: ${jsFiles.length}`);
  for (const file of jsFiles) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  }
});

test('Consolidación end-to-end (consolidar_perfiles.js + validar_json.js) sobre mini-fixtures', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reddit-feed-viewer-test-'));
  const outJson = path.join(tmpDir, 'perfiles_test.json');
  const outCsv = path.join(tmpDir, 'perfiles_test_ranking.csv');

  try {
    const inputs = [
      path.join(FIXTURES_DIR, 'mini_posts.json'),
      path.join(FIXTURES_DIR, 'mini_comentarios.json'),
      path.join(FIXTURES_DIR, 'mini_master.json'),
      path.join(FIXTURES_DIR, 'mini_media_comments.json')
    ].join(',');

    execFileSync(process.execPath, [
      path.join(RELEASE_DIR, 'consolidar_perfiles.js'),
      '--input', inputs,
      '--out', outJson
    ], { stdio: 'pipe' });

    assert.ok(fs.existsSync(outJson), 'Debe generar el JSON consolidado');
    assert.ok(fs.existsSync(outCsv), 'Debe generar el CSV resumen');

    // Validar integridad con validar_json.js
    const valOut = execFileSync(process.execPath, [
      path.join(RELEASE_DIR, 'validar_json.js'),
      outJson
    ], { encoding: 'utf-8' });
    assert.match(valOut, /100% VÁLIDA E ÍNTEGRA/, 'validar_json.js debe certificar el JSON como válido');

    const data = JSON.parse(fs.readFileSync(outJson, 'utf-8'));
    assert.equal(data.metadata.posts_totales_indexados, 6);
    assert.equal(data.metadata.comentarios_totales_indexados, 21);
    assert.equal(data.metadata.usuarios_identificados, 8, 'Solo usuarios reales deben contar en usuarios_identificados');

    // Verificar bloque anónimo [deleted] preservado pero fuera del CSV
    const anonEntry = data.perfiles.find(p => p.es_anonimo === true);
    assert.ok(anonEntry, 'Debe existir bloque es_anonimo para posts/comentarios [deleted]');
    assert.equal(anonEntry.metricas.total_posts, 1);
    assert.equal(anonEntry.metricas.total_comentarios, 1);

    const csvText = fs.readFileSync(outCsv, 'utf-8');
    assert.equal(csvText.includes('[deleted]'), false, '[deleted] nunca debe aparecer en el CSV');

    // Verificar fusión de master.json (p002) y media_comments.json (c009)
    const bob = data.perfiles.find(p => p.es_anonimo !== true && p.usuario === 'bob');
    const p002 = bob.timeline.find(t => t.id === 'p002');
    assert.equal(p002.post_type, 'image');
    assert.equal(p002.media_files[0].local_path, 'resultados/mini_dataset/media/imagenes/p002_atardecer.jpg');

    const alice = data.perfiles.find(p => p.es_anonimo !== true && p.usuario === 'alice');
    const c009 = alice.timeline.find(t => t.id === 'c009');
    assert.equal(c009.media_files[0].local_path, 'resultados/mini_dataset/media/comentarios/p002_c009_1.jpg');

    // Verificar preservación de comentario modo ligero (--lite)
    const carol = data.perfiles.find(p => p.es_anonimo !== true && p.usuario === 'carol');
    const c014 = carol.timeline.find(t => t.id === 'c014');
    assert.equal(c014.lite, true, 'Comentario --lite debe conservar lite: true');
    assert.equal(c014.cuerpo, undefined, 'Comentario --lite no debe guardar cuerpo vacío');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('consolidar_perfiles.js (unit): extractSubreddit y hashBucket determinístico', () => {
  assert.equal(consolidar.extractSubreddit({ subreddit: 'r/argentina' }), 'argentina');
  assert.equal(consolidar.extractSubreddit({ permalink: 'https://www.reddit.com/r/dankgentina/comments/abc/x/' }), 'dankgentina');
  assert.equal(consolidar.extractSubreddit({}, 'resultados/merval_2026_01.json'), 'merval');

  const b1 = consolidar.hashBucket('alice', 32);
  const b2 = consolidar.hashBucket('alice', 32);
  assert.equal(b1, b2);
  assert.ok(b1 >= 0 && b1 < 32);
});

test('consolidar_perfiles.js (bordes): filtros --min, --desde/--hasta, deduplicación y archivos inválidos', async () => {
  await withTempDir('test-consolidar-edges-', async (tmpDir) => {
    const dupComments = path.join(tmpDir, 'dup_comentarios.json');
    const nonArray = path.join(tmpDir, 'objeto.json');
    const outFiltered = path.join(tmpDir, 'filtrado.json');

    // Duplicar un comentario ya presente en mini_comentarios.json
    const miniComm = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, 'mini_comentarios.json'), 'utf-8'));
    fs.writeFileSync(dupComments, JSON.stringify([miniComm[0]]), 'utf-8');
    fs.writeFileSync(nonArray, '{"no": "soy_array"}', 'utf-8');

    const res = await runScript('consolidar_perfiles.js', [
      '--input', [
        path.join(FIXTURES_DIR, 'mini_posts.json'),
        path.join(FIXTURES_DIR, 'mini_comentarios.json'),
        dupComments,
        nonArray
      ].join(','),
      '--min', '4',
      '--out', outFiltered
    ], { cwd: tmpDir });

    assert.equal(res.code, 0, `STDERR: ${res.stderr}`);
    assert.match(res.stderr + res.stdout, /no es un arreglo JSON/i);

    const data = JSON.parse(fs.readFileSync(outFiltered, 'utf-8'));
    // Comentarios deduplicados siguen siendo 21
    assert.equal(data.metadata.comentarios_totales_indexados, 21);
    // Todos los perfiles reales incluidos tienen >= 4 interacciones
    const realProfiles = data.perfiles.filter(p => !p.es_anonimo);
    assert.ok(realProfiles.length > 0);
    assert.ok(realProfiles.every(p => p.metricas.total_interacciones >= 4));

    // Filtro temporal fuera de rango -> 0 usuarios reales
    const outEmpty = path.join(tmpDir, 'vacio_fecha.json');
    const resDate = await runScript('consolidar_perfiles.js', [
      '--input', path.join(FIXTURES_DIR, 'mini_posts.json'),
      '--desde', '2020-01-01',
      '--hasta', '2020-01-31',
      '--out', outEmpty
    ], { cwd: tmpDir });
    assert.equal(resDate.code, 0);
    const emptyData = JSON.parse(fs.readFileSync(outEmpty, 'utf-8'));
    assert.equal(emptyData.metadata.usuarios_identificados, 0);

    // --help
    const helpRes = await runScript('consolidar_perfiles.js', ['--help']);
    assert.equal(helpRes.code, 0);
    assert.match(helpRes.stdout, /Uso de consolidar_perfiles\.js/);
  });
});

test('consolidar_perfiles.js (interactivo): autodescubre JSON y consolida en resultados/consolidados/ por stdin', async () => {
  await withTempDir('test-consolidar-int-', async (tmpDir) => {
    fs.copyFileSync(path.join(FIXTURES_DIR, 'mini_posts.json'), path.join(tmpDir, 'mini_posts.json'));

    const res = await runScript('consolidar_perfiles.js', [], {
      cwd: tmpDir,
      stdinLines: ['1', 'N']
    });
    assert.equal(res.code, 0, `STDERR: ${res.stderr}`);

    const consRoot = path.join(tmpDir, 'resultados', 'consolidados');
    const dirs = fs.readdirSync(consRoot);
    assert.equal(dirs.length, 1);
    const outJson = path.join(consRoot, dirs[0], 'perfiles_usuarios.json');
    assert.ok(fs.existsSync(outJson));
    const parsed = JSON.parse(fs.readFileSync(outJson, 'utf-8'));
    assert.equal(parsed.metadata.posts_totales_indexados, 6);
  });
});

test('validar_json.js (CLI feliz, bordes y modo interactivo): --help, válido, vacío, truncado, desbalanceado y sintaxis rota', async () => {
  const helpRes = await runScript('validar_json.js', ['--help']);
  assert.equal(helpRes.code, 0);
  assert.match(helpRes.stdout, /Uso de validar_json\.js/);

  // Unit check sobre parseArgs
  assert.equal(typeof validador.validateLargeJsonStream, 'function');

  await withTempDir('test-validar-json-', async (tmpDir) => {
    const validArray = path.join(tmpDir, 'valido.json');
    const emptyFile = path.join(tmpDir, 'vacio.json');
    const truncated = path.join(tmpDir, 'truncado.json');
    const badRecord = path.join(tmpDir, 'malformado.json');
    const mismatch = path.join(tmpDir, 'desbalance.json');

    fs.writeFileSync(validArray, JSON.stringify([{ id: '1', text: 'ok } ] "' }, { id: '2' }]), 'utf-8');
    fs.writeFileSync(emptyFile, '', 'utf-8');
    fs.writeFileSync(truncated, '[{"id":"1","text":"sin cerrar', 'utf-8');
    fs.writeFileSync(badRecord, '[{"id": 1, broken}]', 'utf-8');
    fs.writeFileSync(mismatch, '[{"id": 1]]', 'utf-8');

    const okRes = await runScript('validar_json.js', ['--input', validArray]);
    assert.equal(okRes.code, 0);
    assert.match(okRes.stdout, /100% VÁLIDA E ÍNTEGRA/);

    const missRes = await runScript('validar_json.js', [path.join(tmpDir, 'no_existe.json')]);
    assert.equal(missRes.code, 1);

    const empRes = await runScript('validar_json.js', [emptyFile]);
    assert.equal(empRes.code, 1);

    const truncRes = await runScript('validar_json.js', [truncated]);
    assert.equal(truncRes.code, 1, 'JSON truncado debe salir con exit code 1');
    assert.match(truncRes.stdout, /ARCHIVO TRUNCADO|ARCHIVO INCOMPLETO/);

    const badRes = await runScript('validar_json.js', [badRecord]);
    assert.equal(badRes.code, 1, 'JSON con registro malformado debe salir con exit code 1');
    assert.match(badRes.stdout, /ERRORES DE SINTAXIS/);

    const misRes = await runScript('validar_json.js', [mismatch]);
    assert.equal(misRes.code, 1, 'JSON con desbalance de llaves/corchetes debe salir con exit code 1');
    assert.match(misRes.stdout, /Desbalance/);

    // Modo interactivo (autodescubre archivos en subcarpeta dedicada con solo 1 JSON válido)
    const intDir = path.join(tmpDir, 'solo_valido');
    fs.mkdirSync(intDir);
    fs.copyFileSync(validArray, path.join(intDir, 'valido.json'));
    const intRes = await runScript('validar_json.js', [], {
      cwd: intDir,
      stdinLines: ['1']
    });
    assert.equal(intRes.code, 0, `STDERR: ${intRes.stderr}`);
    assert.match(intRes.stdout, /100% VÁLIDA E ÍNTEGRA/);
  });
});

test('run_all_tests.js (unit): selección de suites según archivos modificados (--changed) y fallback de SHA nulo', async () => {
  assert.deepEqual(runner.selectSuitesForFiles(['README.md', 'README.en.md', 'CHANGELOG.md', 'Documentation/GUIA_FEED.md']), []);
  assert.deepEqual(runner.selectSuitesForFiles(['buscar.js']), ['test_pipeline.js', 'test_buscar.js']);
  assert.deepEqual(runner.selectSuitesForFiles(['descargar_contenido.js']), ['test_pipeline.js', 'test_descargar_media.js']);
  assert.deepEqual(
    runner.selectSuitesForFiles(['viewer/styles/base.css']),
    ['test_pipeline.js', 'test_viewer_dom.js', 'test_activity_engine.js']
  );
  assert.deepEqual(
    runner.selectSuitesForFiles(['viewer/activity.js']),
    ['test_pipeline.js', 'test_viewer_dom.js', 'test_activity_engine.js']
  );
  assert.deepEqual(runner.selectSuitesForFiles(['tests/helpers/cli_test_utils.js']), runner.ALL_SUITES);

  // SHA nulo (primer push en GitHub Actions) debe retornar null para disparar corrida completa por seguridad
  assert.equal(runner.getChangedFiles('0000000000000000000000000000000000000000'), null);
  const resZeroSha = await runScript(path.join('tests', 'run_all_tests.js'), [
    '--changed',
    '--base',
    '0000000000000000000000000000000000000000',
    '--list-only'
  ]);
  assert.equal(resZeroSha.code, 0, `STDERR: ${resZeroSha.stderr}`);
  for (const suite of runner.ALL_SUITES) {
    assert.ok(resZeroSha.stdout.includes(suite), `Debe listar ${suite} ante SHA nulo`);
  }
});
