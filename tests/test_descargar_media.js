const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const mediaPost = require('../descargar_media_post.js');
const mediaComments = require('../descargar_media_comments.js');
const {
  startMockServer,
  sendJson,
  sendBinary,
  runScript,
  withTempDir
} = require('./helpers/cli_test_utils.js');

const FAKE_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const FAKE_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const FAKE_MP4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);

test('descargar_media_post.js y descargar_media_comments.js (unit): helpers de nombres, extensiones y URLs', () => {
  assert.equal(mediaPost.sanitizeFilename('¡Foto: Río / Paraná? (2026)'), 'Foto_Rio_Parana_2026');
  assert.equal(mediaPost.sanitizeFilename(''), 'sin_titulo');
  assert.equal(mediaPost.sanitizeFilename('***'), 'archivo');
  assert.equal(mediaPost.sanitizeFilename('a'.repeat(80), 20).length, 20);

  assert.equal(mediaPost.getExtension('https://i.redd.it/abc.png?width=100'), 'png');
  assert.equal(mediaPost.getExtension('https://cdn.test/blob', 'image/webp'), 'webp');
  assert.equal(mediaPost.getExtension('https://cdn.test/noext', ''), 'jpg');

  assert.equal(mediaComments.isDirectMediaUrl('https://i.redd.it/test.jpg'), true);
  assert.equal(mediaComments.isDirectMediaUrl('https://media.giphy.com/media/123/giphy.gif'), true);
  assert.equal(mediaComments.isDirectMediaUrl('https://example.com/articulo.html'), false);

  const extracted = mediaComments.extractUrlsFromComment({
    media_urls: ['https://preview.redd.it/one.png?w=300&amp;s=1'],
    body: 'Mirá https://i.redd.it/two.jpg. También https://preview.redd.it/one.png?w=300&s=1 y https://example.com/no'
  });
  assert.deepEqual(extracted, [
    'https://preview.redd.it/one.png?w=300&s=1',
    'https://i.redd.it/two.jpg'
  ]);

  // Fallback de tokens nativos Giphy: convierte si falta media_urls, sin duplicar si media_urls ya existe
  const giphyFallbackOnly = mediaComments.extractUrlsFromComment({
    body: 'No hace falta\n\n![gif](giphy|3hBTH8bV4n5RKZXQe6|downsized)'
  });
  assert.deepEqual(giphyFallbackOnly, [
    'https://i.giphy.com/media/3hBTH8bV4n5RKZXQe6/giphy.gif'
  ]);

  const giphyWithNativeMediaUrls = mediaComments.extractUrlsFromComment({
    media_urls: ['https://external-preview.redd.it/BP9n1aWQnTynO7Qw.gif?width=378&amp;s=abc'],
    body: 'No hace falta\n\n![gif](giphy|3hBTH8bV4n5RKZXQe6|downsized)'
  });
  assert.deepEqual(giphyWithNativeMediaUrls, [
    'https://external-preview.redd.it/BP9n1aWQnTynO7Qw.gif?width=378&s=abc'
  ]);
});

test('descargar_media_post.js (CLI feliz): texto, imagen, galería, video, enlace y vínculo de comentarios', async () => {
  const server = await startMockServer((targetUrl, _req, res) => {
    if (targetUrl.includes('/api/posts/ids')) {
      return sendJson(res, 200, {
        data: [
          { id: 'pt1', is_self: true, selftext: 'Cuerpo largo del post' },
          { id: 'pi1', is_self: false, url: 'https://i.redd.it/foto1.jpg' },
          {
            id: 'pg1',
            is_gallery: true,
            gallery_data: { items: [{ media_id: 'gal1' }, { media_id: 'gal2' }] },
            media_metadata: {
              gal1: { m: 'image/png' },
              gal2: { m: 'image/jpeg' }
            }
          },
          {
            id: 'pv1',
            is_video: true,
            media: { reddit_video: { fallback_url: 'https://v.redd.it/vidhash/DASH_720.mp4' } }
          },
          { id: 'pl1', is_self: false, url: 'https://example.org/noticia' }
        ]
      });
    }
    if (targetUrl.includes('foto1.jpg') || targetUrl.includes('gal2.jpg')) {
      return sendBinary(res, 200, FAKE_JPG, 'image/jpeg');
    }
    if (targetUrl.includes('gal1.png')) {
      return sendBinary(res, 200, FAKE_PNG, 'image/png');
    }
    if (targetUrl.includes('DASH_720.mp4')) {
      return sendBinary(res, 200, FAKE_MP4, 'video/mp4');
    }
    return sendJson(res, 404, { error: 'not found' });
  });

  try {
    await withTempDir('test-media-post-happy-', async (tmpDir) => {
      const inputPath = path.join(tmpDir, 'dataset.json');
      const commentsPath = path.join(tmpDir, 'dataset_comentarios.json');
      const outDir = path.join(tmpDir, 'salida');

      fs.writeFileSync(inputPath, JSON.stringify([
        { id: 'pt1', title: 'Post Texto', author: 'alice', created_utc: 1767236400, date_art: '01/01/2026', flair: 'Debate', score: 10, permalink: 'https://www.reddit.com/r/argentina/comments/pt1/t/', url: 'https://www.reddit.com/r/argentina/comments/pt1/t/', num_comments: 1 },
        { id: 'pi1', title: 'Foto', author: 'bob', created_utc: 1767236500, date_art: '01/01/2026', flair: 'Foto', score: 20, permalink: 'https://www.reddit.com/r/argentina/comments/pi1/f/', url: 'https://i.redd.it/foto1.jpg', num_comments: 0 },
        { id: 'pg1', title: 'Galería', author: 'carol', created_utc: 1767236600, date_art: '01/01/2026', flair: 'Fotos', score: 15, permalink: 'https://www.reddit.com/r/argentina/comments/pg1/g/', url: 'https://www.reddit.com/gallery/pg1', num_comments: 0 },
        { id: 'pv1', title: 'Video', author: 'dave', created_utc: 1767236700, date_art: '01/01/2026', flair: 'Video', score: 8, permalink: 'https://www.reddit.com/r/argentina/comments/pv1/v/', url: 'https://v.redd.it/vidhash', num_comments: 0 },
        { id: 'pl1', title: 'Noticia', author: 'eve', created_utc: 1767236800, date_art: '01/01/2026', flair: 'Noticias', score: 5, permalink: 'https://www.reddit.com/r/argentina/comments/pl1/n/', url: 'https://example.org/noticia', num_comments: 0 }
      ]), 'utf-8');

      fs.writeFileSync(commentsPath, JSON.stringify([
        { post_id: 'pt1', comments: [{ id: 'c1', author: 'bob', body: 'Vinculado' }] }
      ]), 'utf-8');

      const res = await runScript(
        'descargar_media_post.js',
        ['--input', inputPath, '--outdir', outDir, '-c', '2'],
        { cwd: tmpDir, proxyUrl: server.proxyUrl }
      );
      assert.equal(res.code, 0, `STDERR: ${res.stderr}`);

      const master = JSON.parse(fs.readFileSync(path.join(outDir, 'master.json'), 'utf-8'));
      const summary = JSON.parse(fs.readFileSync(path.join(outDir, 'resumen_descargas.json'), 'utf-8'));

      assert.equal(master.length, 5);
      assert.equal(summary.estadisticas.textPostsSaved, 1);
      assert.equal(summary.estadisticas.imagesDownloaded, 1);
      assert.equal(summary.estadisticas.galleriesDownloaded, 1);
      assert.equal(summary.estadisticas.galleryImagesDownloaded, 2);
      assert.equal(summary.estadisticas.videosDownloaded, 1);
      assert.equal(summary.estadisticas.externalLinks, 1);

      const pt1 = master.find(p => p.id === 'pt1');
      assert.equal(pt1.comments_count, 1);
      assert.ok(fs.existsSync(path.join(outDir, pt1.text_file_path)));

      const pg1 = master.find(p => p.id === 'pg1');
      assert.equal(pg1.media_files.length, 2);
      for (const mf of pg1.media_files) {
        assert.ok(fs.existsSync(path.join(outDir, mf.local_path)));
      }
    });
  } finally {
    await server.close();
  }
});

test('descargar_media_post.js (borde + alias descargar_contenido.js): idempotencia, 404, checkpoint y alias', async () => {
  const server = await startMockServer((targetUrl, _req, res) => {
    if (targetUrl.includes('/api/posts/ids')) {
      return sendJson(res, 200, { data: [] });
    }
    if (targetUrl.includes('broken.jpg')) {
      return sendJson(res, 404, { error: 'gone' });
    }
    return sendBinary(res, 200, FAKE_JPG, 'image/jpeg');
  });

  try {
    await withTempDir('test-media-post-edge-', async (tmpDir) => {
      const inputPath = path.join(tmpDir, 'mini.json');
      const outDir = path.join(tmpDir, 'out');
      fs.mkdirSync(path.join(outDir, 'media', 'imagenes'), { recursive: true });

      fs.writeFileSync(inputPath, JSON.stringify([
        { id: 'p_cp', title: 'En Checkpoint', author: 'alice', created_utc: 1767236400, url: 'https://i.redd.it/skip.jpg', permalink: 'https://www.reddit.com/r/argentina/comments/p_cp/a/' },
        { id: 'p_exist', title: 'Ya Bajada', author: 'bob', created_utc: 1767236500, url: 'https://i.redd.it/exist.jpg', permalink: 'https://www.reddit.com/r/argentina/comments/p_exist/b/' },
        { id: 'p_404', title: 'Rota', author: 'carol', created_utc: 1767236600, url: 'https://i.redd.it/broken.jpg', permalink: 'https://www.reddit.com/r/argentina/comments/p_404/c/' }
      ]), 'utf-8');

      // Pre-sembrar archivo existente en disco (idempotencia) y checkpoint previo
      fs.writeFileSync(path.join(outDir, 'media', 'imagenes', 'p_exist_Ya_Bajada.jpg'), FAKE_JPG);
      const cpPath = path.join(outDir, '.mini_descarga_posts_checkpoint.json');
      fs.writeFileSync(cpPath, JSON.stringify([{
        id: 'p_cp', title: 'En Checkpoint', post_type: 'image', media_files: [{ filename: 'prev.jpg', size_bytes: 8 }]
      }]), 'utf-8');

      // Ejecutar vía el alias retrocompatible descargar_contenido.js
      const res = await runScript(
        'descargar_contenido.js',
        ['--input', inputPath, '--outdir', outDir, '-c', '1'],
        { cwd: tmpDir, proxyUrl: server.proxyUrl }
      );
      assert.equal(res.code, 0, `STDERR: ${res.stderr}`);
      assert.match(res.stdout, /descargar_contenido\.js fue desdoblado/);
      assert.equal(fs.existsSync(cpPath), false, 'Debe borrar checkpoint al completar');

      // exist.jpg y skip.jpg NO debieron descargarse por red
      assert.equal(server.requests.some(r => r.url.includes('exist.jpg')), false);
      assert.equal(server.requests.some(r => r.url.includes('skip.jpg')), false);

      const master = JSON.parse(fs.readFileSync(path.join(outDir, 'master.json'), 'utf-8'));
      const p404 = master.find(p => p.id === 'p_404');
      assert.equal(p404.post_type, 'image');
      assert.equal(p404.media_files.length, 0);

      // Alias --help
      const helpRes = await runScript('descargar_contenido.js', ['--help']);
      assert.equal(helpRes.code, 0);
      assert.match(helpRes.stdout, /Uso de descargar_media_post\.js/);
    });
  } finally {
    await server.close();
  }
});

test('descargar_media_post.js (interactivo): autodescubre posts y ejecuta por stdin', async () => {
  const server = await startMockServer((_url, _req, res) => sendJson(res, 200, { data: [] }));
  try {
    await withTempDir('test-media-post-int-', async (tmpDir) => {
      fs.writeFileSync(path.join(tmpDir, 'posts_int.json'), JSON.stringify([
        { id: 'pi1', title: 'Enlace', author: 'alice', created_utc: 1767236400, url: 'https://example.org/x', permalink: 'https://www.reddit.com/r/argentina/comments/pi1/x/' }
      ]), 'utf-8');

      const res = await runScript('descargar_media_post.js', [], {
        cwd: tmpDir,
        proxyUrl: server.proxyUrl,
        stdinLines: ['1', '1']
      });
      assert.equal(res.code, 0, `STDERR: ${res.stderr}`);
      assert.ok(fs.existsSync(path.join(tmpDir, 'resultados', 'posts_int', 'master.json')));
    });
  } finally {
    await server.close();
  }
});

test('descargar_media_comments.js (CLI feliz + bordes: HTML disfrazado de 200, 404, idempotencia y --limit)', async () => {
  const server = await startMockServer((targetUrl, _req, res) => {
    if (targetUrl.includes('ok.png')) {
      return sendBinary(res, 200, FAKE_PNG, 'image/png');
    }
    if (targetUrl.includes('html_fake.jpg')) {
      return sendBinary(res, 200, Buffer.from('<html><body>Not Found</body></html>'), 'text/html; charset=utf-8');
    }
    if (targetUrl.includes('missing.jpg')) {
      return sendJson(res, 404, { error: 'not found' });
    }
    return sendBinary(res, 200, FAKE_JPG, 'image/jpeg');
  });

  try {
    await withTempDir('test-media-comm-', async (tmpDir) => {
      const inputPath = path.join(tmpDir, 'lote_comentarios.json');
      const outDir = path.join(tmpDir, 'out_comm');
      fs.mkdirSync(path.join(outDir, 'media', 'comentarios'), { recursive: true });

      // Pre-crear archivo en disco para probar idempotencia en c_exist
      fs.writeFileSync(path.join(outDir, 'media', 'comentarios', 'p1_c_exist_1.jpg'), FAKE_JPG);

      fs.writeFileSync(inputPath, JSON.stringify([
        {
          post_id: 'p1',
          comments: [
            { id: 'c_ok', author: 'alice', body: 'Ver https://i.redd.it/ok.png', media_urls: [] },
            { id: 'c_exist', author: 'bob', body: '', media_urls: ['https://i.redd.it/cached.jpg'] },
            { id: 'c_html', author: 'carol', body: 'https://i.redd.it/html_fake.jpg' },
            { id: 'c_404', author: 'dave', body: 'https://i.redd.it/missing.jpg' },
            { id: 'c_nomedia', author: 'eve', body: 'Solo texto sin imágenes' }
          ]
        }
      ]), 'utf-8');

      const res = await runScript(
        'descargar_media_comments.js',
        ['--input', inputPath, '--outdir', outDir, '-c', '2'],
        { cwd: tmpDir, proxyUrl: server.proxyUrl }
      );
      assert.equal(res.code, 0, `STDERR: ${res.stderr}`);

      // cached.jpg no debe haberse pedido por red
      assert.equal(server.requests.some(r => r.url.includes('cached.jpg')), false);

      const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'media_comments.json'), 'utf-8'));
      const summary = JSON.parse(fs.readFileSync(path.join(outDir, 'resumen_descargas_comentarios.json'), 'utf-8'));

      // Solo c_ok y c_exist deben entrar al manifiesto (c_html y c_404 fallan limpiamente)
      assert.deepEqual(manifest.map(m => m.comment_id), ['c_ok', 'c_exist']);
      assert.equal(summary.estadisticas.comentarios_escaneados, 5);
      assert.equal(summary.estadisticas.comentarios_con_media_detectados, 4);
      assert.equal(summary.estadisticas.comentarios_con_media_descargados, 2);
      assert.ok(fs.existsSync(path.join(outDir, 'media', 'comentarios', 'p1_c_ok_1.png')));
      assert.equal(fs.existsSync(path.join(outDir, 'media', 'comentarios', 'p1_c_html_1.jpg')), false);

      // Probar --help y error de archivo inexistente
      const helpRes = await runScript('descargar_media_comments.js', ['--help']);
      assert.equal(helpRes.code, 0);
      const missingRes = await runScript('descargar_media_comments.js', ['--input', path.join(tmpDir, 'nope.json')]);
      assert.equal(missingRes.code, 1);
    });
  } finally {
    await server.close();
  }
});

test('descargar_media_comments.js (interactivo): autodescubre *_comentarios.json y descarga por stdin', async () => {
  const server = await startMockServer((_url, _req, res) => sendBinary(res, 200, FAKE_PNG, 'image/png'));
  try {
    await withTempDir('test-media-comm-int-', async (tmpDir) => {
      fs.writeFileSync(path.join(tmpDir, 'sub_comentarios.json'), JSON.stringify([
        { post_id: 'p1', comments: [{ id: 'c1', author: 'alice', media_urls: ['https://i.redd.it/i1.png'] }] }
      ]), 'utf-8');

      const res = await runScript('descargar_media_comments.js', [], {
        cwd: tmpDir,
        proxyUrl: server.proxyUrl,
        stdinLines: ['1', '1']
      });
      assert.equal(res.code, 0, `STDERR: ${res.stderr}`);
      assert.ok(fs.existsSync(path.join(tmpDir, 'resultados', 'sub', 'media_comments.json')));
    });
  } finally {
    await server.close();
  }
});
