#!/usr/bin/env node
/* Runs an existing headless-Chrome e2e script (tests/e2e-headless.js or tests/e2e-cloud.js) unchanged, after
   1. serving the repo root on a free local port (so nobody has to start `python3 -m http.server` first), and
   2. teaching the script about Chrome installs it doesn't know (macOS app bundles, CHROME_BIN). The script file on disk
      is never modified: the extra paths are injected into an in-memory copy.
   Usage: node dashboard/lib/browser-wrapper.js tests/e2e-headless.js */
const http = require('http'), fs = require('fs'), path = require('path'), Module = require('module');
const ROOT = path.resolve(__dirname, '..', '..');
const script = path.resolve(ROOT, process.argv[2] || 'tests/e2e-headless.js');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.ico': 'image/x-icon' };

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT + path.sep) || p.startsWith('/dashboard/') || p.startsWith('/.git/')) { res.writeHead(404); return res.end(); }
  fs.readFile(f, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(buf);
  });
});
server.unref();
server.listen(0, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${server.address().port}/index.html`;
  console.log(`[dashboard] serving ${ROOT} at ${url}`);
  const chromes = [process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    '/opt/google/chrome/chrome', '/snap/bin/chromium'].filter(Boolean);
  const chrome = chromes.find(p => fs.existsSync(p));
  let src = fs.readFileSync(script, 'utf8');
  if (chrome) {
    const patched = src.replace("['/usr/bin/google-chrome',", "[" + JSON.stringify(chrome) + ", '/usr/bin/google-chrome',");
    if (patched !== src) { src = patched; console.log(`[dashboard] using Chrome at ${chrome}`); }
  }
  process.argv = [process.argv[0], script, url];
  const m = new Module(script, module);
  m.filename = script; m.paths = Module._nodeModulePaths(path.dirname(script));
  m._compile(src.replace(/^#!.*\n/, ''), script);
});
