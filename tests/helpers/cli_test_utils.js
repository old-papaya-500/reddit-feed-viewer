// cli_test_utils.js - Utilidades compartidas para pruebas unitarias, E2E por CLI y modo interactivo (Node puro)
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const RELEASE_DIR = path.resolve(__dirname, '..', '..');
const PRELOAD_PATH = path.join(__dirname, 'mock_fetch_preload.js');

/**
 * Inicia un servidor HTTP mock local en 127.0.0.1:0 para interceptar llamadas fetch() de los scripts.
 * El handler recibe (targetUrl, req, res, ctx) donde ctx.attempt es el contador 1-based de esa URL.
 */
function startMockServer(handler) {
  return new Promise((resolve, reject) => {
    const requests = [];
    const hitCounts = new Map();

    const server = http.createServer(async (req, res) => {
      const targetUrl = req.headers['x-mock-target-url'] || req.url;
      const attempt = (hitCounts.get(targetUrl) || 0) + 1;
      hitCounts.set(targetUrl, attempt);
      requests.push({ url: targetUrl, method: req.method, attempt });

      try {
        await handler(targetUrl, req, res, { attempt, requests });
        if (!res.writableEnded) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unhandled mock URL', url: targetUrl }));
        }
      } catch (err) {
        if (!res.writableEnded) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: err.message }));
        }
      }
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const proxyUrl = `http://127.0.0.1:${addr.port}/`;
      resolve({
        port: addr.port,
        proxyUrl,
        requests,
        close: () => new Promise(res => server.close(() => res()))
      });
    });
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function sendBinary(res, status, buffer, contentType = 'image/jpeg') {
  res.writeHead(status, { 'content-type': contentType });
  res.end(buffer);
}

function sendNetworkError(res) {
  res.writeHead(599, { 'x-mock-network-error': '1' });
  res.end();
}

/**
 * Ejecuta un script CLI en subproceso asíncrono (compatible con servidor mock local e inyección de stdin).
 */
function runScript(scriptNameOrPath, args = [], opts = {}) {
  const scriptPath = path.isAbsolute(scriptNameOrPath)
    ? scriptNameOrPath
    : path.join(RELEASE_DIR, scriptNameOrPath);

  const env = Object.assign({}, process.env, opts.env || {});
  const nodeArgs = [];

  if (opts.proxyUrl || opts.fastTimers) {
    nodeArgs.push('--require', PRELOAD_PATH);
  }
  if (opts.proxyUrl) {
    env.REDDIT_TEST_PROXY_URL = opts.proxyUrl;
    if (opts.fastTimers !== false) {
      env.REDDIT_TEST_FAST_TIMERS = '1';
    }
  } else if (opts.fastTimers) {
    env.REDDIT_TEST_FAST_TIMERS = '1';
  }

  nodeArgs.push(scriptPath, ...args);

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, nodeArgs, {
      cwd: opts.cwd || RELEASE_DIR,
      env,
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timeoutMs = opts.timeoutMs || 15000;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGKILL'); } catch (_) {}
      reject(new Error(`Timeout (${timeoutMs}ms) ejecutando ${path.basename(scriptPath)} ${args.join(' ')}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
    }, timeoutMs);

    const pendingLines = opts.stdinLines !== undefined
      ? (Array.isArray(opts.stdinLines) ? [...opts.stdinLines] : String(opts.stdinLines).split(/\r?\n/))
      : null;

    let stdinSendTimer = null;
    function scheduleNextStdinLine() {
      if (!pendingLines || child.stdin.destroyed || child.stdin.writableEnded) return;
      if (stdinSendTimer) clearTimeout(stdinSendTimer);
      stdinSendTimer = setTimeout(() => {
        if (child.stdin.destroyed || child.stdin.writableEnded) return;
        if (pendingLines.length > 0) {
          const next = pendingLines.shift();
          child.stdin.write(`${next}\n`);
        } else {
          child.stdin.end();
        }
      }, 15);
    }

    child.stdout.on('data', chunk => {
      stdout += chunk.toString('utf-8');
      if (pendingLines) scheduleNextStdinLine();
    });
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf-8'); });

    child.on('error', err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (stdinSendTimer) clearTimeout(stdinSendTimer);
      reject(err);
    });

    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (stdinSendTimer) clearTimeout(stdinSendTimer);
      resolve({ code, signal, stdout, stderr });
    });

    if (!pendingLines) {
      child.stdin.end();
    }
  });
}

async function withTempDir(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = {
  RELEASE_DIR,
  PRELOAD_PATH,
  startMockServer,
  sendJson,
  sendBinary,
  sendNetworkError,
  runScript,
  withTempDir
};
