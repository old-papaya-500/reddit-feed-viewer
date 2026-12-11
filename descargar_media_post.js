#!/usr/bin/env node
// descargar_media_post.js - Descargador Concurrente de Multimedia de Posts (Opcional) y Generador de master.json
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const USER_AGENT = 'reddit-content-archiver/2.0 (pure nodejs)';
const BATCH_SIZE = 50;
const DEFAULT_CONCURRENCY = 3;
const MAX_CONCURRENCY = 6;
const PER_WORKER_DELAY_MS = 250;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Limpia títulos para nombres de archivo seguros en Windows/Linux
function sanitizeFilename(str, maxLen = 45) {
  if (!str) return 'sin_titulo';
  const clean = str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_\-\s]/g, '')
    .trim()
    .replace(/\s+/g, '_');
  return clean.substring(0, maxLen) || 'archivo';
}

// Parseador de argumentos de línea de comandos (--clave valor / -c valor)
function parseArgs() {
  const args = process.argv.slice(2);
  const parsed = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      parsed.help = true;
    } else if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = args[i + 1];
      if (next && !next.startsWith('-')) {
        parsed[key] = next;
        i++;
      } else {
        parsed[key] = true;
      }
    } else if (arg.startsWith('-')) {
      const key = arg.slice(1);
      const next = args[i + 1];
      if (next && !next.startsWith('-')) {
        parsed[key] = next;
        i++;
      } else {
        parsed[key] = true;
      }
    }
  }
  return parsed;
}

function showHelp() {
  console.log(`
Uso de descargar_media_post.js (Paso Opcional - Multimedia de Publicaciones):

  1) Modo Interactivo (sin argumentos):
     node descargar_media_post.js

  2) Modo con Argumentos:
     node descargar_media_post.js --input <archivo_posts.json> [opciones]

Opciones:
  --input <archivo>        Ruta al archivo JSON de publicaciones (ej: argentina_2026_01.json)
  --concurrency, -c <num>  Hilos de descarga en paralelo (por defecto: ${DEFAULT_CONCURRENCY}, máx: ${MAX_CONCURRENCY})
  --outdir <carpeta>       Directorio base de salida (por defecto: descargas/<nombre_archivo>/)
  --limit <num>            Límite opcional de publicaciones a procesar (ideal para pruebas)
  --help, -h               Muestra este mensaje de ayuda

Reanudación automática:
  Podés frenar el proceso en cualquier momento con Ctrl+C. Se guardará un archivo
  .<nombre>_descarga_posts_checkpoint.json y al volver a ejecutar se retomará donde quedó.
`);
}

// Busca archivos JSON de publicaciones en el directorio actual y dentro de resultados/
function discoverPostJsonFiles() {
  const found = [];
  const isPostFile = (name) =>
    name.endsWith('.json') &&
    !name.startsWith('.') &&
    !name.includes('_comentarios') &&
    !name.includes('checkpoint') &&
    !name.includes('perfiles_usuarios') &&
    !name.includes('resumen_') &&
    name !== 'master.json' &&
    name !== 'media_comments.json';

  for (const f of fs.readdirSync('.')) {
    if (isPostFile(f) && fs.statSync(f).isFile()) found.push(f);
  }
  if (fs.existsSync('resultados') && fs.statSync('resultados').isDirectory()) {
    for (const entry of fs.readdirSync('resultados', { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'consolidados' || entry.name.startsWith('.')) continue;
      const subDir = path.join('resultados', entry.name);
      for (const f of fs.readdirSync(subDir)) {
        const full = path.join(subDir, f);
        if (isPostFile(f) && fs.statSync(full).isFile()) found.push(full);
      }
    }
  }
  found.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return found;
}

function ask(rl, promptText, defaultValue = '') {
  return new Promise(resolve => {
    const prompt = defaultValue ? `${promptText} [por defecto: ${defaultValue}]: ` : `${promptText}: `;
    rl.question(prompt, answer => {
      resolve(answer.trim() || defaultValue);
    });
  });
}

async function askValidated(rl, promptText, defaultValue, validator, errorMsg) {
  while (true) {
    const raw = await ask(rl, promptText, defaultValue);
    const parsed = validator(raw);
    if (parsed !== null && parsed !== undefined) return parsed;
    console.log(`  ❌ Valor inválido ("${raw}"). ${errorMsg}`);
  }
}

// Lector JSON en streaming para archivos de comentarios >300 MB
function readJsonArrayStream(filePath) {
  return new Promise((resolve, reject) => {
    const stream = fs.createReadStream(filePath, { encoding: 'utf-8', highWaterMark: 256 * 1024 });
    const items = [];
    let inString = false;
    let escapeNext = false;
    const stack = [];
    let capturing = false;
    let captureDepth = -1;
    let chunks = [];

    stream.on('data', chunk => {
      let sliceStart = capturing ? 0 : -1;
      for (let i = 0; i < chunk.length; i++) {
        const ch = chunk[i];
        if (escapeNext) { escapeNext = false; continue; }
        if (inString) {
          if (ch === '\\') escapeNext = true;
          else if (ch === '"') inString = false;
          continue;
        }
        if (ch === '"') {
          inString = true;
        } else if (ch === '{' || ch === '[') {
          stack.push(ch);
          if (!capturing && ch === '{' && stack.length === 2 && stack[0] === '[') {
            capturing = true;
            captureDepth = 2;
            chunks = [];
            sliceStart = i;
          }
        } else if (ch === '}' || ch === ']') {
          if (capturing && ch === '}' && stack.length === captureDepth) {
            chunks.push(chunk.slice(sliceStart, i + 1));
            items.push(JSON.parse(chunks.join('')));
            capturing = false;
            captureDepth = -1;
            chunks = [];
            sliceStart = -1;
          }
          stack.pop();
        }
      }
      if (capturing && sliceStart !== -1) {
        chunks.push(chunk.slice(sliceStart));
      }
    });

    stream.on('end', () => resolve(items));
    stream.on('error', err => reject(err));
  });
}

// Escritura en streaming de un array JSON para evitar límite de 512 MB en V8
async function writeJsonArrayStream(filePath, items) {
  const ws = fs.createWriteStream(filePath, { encoding: 'utf-8' });
  ws.write('[\n');
  for (let i = 0; i < items.length; i++) {
    const isLast = i === items.length - 1;
    const ok = ws.write('  ' + JSON.stringify(items[i]) + (isLast ? '\n' : ',\n'));
    if (!ok) await new Promise(resolve => ws.once('drain', resolve));
  }
  ws.write(']\n');
  await new Promise(resolve => ws.end(resolve));
}

// Petición HTTP con reintentos
async function fetchWithRetry(url, maxRetries = 5, isBinary = false) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
      if (res.status === 200) {
        if (isBinary) {
          const arrayBuffer = await res.arrayBuffer();
          return { ok: true, buffer: Buffer.from(arrayBuffer), contentType: res.headers.get('content-type') };
        }
        const json = await res.json();
        return { ok: true, data: json };
      }
      if (res.status === 404) {
        return { ok: false, status: 404 };
      }
      if (res.status === 422 || res.status === 429 || res.status >= 500) {
        const wait = Math.min(attempt * 4, 30);
        await sleep(wait * 1000);
        continue;
      }
      return { ok: false, status: res.status };
    } catch (err) {
      const wait = Math.min(attempt * 4, 30);
      await sleep(wait * 1000);
    }
  }
  return { ok: false, error: 'Max retries reached' };
}

// Descarga un archivo a disco de forma segura e idempotente
async function downloadFile(url, destPath) {
  if (fs.existsSync(destPath)) {
    const stat = fs.statSync(destPath);
    if (stat.size > 0) {
      return { skipped: true, size: stat.size };
    }
  }

  const res = await fetchWithRetry(url, 4, true);
  if (res.ok && res.buffer) {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.writeFileSync(destPath, res.buffer);
    return { success: true, size: res.buffer.length, contentType: res.contentType };
  }
  return { success: false, error: res.status || res.error };
}

// Determina la extensión correcta según URL o mime type
function getExtension(url, mimeType = '') {
  if (mimeType.includes('image/png')) return 'png';
  if (mimeType.includes('image/gif')) return 'gif';
  if (mimeType.includes('image/webp')) return 'webp';
  if (mimeType.includes('image/jpeg') || mimeType.includes('image/jpg')) return 'jpg';
  if (mimeType.includes('video/mp4')) return 'mp4';

  const cleanUrl = url.split('?')[0];
  const extMatch = cleanUrl.match(/\.([a-zA-Z0-9]{3,4})$/);
  if (extMatch) return extMatch[1].toLowerCase();

  return 'jpg';
}

async function main() {
  const cliArgs = parseArgs();

  if (cliArgs.help) {
    showHelp();
    process.exit(0);
  }

  let inputFile = cliArgs.input;
  let customOutDir = cliArgs.outdir;
  let limit = cliArgs.limit ? parseInt(cliArgs.limit, 10) : 0;
  let concurrency = parseInt(cliArgs.concurrency || cliArgs.c || DEFAULT_CONCURRENCY, 10);

  if (isNaN(concurrency) || concurrency < 1) concurrency = DEFAULT_CONCURRENCY;
  if (concurrency > MAX_CONCURRENCY) {
    console.warn(`[Aviso]: Concurrencia de ${concurrency} limitada a ${MAX_CONCURRENCY} para evitar saturación.`);
    concurrency = MAX_CONCURRENCY;
  }

  if (!inputFile) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    console.log('========================================================');
    console.log(' Descargador Concurrente de Multimedia y Archivo Maestro');
    console.log('========================================================\n');

    const currentFiles = discoverPostJsonFiles();
    if (currentFiles.length === 0) {
      console.log('No se encontraron archivos .json de publicaciones en el directorio ni en resultados/.');
      inputFile = await askValidated(
        rl,
        'Ingresá la ruta del archivo JSON con los posteos',
        '',
        (v) => (v && fs.existsSync(v) ? v : null),
        'El archivo indicado no existe. Verificá la ruta.'
      );
    } else {
      console.log('Archivos de posteos disponibles detectados:');
      currentFiles.forEach((f, idx) => {
        console.log(`  ${idx + 1}) ${f}`);
      });
      inputFile = await askValidated(
        rl,
        `Elegí un archivo [1-${currentFiles.length}] o escribí la ruta`,
        '1',
        (v) => {
          if (/^\d+$/.test(v)) {
            const idx = parseInt(v, 10) - 1;
            return currentFiles[idx] || null;
          }
          return fs.existsSync(v) ? v : null;
        },
        `Elegí un número entre 1 y ${currentFiles.length} o una ruta existente.`
      );
    }

    concurrency = await askValidated(
      rl,
      `Hilos de descarga en paralelo [1-${MAX_CONCURRENCY}]`,
      String(DEFAULT_CONCURRENCY),
      (v) => (/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= MAX_CONCURRENCY ? Number(v) : null),
      `Ingresá un número entero entre 1 y ${MAX_CONCURRENCY}.`
    );
    rl.close();
  }

  if (!fs.existsSync(inputFile)) {
    console.error(`Error: No se encontró el archivo de entrada "${inputFile}".`);
    process.exit(1);
  }

  let postsData;
  try {
    postsData = JSON.parse(fs.readFileSync(inputFile, 'utf-8'));
    if (!Array.isArray(postsData)) throw new Error('El JSON no contiene un array de publicaciones.');
  } catch (err) {
    console.error(`Error al leer "${inputFile}": ${err.message}`);
    process.exit(1);
  }

  if (limit > 0 && limit < postsData.length) {
    console.log(`Límite activado: se procesarán solo las primeras ${limit} publicaciones.`);
    postsData = postsData.slice(0, limit);
  }

  const parsedInput = path.parse(inputFile);
  const baseName = parsedInput.name;
  const inputDir = parsedInput.dir;
  // Si el JSON ya vive dentro de una carpeta de resultados/<corrida>/, guardar todo ahí mismo
  const outDir = customOutDir || (inputDir && inputDir !== '.' ? inputDir : path.join('resultados', baseName));
  const outDirNorm = outDir.replace(/\\/g, '/');
  const checkpointFile = path.join(outDir, `.${baseName}_descarga_posts_checkpoint.json`);

  // Carpetas organizadas
  const dirTexto = path.join(outDir, 'posts_texto');
  const dirMediaImg = path.join(outDir, 'media', 'imagenes');
  const dirMediaGal = path.join(outDir, 'media', 'galerias');
  const dirMediaVid = path.join(outDir, 'media', 'videos');

  fs.mkdirSync(dirTexto, { recursive: true });
  fs.mkdirSync(dirMediaImg, { recursive: true });
  fs.mkdirSync(dirMediaGal, { recursive: true });
  fs.mkdirSync(dirMediaVid, { recursive: true });

  // Cargar checkpoint si existe
  const processedMap = new Map();
  if (fs.existsSync(checkpointFile)) {
    try {
      const cpList = JSON.parse(fs.readFileSync(checkpointFile, 'utf-8'));
      if (Array.isArray(cpList)) {
        for (const item of cpList) {
          if (item && item.id) processedMap.set(item.id, item);
        }
        console.log(`\n[Checkpoint detectado]: Se reanudan ${processedMap.size}/${postsData.length} publicaciones ya procesadas previamente.`);
      }
    } catch (e) {
      console.warn(`Aviso: No se pudo leer el checkpoint anterior (${e.message}). Comenzando desde cero.`);
    }
  }

  function saveCheckpoint() {
    fs.writeFileSync(checkpointFile, JSON.stringify(Array.from(processedMap.values()), null, 2), 'utf-8');
  }

  // Manejo de interrupción limpia (Ctrl+C)
  let stopping = false;
  const handleExit = () => {
    if (stopping) return;
    stopping = true;
    if (processedMap.size > 0 && processedMap.size < postsData.length) {
      saveCheckpoint();
      console.log(`\n[Pausa]: Progreso guardado en "${checkpointFile}" (${processedMap.size}/${postsData.length} posts). Podés reanudar en cualquier momento.`);
    }
    process.exit(0);
  };
  process.on('SIGINT', handleExit);
  process.on('SIGTERM', handleExit);

  console.log('\n========================================================');
  console.log(`Archivo de entrada:         ${inputFile}`);
  console.log(`Publicaciones a procesar:   ${postsData.length} (${processedMap.size} ya en checkpoint)`);
  console.log(`Hilos concurrentes:         ${concurrency}`);
  console.log(`Directorio destino:         ${outDir}`);
  console.log(`Checkpoint de pausa:        ${checkpointFile}`);
  console.log('========================================================\n');

  // FASE 1: Enriquecimiento de metadatos en lote SOLO para posts pendientes
  const pendingPosts = postsData.filter(p => !processedMap.has(p.id));
  const enrichedMap = new Map();

  if (pendingPosts.length > 0) {
    console.log(`--- FASE 1: Obteniendo metadatos completos de ${pendingPosts.length} publicaciones pendientes ---`);
    const pendingIds = pendingPosts.map(p => p.id);

    for (let i = 0; i < pendingIds.length; i += BATCH_SIZE) {
      const chunk = pendingIds.slice(i, i + BATCH_SIZE);
      const url = `https://arctic-shift.photon-reddit.com/api/posts/ids?ids=${chunk.join(',')}`;
      const res = await fetchWithRetry(url);
      if (res.ok && res.data && Array.isArray(res.data.data)) {
        for (const raw of res.data.data) {
          enrichedMap.set(raw.id, raw);
        }
      }
      const progreso = Math.min(i + BATCH_SIZE, pendingIds.length);
      console.log(`  Metadatos obtenidos: ${progreso}/${pendingIds.length} (${((progreso / pendingIds.length) * 100).toFixed(0)}%)`);
      await sleep(350);
    }
  } else {
    console.log('--- FASE 1: Todas las publicaciones ya estaban procesadas en el checkpoint ---');
  }

  // FASE 2: Descarga concurrente con pool de workers + checkpoint incremental
  console.log(`\n--- FASE 2: Descargando multimedia y guardando texto (${concurrency} hilos en paralelo) ---`);

  let nextIndex = 0;
  let newlyCompleted = 0;
  const startTime = Date.now();

  async function processSinglePost(basic, idx, workerId) {
    const enriched = enrichedMap.get(basic.id) || {};
    const postSlug = sanitizeFilename(basic.title || 'post');
    const indexStr = `[${idx + 1}/${postsData.length}]`;
    const pct = (((idx + 1) / postsData.length) * 100).toFixed(1);

    const selftext = enriched.selftext || basic.selftext || '';
    const isSelf = enriched.is_self || (selftext && selftext.trim().length > 0);
    const postUrl = basic.url || enriched.url || '';

    let postType = 'text';
    let textFilePath = null;
    const mediaFiles = [];

    // 1. Guardar Post de Texto (si tiene contenido)
    if (isSelf && selftext && selftext.trim().length > 0) {
      const textFileName = `${basic.id}_${postSlug}.md`;
      const fullTextPath = path.join(dirTexto, textFileName);
      const relTextPath = path.relative(outDir, fullTextPath).replace(/\\/g, '/');

      let mdContent = `# ${basic.title}\n\n`;
      mdContent += `- **ID:** \`${basic.id}\`\n`;
      mdContent += `- **Autor:** u/${basic.author || 'desconocido'}\n`;
      mdContent += `- **Fecha (ART):** ${basic.date_art || ''}\n`;
      mdContent += `- **Votos:** ${basic.score || 0}\n`;
      mdContent += `- **Flair:** ${basic.flair || '(sin flair)'}\n`;
      mdContent += `- **Enlace en Reddit:** [Ver publicación](${basic.permalink})\n\n`;
      mdContent += `---\n\n`;
      mdContent += selftext;
      mdContent += '\n';

      fs.writeFileSync(fullTextPath, mdContent, 'utf-8');
      textFilePath = relTextPath;
    }

    // 2. Evaluar y Descargar Multimedia
    const isGallery = enriched.is_gallery || postUrl.includes('/gallery/') || !!enriched.gallery_data;
    const isVideo = enriched.is_video || postUrl.includes('v.redd.it') || !!(enriched.media && enriched.media.reddit_video);

    if (isGallery && enriched.gallery_data && Array.isArray(enriched.gallery_data.items)) {
      postType = 'gallery';
      const galSubdirName = `${basic.id}_${postSlug}`;
      const galSubdirPath = path.join(dirMediaGal, galSubdirName);
      fs.mkdirSync(galSubdirPath, { recursive: true });

      const items = enriched.gallery_data.items;
      let galIndex = 0;
      for (const item of items) {
        galIndex++;
        const mediaId = item.media_id;
        if (!mediaId) continue;

        let ext = 'jpg';
        if (enriched.media_metadata && enriched.media_metadata[mediaId]) {
          const mMeta = enriched.media_metadata[mediaId];
          ext = getExtension('', mMeta.m || '');
        }

        const imgUrl = `https://i.redd.it/${mediaId}.${ext}`;
        const fileName = `foto_${String(galIndex).padStart(2, '0')}_${mediaId}.${ext}`;
        const fileDest = path.join(galSubdirPath, fileName);
        const relPath = path.relative(outDir, fileDest).replace(/\\/g, '/');

        const dl = await downloadFile(imgUrl, fileDest);
        if (dl.success || dl.skipped) {
          mediaFiles.push({
            filename: fileName,
            local_path: relPath,
            original_url: imgUrl,
            media_id: mediaId,
            size_bytes: dl.size || 0
          });
        }
      }
      console.log(`${indexStr} (${pct}%) [Hilo ${workerId}] Galería [${basic.id}]: ${mediaFiles.length} fotos -> "${galSubdirName}/"`);

    } else if (isVideo) {
      postType = 'video';
      const redditVideo = (enriched.media && enriched.media.reddit_video) ||
                          (enriched.secure_media && enriched.secure_media.reddit_video);

      let videoUrl = redditVideo ? redditVideo.fallback_url : '';
      if (!videoUrl && postUrl.includes('v.redd.it')) {
        const hashMatch = postUrl.match(/v\.redd\.it\/([a-zA-Z0-9]+)/);
        if (hashMatch) {
          videoUrl = `https://v.redd.it/${hashMatch[1]}/DASH_720.mp4`;
        }
      }

      if (videoUrl) {
        const vidFileName = `${basic.id}_${postSlug}.mp4`;
        const vidDest = path.join(dirMediaVid, vidFileName);
        const relPath = path.relative(outDir, vidDest).replace(/\\/g, '/');

        const dl = await downloadFile(videoUrl, vidDest);
        if (dl.success || dl.skipped) {
          mediaFiles.push({
            filename: vidFileName,
            local_path: relPath,
            original_url: videoUrl,
            mime_type: 'video/mp4',
            size_bytes: dl.size || 0
          });
          console.log(`${indexStr} (${pct}%) [Hilo ${workerId}] Video [${basic.id}]: ${((dl.size || 0) / (1024 * 1024)).toFixed(2)} MB -> ${vidFileName}`);
        } else {
          console.warn(`${indexStr} (${pct}%) [Hilo ${workerId}] Video [${basic.id}]: No se pudo bajar (${dl.error})`);
        }
      }

    } else if (postUrl.includes('i.redd.it') || postUrl.includes('i.imgur.com') || /\.(jpg|jpeg|png|gif|webp)$/i.test(postUrl.split('?')[0])) {
      postType = 'image';
      const ext = getExtension(postUrl);
      const imgFileName = `${basic.id}_${postSlug}.${ext}`;
      const imgDest = path.join(dirMediaImg, imgFileName);
      const relPath = path.relative(outDir, imgDest).replace(/\\/g, '/');

      const dl = await downloadFile(postUrl, imgDest);
      if (dl.success || dl.skipped) {
        mediaFiles.push({
          filename: imgFileName,
          local_path: relPath,
          original_url: postUrl,
          size_bytes: dl.size || 0
        });
        console.log(`${indexStr} (${pct}%) [Hilo ${workerId}] Imagen [${basic.id}]: ${((dl.size || 0) / 1024).toFixed(1)} KB -> ${imgFileName}`);
      } else {
        console.warn(`${indexStr} (${pct}%) [Hilo ${workerId}] Imagen [${basic.id}]: Error (${dl.error})`);
      }

    } else if (isSelf) {
      postType = 'text';
      console.log(`${indexStr} (${pct}%) [Hilo ${workerId}] Texto [${basic.id}]: Guardado (${postSlug}.md)`);

    } else {
      postType = 'link';
      console.log(`${indexStr} (${pct}%) [Hilo ${workerId}] Enlace [${basic.id}]: ${postUrl.substring(0, 50)}...`);
    }

    return {
      id: basic.id,
      title: basic.title,
      author: basic.author,
      created_utc: basic.created_utc,
      date_art: basic.date_art,
      flair: basic.flair,
      score: basic.score,
      permalink: basic.permalink,
      original_url: basic.url,
      post_type: postType,
      selftext: selftext,
      media_base_dir: outDirNorm,
      text_file_path: textFilePath,
      media_files: mediaFiles,
      num_comments_declarados: basic.num_comments || 0
    };
  }

  async function worker(workerId) {
    while (!stopping) {
      const i = nextIndex++;
      if (i >= postsData.length) break;

      const basic = postsData[i];
      if (processedMap.has(basic.id)) continue;

      const entry = await processSinglePost(basic, i, workerId);
      processedMap.set(basic.id, entry);
      newlyCompleted++;

      if (newlyCompleted % 10 === 0) {
        saveCheckpoint();
      }

      await sleep(PER_WORKER_DELAY_MS);
    }
  }

  const workerPromises = [];
  for (let w = 1; w <= concurrency; w++) {
    workerPromises.push(worker(w));
  }
  await Promise.all(workerPromises);

  const durationSec = ((Date.now() - startTime) / 1000).toFixed(1);

  // Vincular comentarios existentes (primero en la misma carpeta del dataset, luego raíz)
  const commentsCandidates = [
    path.join(inputDir || '.', `${baseName}_comentarios.json`),
    `${baseName}_comentarios.json`,
    path.join('..', `${baseName}_comentarios.json`)
  ];
  const commentsMap = new Map();
  for (const cand of commentsCandidates) {
    if (fs.existsSync(cand)) {
      try {
        const fSize = fs.statSync(cand).size;
        const cData = fSize >= 300 * 1024 * 1024
          ? await readJsonArrayStream(cand)
          : JSON.parse(fs.readFileSync(cand, 'utf-8'));
        if (Array.isArray(cData)) {
          for (const item of cData) {
            if (item.post_id) commentsMap.set(item.post_id, item.comments || []);
          }
          console.log(`\n[Comentarios vinculados]: ${commentsMap.size} hilos desde "${cand}".`);
          break;
        }
      } catch (e) {
        console.warn(`Aviso: No se pudo leer "${cand}" (${e.message}).`);
      }
    }
  }

  // Reconstruir masterPosts en el orden original y recalcular estadísticas globales
  const stats = {
    totalPosts: postsData.length,
    textPostsSaved: 0,
    imagesDownloaded: 0,
    galleriesDownloaded: 0,
    galleryImagesDownloaded: 0,
    videosDownloaded: 0,
    externalLinks: 0,
    totalBytes: 0
  };

  const masterPosts = [];
  for (const basic of postsData) {
    const entry = processedMap.get(basic.id);
    if (!entry) continue;

    if (entry.text_file_path) stats.textPostsSaved++;
    if (entry.post_type === 'image' && entry.media_files.length > 0) stats.imagesDownloaded++;
    if (entry.post_type === 'gallery') {
      stats.galleriesDownloaded++;
      stats.galleryImagesDownloaded += entry.media_files.length;
    }
    if (entry.post_type === 'video' && entry.media_files.length > 0) stats.videosDownloaded++;
    if (entry.post_type === 'link') stats.externalLinks++;
    for (const mf of (entry.media_files || [])) {
      stats.totalBytes += (mf.size_bytes || 0);
    }

    const postComments = commentsMap.get(entry.id) || [];
    masterPosts.push({
      ...entry,
      comments_count: postComments.length,
      comments: postComments
    });
  }

  // FASE 3: Guardar master.json en streaming y resumen
  console.log('\n--- FASE 3: Generando archivo maestro de reconstrucción (streaming) ---');

  const masterPath = path.join(outDir, 'master.json');
  await writeJsonArrayStream(masterPath, masterPosts);

  const summaryPath = path.join(outDir, 'resumen_descargas.json');
  const summaryData = {
    dataset_origen: inputFile,
    fecha_proceso: new Date().toISOString(),
    hilos_utilizados: concurrency,
    duracion_segundos: Number(durationSec),
    estadisticas: {
      ...stats,
      totalMB: (stats.totalBytes / (1024 * 1024)).toFixed(2)
    }
  };
  fs.writeFileSync(summaryPath, JSON.stringify(summaryData, null, 2), 'utf-8');

  // Limpiar checkpoint si se completó el 100%
  if (fs.existsSync(checkpointFile) && processedMap.size === postsData.length) {
    fs.unlinkSync(checkpointFile);
  }

  console.log('========================================================');
  console.log('            DESCARGA Y ARCHIVADO COMPLETADO             ');
  console.log('========================================================');
  console.log(`Publicaciones procesadas:       ${masterPosts.length}`);
  console.log(`Posts de texto guardados (.md):  ${stats.textPostsSaved}`);
  console.log(`Imágenes individuales bajadas:   ${stats.imagesDownloaded}`);
  console.log(`Galerías completas bajadas:      ${stats.galleriesDownloaded} (${stats.galleryImagesDownloaded} fotos)`);
  console.log(`Videos MP4 descargados:          ${stats.videosDownloaded}`);
  console.log(`Enlaces externos registrados:    ${stats.externalLinks}`);
  console.log(`Espacio total ocupado en disco:  ${summaryData.estadisticas.totalMB} MB`);
  console.log(`Hilos concurrentes utilizados:   ${concurrency} (${durationSec}s)`);
  console.log(`\nArchivo Maestro generado:`);
  console.log(`  -> ${masterPath}`);
  console.log('========================================================\n');
}

module.exports = {
  sanitizeFilename,
  parseArgs,
  discoverPostJsonFiles,
  readJsonArrayStream,
  writeJsonArrayStream,
  getExtension,
  main
};

if (require.main === module) {
  main().catch(err => {
    console.error('\nError fatal:', err);
    process.exit(1);
  });
}
