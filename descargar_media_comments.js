#!/usr/bin/env node
// descargar_media_comments.js - Descargador Concurrente de Imágenes/GIFs en Comentarios (Paso Opcional)
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const USER_AGENT = 'reddit-comment-media-archiver/1.0 (pure nodejs)';
const DEFAULT_CONCURRENCY = 4;
const MAX_CONCURRENCY = 8;
const PER_WORKER_DELAY_MS = 150;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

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
Uso de descargar_media_comments.js (Paso Opcional - Multimedia en Comentarios):

  1) Modo Interactivo (sin argumentos):
     node descargar_media_comments.js

  2) Modo con Argumentos:
     node descargar_media_comments.js --input <archivo_comentarios.json> [opciones]

Opciones:
  --input <archivo>        Ruta al archivo *_comentarios.json (ej: argentina_2026_01_comentarios.json)
  --concurrency, -c <num>  Hilos de descarga en paralelo (por defecto: ${DEFAULT_CONCURRENCY}, máx: ${MAX_CONCURRENCY})
  --outdir <carpeta>       Directorio base de salida (por defecto: descargas/<dataset>/)
  --limit <num>            Límite opcional de comentarios con media a descargar (ideal para pruebas)
  --help, -h               Muestra este mensaje de ayuda

Reanudación automática:
  Podés frenar con Ctrl+C en cualquier momento. Se guardará .<nombre>_descarga_comments_checkpoint.json
  y al relanzarlo continuará desde donde quedó. El manifiesto media_comments.json se integra
  automáticamente al ejecutar consolidar_perfiles.js.
`);
}

// Busca archivos *_comentarios.json en el directorio actual y dentro de resultados/
function discoverCommentJsonFiles() {
  const found = [];
  const isCommFile = (name) =>
    name.endsWith('.json') &&
    name.includes('_comentarios') &&
    !name.includes('checkpoint') &&
    !name.startsWith('.');

  for (const f of fs.readdirSync('.')) {
    if (isCommFile(f) && fs.statSync(f).isFile()) found.push(f);
  }
  if (fs.existsSync('resultados') && fs.statSync('resultados').isDirectory()) {
    for (const entry of fs.readdirSync('resultados', { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'consolidados' || entry.name.startsWith('.')) continue;
      const subDir = path.join('resultados', entry.name);
      for (const f of fs.readdirSync(subDir)) {
        const full = path.join(subDir, f);
        if (isCommFile(f) && fs.statSync(full).isFile()) found.push(full);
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

// Lector JSON en streaming para archivos *_comentarios.json >300 MB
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

async function fetchBinaryWithRetry(url, maxRetries = 4) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
      if (res.status === 200) {
        const arrayBuffer = await res.arrayBuffer();
        return { ok: true, buffer: Buffer.from(arrayBuffer), contentType: res.headers.get('content-type') || '' };
      }
      if (res.status === 404 || res.status === 403 || res.status === 410) {
        return { ok: false, status: res.status };
      }
      if (res.status === 422 || res.status === 429 || res.status >= 500) {
        const wait = Math.min(attempt * 4, 25);
        await sleep(wait * 1000);
        continue;
      }
      return { ok: false, status: res.status };
    } catch (err) {
      const wait = Math.min(attempt * 3, 20);
      await sleep(wait * 1000);
    }
  }
  return { ok: false, error: 'Max retries reached' };
}

function getExtension(url, mimeType = '') {
  const mt = (mimeType || '').toLowerCase();
  if (mt.includes('image/png')) return 'png';
  if (mt.includes('image/gif')) return 'gif';
  if (mt.includes('image/webp')) return 'webp';
  if (mt.includes('image/jpeg') || mt.includes('image/jpg')) return 'jpg';
  if (mt.includes('video/mp4')) return 'mp4';

  const cleanUrl = url.split('?')[0];
  const extMatch = cleanUrl.match(/\.([a-zA-Z0-9]{3,4})$/);
  if (extMatch) {
    const e = extMatch[1].toLowerCase();
    if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'mp4'].includes(e)) return e === 'jpeg' ? 'jpg' : e;
  }
  return 'jpg';
}

// Extrae URLs de imágenes/GIFs de un comentario (media_urls nativos + links directos en body)
const URL_REGEX = /https?:\/\/[^\s)\]>"'`]+/gi;
const GIPHY_TOKEN_REGEX = /!\[(?:gif|img)\]\(giphy\|([A-Za-z0-9_-]+)(?:\|[A-Za-z0-9_-]+)?\)/gi;

function isDirectMediaUrl(rawUrl) {
  const lower = rawUrl.toLowerCase();
  const clean = lower.split('?')[0];
  if (/\.(jpg|jpeg|png|gif|webp|mp4)$/.test(clean)) return true;
  if (lower.includes('i.redd.it/') || lower.includes('preview.redd.it/') || lower.includes('i.imgur.com/')) return true;
  if (lower.includes('giphy.com/media/')) return true;
  return false;
}

function extractUrlsFromComment(comment) {
  const urls = [];
  const seen = new Set();

  const addUrl = (u) => {
    if (!u || typeof u !== 'string') return;
    const clean = u.replace(/&amp;/g, '&').replace(/[.,;!?]+$/, '').trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      urls.push(clean);
    }
  };

  // 1. URLs ya extraídas de media_metadata por scrapear_comentarios*.js
  const hasNativeMediaUrls = Array.isArray(comment.media_urls) && comment.media_urls.length > 0;
  if (hasNativeMediaUrls) {
    for (const u of comment.media_urls) addUrl(u);
  }

  // 2. URLs directas pegadas en el cuerpo (+ fallback de tokens Giphy si el JSON no traía media_urls)
  const body = comment.body || comment.cuerpo || '';
  if (body) {
    if (!hasNativeMediaUrls) {
      GIPHY_TOKEN_REGEX.lastIndex = 0;
      let gMatch;
      while ((gMatch = GIPHY_TOKEN_REGEX.exec(body)) !== null) {
        addUrl(`https://i.giphy.com/media/${gMatch[1]}/giphy.gif`);
      }
    }
    const matches = body.match(URL_REGEX);
    if (matches) {
      for (const m of matches) {
        if (isDirectMediaUrl(m)) addUrl(m);
      }
    }
  }

  return urls;
}

async function downloadFile(url, destPathWithoutExt) {
  // Si ya existe en disco con alguna extensión conocida, saltear de inmediato
  const knownExts = ['jpg', 'png', 'gif', 'webp', 'mp4'];
  for (const ext of knownExts) {
    const candidate = `${destPathWithoutExt}.${ext}`;
    if (fs.existsSync(candidate)) {
      const stat = fs.statSync(candidate);
      if (stat.size > 0) {
        return { skipped: true, finalPath: candidate, size: stat.size, ext };
      }
    }
  }

  const res = await fetchBinaryWithRetry(url, 4);
  if (res.ok && res.buffer && res.buffer.length > 0) {
    // Validar que no sea una página HTML de error disfrazada de 200
    if (res.contentType && res.contentType.toLowerCase().includes('text/html')) {
      return { success: false, error: 'HTML response' };
    }
    const ext = getExtension(url, res.contentType);
    const finalPath = `${destPathWithoutExt}.${ext}`;
    fs.mkdirSync(path.dirname(finalPath), { recursive: true });
    fs.writeFileSync(finalPath, res.buffer);
    return { success: true, finalPath, size: res.buffer.length, ext, contentType: res.contentType };
  }
  return { success: false, error: res.status || res.error };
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
    console.warn(`[Aviso]: Concurrencia de ${concurrency} limitada a ${MAX_CONCURRENCY}.`);
    concurrency = MAX_CONCURRENCY;
  }

  if (!inputFile) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    console.log('========================================================');
    console.log('  Descargador Concurrente de Imágenes en Comentarios    ');
    console.log('========================================================\n');

    const currentFiles = discoverCommentJsonFiles();

    if (currentFiles.length === 0) {
      console.log('No se encontraron archivos *_comentarios.json en el directorio actual ni en resultados/.');
      inputFile = await askValidated(
        rl,
        'Ingresá la ruta del archivo JSON de comentarios',
        '',
        (v) => (v && fs.existsSync(v) ? v : null),
        'El archivo indicado no existe. Verificá la ruta.'
      );
    } else {
      console.log('Archivos de comentarios disponibles detectados:');
      currentFiles.forEach((f, idx) => console.log(`  ${idx + 1}) ${f}`));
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

  const parsedInput = path.parse(inputFile);
  const baseName = parsedInput.name;
  const inputDir = parsedInput.dir;
  const datasetName = baseName.replace(/_comentarios$/, '');
  const outDir = customOutDir || (inputDir && inputDir !== '.' ? inputDir : path.join('resultados', datasetName));
  const outDirNorm = outDir.replace(/\\/g, '/');
  const dirMediaComments = path.join(outDir, 'media', 'comentarios');
  const checkpointFile = path.join(outDir, `.${baseName}_descarga_comments_checkpoint.json`);

  fs.mkdirSync(dirMediaComments, { recursive: true });

  console.log(`\nLeyendo "${inputFile}"...`);
  let postsWithComments;
  try {
    const fSize = fs.statSync(inputFile).size;
    if (fSize >= 300 * 1024 * 1024) {
      console.log(`Archivo grande detectado (${(fSize / (1024 * 1024)).toFixed(1)} MB), leyendo en streaming...`);
      postsWithComments = await readJsonArrayStream(inputFile);
    } else {
      postsWithComments = JSON.parse(fs.readFileSync(inputFile, 'utf-8'));
    }
    if (!Array.isArray(postsWithComments)) throw new Error('El JSON no contiene un array.');
  } catch (err) {
    console.error(`Error al leer "${inputFile}": ${err.message}`);
    process.exit(1);
  }

  // Extraer cola de comentarios que contengan al menos una URL de imagen/GIF
  const tasks = [];
  let totalCommentsScanned = 0;

  for (const postEntry of postsWithComments) {
    const postId = postEntry.post_id || postEntry.id || 'post';
    const comments = Array.isArray(postEntry.comments) ? postEntry.comments : [];
    for (const c of comments) {
      totalCommentsScanned++;
      if (!c || !c.id) continue;
      const urls = extractUrlsFromComment(c);
      if (urls.length > 0) {
        tasks.push({
          comment_id: c.id,
          post_id: postId,
          author: c.author || '[deleted]',
          urls
        });
      }
    }
  }

  let activeTasks = tasks;
  if (limit > 0 && limit < activeTasks.length) {
    console.log(`Límite activado: se procesarán los primeros ${limit} comentarios con imágenes.`);
    activeTasks = activeTasks.slice(0, limit);
  }

  // Cargar checkpoint si existe
  const processedMap = new Map();
  if (fs.existsSync(checkpointFile)) {
    try {
      const cpList = JSON.parse(fs.readFileSync(checkpointFile, 'utf-8'));
      if (Array.isArray(cpList)) {
        for (const item of cpList) {
          if (item && item.comment_id) processedMap.set(item.comment_id, item);
        }
        console.log(`[Checkpoint detectado]: Se reanudan ${processedMap.size}/${activeTasks.length} comentarios ya procesados.`);
      }
    } catch (e) {
      console.warn(`Aviso: No se pudo leer el checkpoint (${e.message}). Comenzando desde cero.`);
    }
  }

  function saveCheckpoint() {
    fs.writeFileSync(checkpointFile, JSON.stringify(Array.from(processedMap.values()), null, 2), 'utf-8');
  }

  let stopping = false;
  const handleExit = () => {
    if (stopping) return;
    stopping = true;
    if (processedMap.size > 0 && processedMap.size < activeTasks.length) {
      saveCheckpoint();
      console.log(`\n[Pausa]: Progreso guardado en "${checkpointFile}" (${processedMap.size}/${activeTasks.length} comentarios). Podés reanudar en cualquier momento.`);
    }
    process.exit(0);
  };
  process.on('SIGINT', handleExit);
  process.on('SIGTERM', handleExit);

  console.log('\n========================================================');
  console.log(`Archivo de entrada:            ${inputFile}`);
  console.log(`Comentarios escaneados:        ${totalCommentsScanned.toLocaleString()}`);
  console.log(`Comentarios con imágenes/GIFs: ${activeTasks.length.toLocaleString()} (${processedMap.size} en checkpoint)`);
  console.log(`Hilos concurrentes:            ${concurrency}`);
  console.log(`Carpeta de destino:            ${dirMediaComments}`);
  console.log('========================================================\n');

  let nextIndex = 0;
  let newlyCompleted = 0;
  const startTime = Date.now();

  async function worker(workerId) {
    while (!stopping) {
      const i = nextIndex++;
      if (i >= activeTasks.length) break;

      const task = activeTasks[i];
      if (processedMap.has(task.comment_id)) continue;

      const idxStr = `[${i + 1}/${activeTasks.length}]`;
      const pct = (((i + 1) / activeTasks.length) * 100).toFixed(1);
      const downloadedFiles = [];

      for (let uIdx = 0; uIdx < task.urls.length; uIdx++) {
        const url = task.urls[uIdx];
        const baseFile = path.join(dirMediaComments, `${task.post_id}_${task.comment_id}_${uIdx + 1}`);
        const dl = await downloadFile(url, baseFile);
        if (dl.success || dl.skipped) {
          const relPath = path.relative(outDir, dl.finalPath).replace(/\\/g, '/');
          downloadedFiles.push({
            filename: path.basename(dl.finalPath),
            local_path: relPath,
            original_url: url,
            size_bytes: dl.size || 0
          });
        }
      }

      const record = {
        tipo: 'comment_media',
        comment_id: task.comment_id,
        post_id: task.post_id,
        author: task.author,
        media_base_dir: outDirNorm,
        media_files: downloadedFiles
      };

      processedMap.set(task.comment_id, record);
      newlyCompleted++;

      if (downloadedFiles.length > 0) {
        const kb = (downloadedFiles.reduce((acc, f) => acc + (f.size_bytes || 0), 0) / 1024).toFixed(1);
        console.log(`${idxStr} (${pct}%) [Hilo ${workerId}] Comentario ${task.comment_id}: ${downloadedFiles.length}/${task.urls.length} archivo(s) (${kb} KB)`);
      } else {
        console.warn(`${idxStr} (${pct}%) [Hilo ${workerId}] Comentario ${task.comment_id}: No se pudo descargar (${task.urls.length} URL(s))`);
      }

      if (newlyCompleted % 20 === 0) {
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

  // Construir manifiesto final ordenado (solo entradas con al menos 1 archivo descargado)
  const manifest = [];
  let totalFiles = 0;
  let totalBytes = 0;

  for (const task of activeTasks) {
    const rec = processedMap.get(task.comment_id);
    if (rec && Array.isArray(rec.media_files) && rec.media_files.length > 0) {
      manifest.push(rec);
      totalFiles += rec.media_files.length;
      for (const mf of rec.media_files) totalBytes += (mf.size_bytes || 0);
    }
  }

  const manifestPath = path.join(outDir, 'media_comments.json');
  await writeJsonArrayStream(manifestPath, manifest);

  const summaryPath = path.join(outDir, 'resumen_descargas_comentarios.json');
  const summaryData = {
    dataset_origen: inputFile,
    fecha_proceso: new Date().toISOString(),
    hilos_utilizados: concurrency,
    duracion_segundos: Number(durationSec),
    estadisticas: {
      comentarios_escaneados: totalCommentsScanned,
      comentarios_con_media_detectados: activeTasks.length,
      comentarios_con_media_descargados: manifest.length,
      archivos_descargados: totalFiles,
      totalBytes,
      totalMB: (totalBytes / (1024 * 1024)).toFixed(2)
    }
  };
  fs.writeFileSync(summaryPath, JSON.stringify(summaryData, null, 2), 'utf-8');

  if (fs.existsSync(checkpointFile) && processedMap.size === activeTasks.length) {
    fs.unlinkSync(checkpointFile);
  }

  console.log('\n========================================================');
  console.log('      DESCARGA DE MEDIA EN COMENTARIOS COMPLETADA       ');
  console.log('========================================================');
  console.log(`Comentarios con imágenes/GIFs:   ${manifest.length} / ${activeTasks.length}`);
  console.log(`Archivos descargados:            ${totalFiles}`);
  console.log(`Espacio total ocupado en disco:  ${summaryData.estadisticas.totalMB} MB`);
  console.log(`Hilos concurrentes utilizados:   ${concurrency} (${durationSec}s)`);
  console.log(`\nManifiesto generado (compatible con consolidar_perfiles.js):`);
  console.log(`  -> ${manifestPath}`);
  console.log('========================================================\n');
}

module.exports = {
  parseArgs,
  discoverCommentJsonFiles,
  readJsonArrayStream,
  writeJsonArrayStream,
  getExtension,
  isDirectMediaUrl,
  extractUrlsFromComment,
  main
};

if (require.main === module) {
  main().catch(err => {
    console.error('\nError fatal:', err);
    process.exit(1);
  });
}
