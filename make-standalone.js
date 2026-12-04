/* Builds standalone.html: a single self-contained file (CSS + all JS + icon inlined). No service worker / manifest
   (those need separate files), but it still works offline once saved/opened, and localStorage works the same.
   Usage: node make-standalone.js */
const fs = require('fs'), path = require('path');
const d = __dirname, rd = f => fs.readFileSync(path.join(d, f), 'utf8');
let html = rd('index.html');
// fonts are self-hosted woff2 files; inline them as data URIs so the single file works offline on its own
function inlineFonts(css) {
  return css.replace(/url\('(fonts\/[^']+\.(?:woff2|ttf))'\)/g, (m, f) => {
    const mime = f.endsWith('.ttf') ? 'font/ttf' : 'font/woff2';
    return `url('data:${mime};base64,${fs.readFileSync(path.join(d, f)).toString('base64')}')`;
  });
}
const icon = 'data:image/png;base64,' + fs.readFileSync(path.join(d, 'icons/icon-192.png')).toString('base64');
const apple = 'data:image/png;base64,' + fs.readFileSync(path.join(d, 'icons/apple-touch-icon.png')).toString('base64');
html = html.replace(/<link rel="manifest"[^>]*>\n?/, '')
  .replace(/<link rel="icon"[^>]*>/, `<link rel="icon" href="${icon}" type="image/png">`)
  .replace(/<link rel="apple-touch-icon"[^>]*>/, `<link rel="apple-touch-icon" href="${apple}">`)
  .replace(/<link rel="stylesheet" href="style.css">/, () => '<style>\n' + inlineFonts(rd('style.css')) + '\n</style>')
  .replace(/<script src="([^"]+)"><\/script>/g, (m, f) => {
    const js = rd(f);
    if (/<\/script/i.test(js)) throw new Error(f + ' contains </script');
    return '<script>\n' + js + '\n</script>';
  });
fs.writeFileSync(path.join(d, 'standalone.html'), html);
console.log('standalone.html', Math.round(html.length / 1024) + ' KB');
