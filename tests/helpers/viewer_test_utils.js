const fs = require('fs');
const path = require('path');
const vm = require('vm');

const VIEWER_DIR = path.resolve(__dirname, '..', '..', 'viewer');

function getViewerScriptFiles(html) {
  const source = html || fs.readFileSync(path.join(VIEWER_DIR, 'index.html'), 'utf-8');
  return [...source.matchAll(/<script\s+[^>]*src="([^"]+)"/g)].map(m => m[1]);
}

function getViewerAppScriptFiles(html) {
  return getViewerScriptFiles(html).filter(src => src.startsWith('js/'));
}

function runViewerAppInSandbox(sandbox, html) {
  const appScripts = getViewerAppScriptFiles(html);
  const ctx = vm.isContext(sandbox) ? sandbox : vm.createContext(sandbox);
  for (const rel of appScripts) {
    const code = fs.readFileSync(path.join(VIEWER_DIR, rel), 'utf-8');
    vm.runInContext(code, ctx, { filename: rel });
  }
  if (ctx.window && ctx.window.__RedditFeedViewerApp) {
    ctx.window.__testHooks = ctx.window.__RedditFeedViewerApp.fn;
  }
  return ctx;
}

module.exports = {
  VIEWER_DIR,
  getViewerScriptFiles,
  getViewerAppScriptFiles,
  runViewerAppInSandbox
};
