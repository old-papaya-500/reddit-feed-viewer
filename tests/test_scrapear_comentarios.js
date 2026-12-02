const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const scraper = require('../scrapear_comentarios.js');
const {
  startMockServer,
  sendJson,
  runScript,
  withTempDir
} = require('./helpers/cli_test_utils.js');

test('scrapear_comentarios.js (unit): extractCommentMediaUrls y flattenCommentTree (completo y --lite)', () => {
  const mediaUrls = scraper.extractCommentMediaUrls({
    media_metadata: {
      img1: { status: 'valid', e: 'Image', s: { u: 'https://preview.redd.it/a.jpg?width=640&amp;auto=webp' } },
      gif1: { status: 'valid', e: 'AnimatedImage', s: { gif: 'https://i.redd.it/anim.gif' } },
      fb1: { status: 'valid', id: 'xyz123', m: 'image/png' },
      bad: { status: 'failed', s: { u: 'https://i.redd.it/broken.jpg' } }
    }
  });
  assert.deepEqual(mediaUrls, [
    'https://preview.redd.it/a.jpg?width=640&auto=webp',
    'https://i.redd.it/anim.gif',
    'https://i.redd.it/xyz123.png'
  ]);

  const tree = [
    {
      data: {
        id: 'c1',
        parent_id: 't3_p1',
        author: 'alice',
        body: 'Raíz',
        score: 5,
        created_utc: 1767236400,
        permalink: '/r/argentina/comments/p1/test/c1/',
        media_metadata: {
          img1: { status: 'valid', e: 'Image', s: { u: 'https://i.redd.it/c1.jpg' } }
        },
        replies: {
          data: {
            children: [
              {
                data: {
                  id: 'c2',
                  parent_id: 't1_c1',
                  author: null,
                  body: 'Respuesta anidada',
                  score: 2,
                  created_utc: 1767236500
                }
              }
            ]
          }
        }
      }
    }
  ];

  const full = scraper.flattenCommentTree(tree, 0, 'https://www.reddit.com/r/argentina/comments/p1/test/', false);
  assert.equal(full.length, 2);
  assert.equal(full[0].depth, 0);
  assert.equal(full[0].body, 'Raíz');
  assert.deepEqual(full[0].media_urls, ['https://i.redd.it/c1.jpg']);
  assert.equal(full[1].depth, 1);
  assert.equal(full[1].author, '[deleted]');
  assert.equal(full[1].permalink, 'https://www.reddit.com/r/argentina/comments/p1/test/comment/c2/');

  const lite = scraper.flattenCommentTree(tree, 0, 'https://www.reddit.com/r/argentina/comments/p1/test/', true);
  assert.equal(lite.length, 2);
  assert.equal(lite[0].lite, true);
  assert.equal(lite[0].body, undefined);
  assert.equal(lite[0].media_urls, undefined);
});

test('scrapear_comentarios.js (unit): migración de checkpoint legado .json -> .jsonl y tolerancia a línea truncada', async () => {
  await withTempDir('test-cp-migrate-', async (tmpDir) => {
    const legacy = path.join(tmpDir, '.legacy.json');
    const jsonl = path.join(tmpDir, '.cp.jsonl');
    const out = path.join(tmpDir, 'out.json');

    fs.writeFileSync(legacy, JSON.stringify([
      { post_id: 'p1', comments_obtenidos: 2, comments: [{ id: 'c1' }, { id: 'c2' }] },
      { post_id: 'p2', comments_obtenidos: 0, comments: [] }
    ]), 'utf-8');

    await scraper.migrateLegacyCheckpoint(legacy, jsonl);
    assert.equal(fs.existsSync(legacy), false, 'Debe eliminar el archivo legado tras migrar');

    // Agregar duplicado de p1 y una línea corrupta simulando corte de luz
    fs.appendFileSync(jsonl, JSON.stringify({ post_id: 'p1', comments_obtenidos: 2, comments: [] }) + '\n', 'utf-8');
    fs.appendFileSync(jsonl, '{"post_id":"p3","comments":[', 'utf-8');

    const loaded = await scraper.loadJsonlCheckpointIds(jsonl);
    assert.deepEqual(Array.from(loaded.processedIds).sort(), ['p1', 'p2']);
    assert.equal(loaded.totalCommentsCount, 2);

    const written = await scraper.convertJsonlToJsonArrayStream(jsonl, out);
    assert.equal(written, 2);
    const parsed = JSON.parse(fs.readFileSync(out, 'utf-8'));
    assert.deepEqual(parsed.map(x => x.post_id), ['p1', 'p2']);
  });
});

test('scrapear_comentarios.js (CLI feliz): enriquece selftext faltante, saltea posts con 0 comentarios, aplica --limit y --lite', async () => {
  const server = await startMockServer((targetUrl, _req, res) => {
    if (targetUrl.includes('/api/posts/ids')) {
      return sendJson(res, 200, {
        data: [{ id: 'p1', selftext: 'Cuerpo enriquecido desde API', url: 'https://example.com/p1', link_flair_text: 'Debate' }]
      });
    }
    if (targetUrl.includes('link_id=t3_p1')) {
      return sendJson(res, 200, {
        data: [
          {
            id: 'c1',
            parent_id: 't3_p1',
            author: 'bob',
            body: 'Gran aporte',
            score: 10,
            created_utc: 1767236600,
            permalink: '/r/argentina/comments/p1/t/c1/'
          }
        ]
      });
    }
    return sendJson(res, 404, { data: [] });
  });

  try {
    await withTempDir('test-scrape-comm-happy-', async (tmpDir) => {
      const inputPath = path.join(tmpDir, 'posts.json');
      fs.writeFileSync(inputPath, JSON.stringify([
        { id: 'p1', title: 'Post 1', author: 'alice', created_utc: 1767236400, num_comments: 1, permalink: 'https://www.reddit.com/r/argentina/comments/p1/t/' },
        { id: 'p2', title: 'Post sin comentarios', author: 'carol', created_utc: 1767236500, num_comments: 0, selftext: 'ya tiene texto', permalink: 'https://www.reddit.com/r/argentina/comments/p2/t/' },
        { id: 'p3', title: 'Post excluido por limit', author: 'dave', created_utc: 1767236600, num_comments: 3, selftext: '' }
      ]), 'utf-8');

      const outFull = path.join(tmpDir, 'out_full.json');
      const res = await runScript(
        'scrapear_comentarios.js',
        ['--input', inputPath, '--out', outFull, '--limit', '2', '-c', '1'],
        { cwd: tmpDir, proxyUrl: server.proxyUrl }
      );
      assert.equal(res.code, 0, `STDERR: ${res.stderr}`);

      // p2 (0 comentarios) NO debe generar llamada a /api/comments/tree
      const treeCalls = server.requests.filter(r => r.url.includes('/api/comments/tree'));
      assert.equal(treeCalls.length, 1);
      assert.match(treeCalls[0].url, /link_id=t3_p1/);

      const fullData = JSON.parse(fs.readFileSync(outFull, 'utf-8'));
      assert.equal(fullData.length, 2);
      assert.equal(fullData[0].post_selftext, 'Cuerpo enriquecido desde API');
      assert.equal(fullData[0].comments[0].body, 'Gran aporte');
      assert.equal(fullData[1].comments_obtenidos, 0);

      // Probar modo --lite
      const outLite = path.join(tmpDir, 'out_lite.json');
      const resLite = await runScript(
        'scrapear_comentarios.js',
        ['--input', inputPath, '--out', outLite, '--limit', '1', '--lite', '-c', '1'],
        { cwd: tmpDir, proxyUrl: server.proxyUrl }
      );
      assert.equal(resLite.code, 0, `STDERR: ${resLite.stderr}`);
      const liteData = JSON.parse(fs.readFileSync(outLite, 'utf-8'));
      assert.equal(liteData[0].comments[0].lite, true);
      assert.equal(liteData[0].comments[0].body, undefined);
    });
  } finally {
    await server.close();
  }
});

test('scrapear_comentarios.js (borde): reintento 429, 404 como 0 comentarios, reanudación de checkpoint y errores CLI', async () => {
  const server = await startMockServer((targetUrl, _req, res, { attempt }) => {
    if (targetUrl.includes('link_id=t3_p2')) {
      if (attempt === 1) return sendJson(res, 429, { error: 'rate limit' });
      return sendJson(res, 200, {
        data: [{ id: 'c2', parent_id: 't3_p2', author: 'eve', body: 'Recuperado tras 429', score: 3, created_utc: 1767236700 }]
      });
    }
    if (targetUrl.includes('link_id=t3_p3')) {
      return sendJson(res, 404, { error: 'not found' });
    }
    return sendJson(res, 200, { data: [] });
  });

  try {
    await withTempDir('test-scrape-comm-edge-', async (tmpDir) => {
      const inputPath = path.join(tmpDir, 'lote.json');
      const cpPath = path.join(tmpDir, '.lote_comentarios_checkpoint.jsonl');
      const outPath = path.join(tmpDir, 'lote_comentarios.json');

      fs.writeFileSync(inputPath, JSON.stringify([
        { id: 'p1', title: 'Ya en CP', author: 'alice', created_utc: 1767236400, num_comments: 1, selftext: '' },
        { id: 'p2', title: 'Recibe 429', author: 'bob', created_utc: 1767236500, num_comments: 1, selftext: '' },
        { id: 'p3', title: 'Recibe 404', author: 'carol', created_utc: 1767236600, num_comments: 2, selftext: '' }
      ]), 'utf-8');

      // Pre-sembrar checkpoint con p1 + línea truncada SIN '\n' (simula corte brusco de energía)
      fs.writeFileSync(
        cpPath,
        JSON.stringify({ post_id: 'p1', comments_obtenidos: 1, comments: [{ id: 'c1', author: 'alice', body: 'previo' }] }) + '\n{"post_id":"broken',
        'utf-8'
      );

      const res = await runScript(
        'scrapear_comentarios.js',
        ['--input', inputPath, '-c', '1'],
        { cwd: tmpDir, proxyUrl: server.proxyUrl }
      );
      assert.equal(res.code, 0, `STDERR: ${res.stderr}`);
      assert.equal(fs.existsSync(cpPath), false, 'Debe borrar el checkpoint al completar');

      // p1 no debe haberse pedido de nuevo
      assert.equal(server.requests.some(r => r.url.includes('t3_p1')), false);

      const outData = JSON.parse(fs.readFileSync(outPath, 'utf-8'));
      assert.deepEqual(outData.map(x => x.post_id).sort(), ['p1', 'p2', 'p3']);
      const p2 = outData.find(x => x.post_id === 'p2');
      const p3 = outData.find(x => x.post_id === 'p3');
      assert.equal(p2.comments_obtenidos, 1);
      assert.equal(p3.comments_obtenidos, 0);

      // Errores CLI: archivo inexistente, JSON no-array y --help
      const missing = await runScript('scrapear_comentarios.js', ['--input', path.join(tmpDir, 'no_existe.json')]);
      assert.equal(missing.code, 1);

      const badJson = path.join(tmpDir, 'objeto.json');
      fs.writeFileSync(badJson, '{"no":"array"}', 'utf-8');
      const notArray = await runScript('scrapear_comentarios.js', ['--input', badJson]);
      assert.equal(notArray.code, 1);

      const helpRes = await runScript('scrapear_comentarios.js', ['--help']);
      assert.equal(helpRes.code, 0);
      assert.match(helpRes.stdout, /Uso de scrapear_comentarios\.js/);
    });
  } finally {
    await server.close();
  }
});

test('scrapear_comentarios.js (interactivo): autodescubre archivo de posts y procesa por stdin', async () => {
  const server = await startMockServer((targetUrl, _req, res) => {
    if (targetUrl.includes('link_id=t3_pi1')) {
      return sendJson(res, 200, {
        data: [{ id: 'ci1', parent_id: 't3_pi1', author: 'alice', body: 'Hola interactivo', score: 1, created_utc: 1767236700 }]
      });
    }
    return sendJson(res, 200, { data: [] });
  });

  try {
    await withTempDir('test-scrape-comm-int-', async (tmpDir) => {
      fs.writeFileSync(path.join(tmpDir, 'argentina_2026_01.json'), JSON.stringify([
        { id: 'pi1', title: 'Post interactivo', author: 'bob', created_utc: 1767236400, num_comments: 1, selftext: 'texto' }
      ]), 'utf-8');

      const res = await runScript('scrapear_comentarios.js', [], {
        cwd: tmpDir,
        proxyUrl: server.proxyUrl,
        stdinLines: ['1', '1', 'N']
      });
      assert.equal(res.code, 0, `STDERR: ${res.stderr}\nSTDOUT: ${res.stdout}`);

      const outPath = path.join(tmpDir, 'argentina_2026_01_comentarios.json');
      assert.ok(fs.existsSync(outPath));
      const data = JSON.parse(fs.readFileSync(outPath, 'utf-8'));
      assert.equal(data.length, 1);
      assert.equal(data[0].comments[0].body, 'Hola interactivo');
    });
  } finally {
    await server.close();
  }
});
