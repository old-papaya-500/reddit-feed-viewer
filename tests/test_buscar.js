const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const buscar = require('../buscar.js');
const {
  startMockServer,
  sendJson,
  runScript,
  withTempDir
} = require('./helpers/cli_test_utils.js');

test('buscar.js (unit): parseArtToUnix, isValidDateStr, normalizeText y normalizeShardMode', () => {
  // 2026-01-01 00:00:00 ART (UTC-3) == 2026-01-01 03:00:00 UTC
  assert.equal(buscar.parseArtToUnix('2026-01-01', false), Date.UTC(2026, 0, 1, 3, 0, 0) / 1000);
  // 2026-01-01 23:59:59 ART == 2026-01-02 02:59:59 UTC
  assert.equal(buscar.parseArtToUnix('2026-01-01', true), Date.UTC(2026, 0, 2, 2, 59, 59) / 1000);
  // Año bisiesto febrero 2024
  assert.equal(buscar.parseArtToUnix('2024-02', true), Date.UTC(2024, 2, 1, 2, 59, 59) / 1000);

  assert.equal(buscar.isValidDateStr('2024-02-29'), true);
  assert.equal(buscar.isValidDateStr('2025-02-29'), false);
  assert.equal(buscar.isValidDateStr('2026-13-01'), false);
  assert.equal(buscar.isValidDateStr('2004-12-31'), false);

  assert.equal(buscar.normalizeText('Política Económica'), 'politica economica');
  assert.equal(buscar.normalizeShardMode('DÍA'), 'dia');
  assert.equal(buscar.normalizeShardMode('semana'), 'semana');
  assert.equal(buscar.normalizeShardMode('trimestre'), null);

  assert.equal(buscar.escapeCsv('hola "mundo"'), '"hola ""mundo"""');
  assert.equal(buscar.escapeCsv(null), '""');
});

test('buscar.js (unit): buildTimeShards genera particiones exactas por dia, semana y mes', () => {
  const start = buscar.parseArtToUnix('2026-01-01', false);
  const end3d = buscar.parseArtToUnix('2026-01-03', true);
  const daily = buscar.buildTimeShards(start, end3d, 'dia');
  assert.equal(daily.length, 3);
  assert.equal(daily[0].label, '2026-01-01');
  assert.equal(daily[2].label, '2026-01-03');
  assert.equal(daily[0].endUnix + 1, daily[1].startUnix);

  const end10d = buscar.parseArtToUnix('2026-01-10', true);
  const weekly = buscar.buildTimeShards(start, end10d, 'semana');
  assert.equal(weekly.length, 2);

  const end2m = buscar.parseArtToUnix('2026-02-28', true);
  const monthly = buscar.buildTimeShards(start, end2m, 'mes');
  assert.equal(monthly.length, 2);
  assert.equal(monthly[0].label, '2026-01');
  assert.equal(monthly[1].label, '2026-02');
});

test('buscar.js (CLI feliz): descarga shards, filtra por flair, deduplica y genera JSON/CSV/MD', async () => {
  const day1Ts = buscar.parseArtToUnix('2026-01-01', false) + 3600;
  const day2Ts = buscar.parseArtToUnix('2026-01-02', false) + 3600;

  const server = await startMockServer((targetUrl, _req, res) => {
    const u = new URL(targetUrl);
    const after = Number(u.searchParams.get('after'));
    if (after < day1Ts) {
      return sendJson(res, 200, {
        data: [
          {
            id: 'p1',
            title: 'Debate político | enero',
            author: 'alice',
            created_utc: day1Ts,
            link_flair_text: 'Política',
            score: 42,
            num_comments: 5,
            permalink: '/r/argentina/comments/p1/debate/',
            url: 'https://www.reddit.com/r/argentina/comments/p1/debate/',
            selftext: 'Texto inicial'
          },
          {
            id: 'p1', // duplicado intencional
            title: 'Debate político | enero',
            author: 'alice',
            created_utc: day1Ts,
            link_flair_text: 'Política',
            score: 42,
            num_comments: 5,
            permalink: '/r/argentina/comments/p1/debate/',
            url: 'https://www.reddit.com/r/argentina/comments/p1/debate/',
            selftext: 'Texto inicial'
          },
          {
            id: 'p_ignored',
            title: 'Partido de fútbol',
            author: 'bob',
            created_utc: day1Ts + 100,
            link_flair_text: 'Deportes',
            score: 10,
            num_comments: 1,
            permalink: '/r/argentina/comments/p_ignored/futbol/',
            url: 'https://www.reddit.com/r/argentina/comments/p_ignored/futbol/',
            selftext: ''
          }
        ]
      });
    }
    return sendJson(res, 200, {
      data: [
        {
          id: 'p2',
          title: 'Medidas económicas',
          author: 'carol',
          created_utc: day2Ts,
          link_flair_text: 'Politica Nacional',
          score: 18,
          num_comments: 2,
          permalink: '/r/argentina/comments/p2/medidas/',
          url: 'https://www.reddit.com/r/argentina/comments/p2/medidas/',
          selftext: 'Detalle'
        }
      ]
    });
  });

  try {
    await withTempDir('test-buscar-happy-', async (tmpDir) => {
      const res = await runScript(
        'buscar.js',
        ['--sub', 'argentina', '--desde', '2026-01-01', '--hasta', '2026-01-02', '--shard', 'dia', '-c', '2', '--flair', 'política'],
        { cwd: tmpDir, proxyUrl: server.proxyUrl }
      );
      assert.equal(res.code, 0, `STDERR: ${res.stderr}\nSTDOUT: ${res.stdout}`);

      const resDir = path.join(tmpDir, 'resultados');
      const runFolders = fs.readdirSync(resDir);
      assert.equal(runFolders.length, 1);

      const runDir = path.join(resDir, runFolders[0]);
      assert.equal(fs.existsSync(path.join(runDir, '.shards')), false, 'Debe limpiar .shards al terminar');

      const files = fs.readdirSync(runDir);
      const jsonFile = files.find(f => f.endsWith('.json'));
      const csvFile = files.find(f => f.endsWith('.csv'));
      const mdFile = files.find(f => f.endsWith('.md'));
      assert.ok(jsonFile && csvFile && mdFile, `Deben existir JSON, CSV y MD. Encontrados: ${files.join(', ')}`);

      const posts = JSON.parse(fs.readFileSync(path.join(runDir, jsonFile), 'utf-8'));
      assert.deepEqual(posts.map(p => p.id), ['p1', 'p2']);
      assert.equal(posts[0].selftext, 'Texto inicial');

      const mdContent = fs.readFileSync(path.join(runDir, mdFile), 'utf-8');
      assert.match(mdContent, /Debate político \\\| enero/, 'Debe escapar pipes en la tabla Markdown');
    });
  } finally {
    await server.close();
  }
});

test('buscar.js (borde): reintento ante HTTP 429 y reanudación desde --resume', async () => {
  const day1Ts = buscar.parseArtToUnix('2026-01-01', false) + 600;
  const day2Ts = buscar.parseArtToUnix('2026-01-02', false) + 600;

  const server = await startMockServer((targetUrl, _req, res, { attempt }) => {
    if (attempt === 1) {
      return sendJson(res, 429, { error: 'Too Many Requests' });
    }
    return sendJson(res, 200, {
      data: [{
        id: 'p_day2',
        title: 'Post del día 2 tras 429',
        author: 'dave',
        created_utc: day2Ts,
        link_flair_text: 'General',
        score: 7,
        num_comments: 0,
        permalink: '/r/argentina/comments/p_day2/test/',
        url: 'https://www.reddit.com/r/argentina/comments/p_day2/test/',
        selftext: ''
      }]
    });
  });

  try {
    await withTempDir('test-buscar-resume-', async (tmpDir) => {
      const runDir = path.join(tmpDir, 'resultados', 'argentina_resume_test');
      const shardsDir = path.join(runDir, '.shards');
      fs.mkdirSync(shardsDir, { recursive: true });

      const startUnix = buscar.parseArtToUnix('2026-01-01', false);
      const endUnix = buscar.parseArtToUnix('2026-01-02', true);
      const shards = buscar.buildTimeShards(startUnix, endUnix, 'dia');

      fs.writeFileSync(path.join(shardsDir, '_run_meta.json'), JSON.stringify({
        subreddit: 'argentina',
        startUnix,
        endUnix,
        flairFilter: '',
        shardMode: 'dia',
        outputBase: 'argentina_2026-01-01_a_2026-01-02',
        skipMd: true
      }), 'utf-8');

      // Pre-sembrar shard 1 como ya completado
      fs.writeFileSync(path.join(shardsDir, `${shards[0].id}.json`), JSON.stringify([{
        id: 'p_day1',
        title: 'Post ya guardado',
        author: 'alice',
        created_utc: day1Ts,
        date_art: '01/01/2026, 00:10',
        flair: 'General',
        score: 3,
        num_comments: 0,
        permalink: 'https://www.reddit.com/r/argentina/comments/p_day1/prev/',
        url: 'https://www.reddit.com/r/argentina/comments/p_day1/prev/',
        selftext: ''
      }]), 'utf-8');

      const res = await runScript(
        'buscar.js',
        ['--resume', runDir, '-c', '1'],
        { cwd: tmpDir, proxyUrl: server.proxyUrl }
      );
      assert.equal(res.code, 0, `STDERR: ${res.stderr}`);
      assert.equal(server.requests.length, 2, 'Solo debe consultar shard 2 (intento 429 + reintento 200)');

      const merged = JSON.parse(fs.readFileSync(path.join(runDir, 'argentina_2026-01-01_a_2026-01-02.json'), 'utf-8'));
      assert.deepEqual(merged.map(p => p.id), ['p_day1', 'p_day2']);
      assert.equal(fs.existsSync(path.join(runDir, 'argentina_2026-01-01_a_2026-01-02.md')), false, 'skipMd=true debe omitir .md');
    });
  } finally {
    await server.close();
  }
});

test('buscar.js (borde): validación de flags inválidos y --help', async () => {
  const helpRes = await runScript('buscar.js', ['--help']);
  assert.equal(helpRes.code, 0);
  assert.match(helpRes.stdout, /Uso de buscar\.js/);

  const badRange = await runScript('buscar.js', ['--sub', 'argentina', '--desde', '2026-02-01', '--hasta', '2026-01-01']);
  assert.equal(badRange.code, 1);
  assert.match(badRange.stderr, /no puede ser anterior/i);

  const badSub = await runScript('buscar.js', ['--sub', 'arg$ntina!', '--mes', '1', '--anio', '2026']);
  assert.equal(badSub.code, 1);
  assert.match(badSub.stderr, /subreddit inválido/i);

  const badResume = await runScript('buscar.js', ['--resume', 'carpeta_que_no_existe_12345']);
  assert.equal(badResume.code, 1);
  assert.match(badResume.stderr, /No se encontró metadata/i);
});

test('buscar.js (interactivo): flujo por stdin con reintento ante fecha inválida y --no-md', async () => {
  const dayTs = buscar.parseArtToUnix('2026-01-01', false) + 1200;
  const server = await startMockServer((_url, _req, res) => {
    return sendJson(res, 200, {
      data: [{
        id: 'p_int',
        title: 'Post interactivo',
        author: 'eve',
        created_utc: dayTs,
        link_flair_text: 'Cultura',
        score: 9,
        num_comments: 1,
        permalink: '/r/argentina/comments/p_int/post/',
        url: 'https://www.reddit.com/r/argentina/comments/p_int/post/',
        selftext: ''
      }]
    });
  });

  try {
    await withTempDir('test-buscar-interactive-', async (tmpDir) => {
      const res = await runScript('buscar.js', [], {
        cwd: tmpDir,
        proxyUrl: server.proxyUrl,
        stdinLines: [
          'r/argentina',
          'fecha-invalida', // fuerza re-prompt de validación
          '2026-01-01',
          '2026-01-01',
          'dia',
          '1',
          '',
          'S' // omitir .md
        ]
      });
      assert.equal(res.code, 0, `STDERR: ${res.stderr}\nSTDOUT: ${res.stdout}`);
      assert.match(res.stdout, /Valor inválido/);

      const runFolders = fs.readdirSync(path.join(tmpDir, 'resultados'));
      assert.equal(runFolders.length, 1);
      const runDir = path.join(tmpDir, 'resultados', runFolders[0]);
      const files = fs.readdirSync(runDir);
      assert.ok(files.some(f => f.endsWith('.json')));
      assert.ok(files.some(f => f.endsWith('.csv')));
      assert.equal(files.some(f => f.endsWith('.md')), false);
    });
  } finally {
    await server.close();
  }
});

test('buscar.js (unit): extractErrorReason, isPermanent422 y parseRetryAfterSeconds', () => {
  assert.equal(buscar.extractErrorReason('{"error":"Invalid parameter: limit must be <= 100"}'), 'Invalid parameter: limit must be <= 100');
  assert.equal(buscar.extractErrorReason('{"message":"Statement timeout"}'), 'Statement timeout');
  assert.equal(buscar.extractErrorReason('{"detail":"Server overloaded"}'), 'Server overloaded');
  assert.equal(buscar.extractErrorReason('   Texto plano\ncon   espacios   '), 'Texto plano con espacios');
  assert.equal(buscar.extractErrorReason(''), '');
  assert.equal(buscar.extractErrorReason('a'.repeat(250), 20).length, 20);

  assert.equal(buscar.isPermanent422('Invalid parameter: before must be greater than after'), true);
  assert.equal(buscar.isPermanent422('Validation error: limit out of range'), true);
  assert.equal(buscar.isPermanent422('canceling statement due to statement timeout'), false);
  assert.equal(buscar.isPermanent422('Server temporarily overloaded, try again later'), false);
  assert.equal(buscar.isPermanent422(''), false);

  assert.equal(buscar.parseRetryAfterSeconds('15'), 15);
  assert.equal(buscar.parseRetryAfterSeconds('300', 120), 120);
  assert.equal(buscar.parseRetryAfterSeconds('0'), null);
  assert.equal(buscar.parseRetryAfterSeconds('invalido'), null);
  const futureDate = new Date(Date.now() + 25000).toUTCString();
  const parsedFuture = buscar.parseRetryAfterSeconds(futureDate);
  assert.ok(parsedFuture >= 20 && parsedFuture <= 30, `Esperado ~25s, recibido: ${parsedFuture}`);
});

test('buscar.js (borde): HTTP 422 transitorio reintenta respetando Retry-After y muestra motivo + shard', async () => {
  const dayTs = buscar.parseArtToUnix('2026-05-01', false) + 600;

  const server = await startMockServer((_url, _req, res, { attempt }) => {
    if (attempt === 1) {
      res.writeHead(422, {
        'Content-Type': 'application/json',
        'Retry-After': '12'
      });
      res.end(JSON.stringify({ error: 'Database statement timeout, try again' }));
      return;
    }
    return sendJson(res, 200, {
      data: [{
        id: 'p_422_ok',
        title: 'Post recuperado tras 422 transitorio',
        author: 'frank',
        created_utc: dayTs,
        link_flair_text: 'General',
        score: 5,
        num_comments: 0,
        permalink: '/r/argentina/comments/p_422_ok/test/',
        url: 'https://www.reddit.com/r/argentina/comments/p_422_ok/test/',
        selftext: ''
      }]
    });
  });

  try {
    await withTempDir('test-buscar-422-transient-', async (tmpDir) => {
      const res = await runScript(
        'buscar.js',
        ['--sub', 'argentina', '--desde', '2026-05-01', '--hasta', '2026-05-01', '--shard', 'dia', '-c', '1', '--no-md'],
        { cwd: tmpDir, proxyUrl: server.proxyUrl }
      );
      assert.equal(res.code, 0, `STDERR: ${res.stderr}\nSTDOUT: ${res.stdout}`);
      assert.equal(server.requests.length, 2, 'Debe reintentar ante 422 transitorio');
      assert.match(res.stderr, /\[2026-05-01\]\[HTTP 422\] Enfriando 12s \(Retry-After\)/);
      assert.match(res.stderr, /Database statement timeout, try again/);

      const runFolders = fs.readdirSync(path.join(tmpDir, 'resultados'));
      const runDir = path.join(tmpDir, 'resultados', runFolders[0]);
      const jsonFile = fs.readdirSync(runDir).find(f => f.endsWith('.json'));
      const posts = JSON.parse(fs.readFileSync(path.join(runDir, jsonFile), 'utf-8'));
      assert.deepEqual(posts.map(p => p.id), ['p_422_ok']);
    });
  } finally {
    await server.close();
  }
});

test('buscar.js (borde): HTTP 422 permanente de validación aborta sin reintentar y registra motivo', async () => {
  const server = await startMockServer((_url, _req, res) => {
    return sendJson(res, 422, { error: 'Invalid parameter: limit must be between 1 and 100' });
  });

  try {
    await withTempDir('test-buscar-422-permanent-', async (tmpDir) => {
      const res = await runScript(
        'buscar.js',
        ['--sub', 'argentina', '--desde', '2026-05-01', '--hasta', '2026-05-01', '--shard', 'dia', '-c', '1', '--no-md'],
        { cwd: tmpDir, proxyUrl: server.proxyUrl }
      );
      assert.equal(res.code, 0, `STDERR: ${res.stderr}\nSTDOUT: ${res.stdout}`);
      assert.equal(server.requests.length, 1, 'No debe reintentar ante 422 de validación de parámetros');
      assert.match(res.stderr, /\[2026-05-01\]\[HTTP 422\] Error de parámetros\/validación no recuperable/);
      assert.match(res.stderr, /Invalid parameter: limit must be between 1 and 100/);
    });
  } finally {
    await server.close();
  }
});
