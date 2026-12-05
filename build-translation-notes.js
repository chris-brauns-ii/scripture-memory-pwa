/* Build-time helper (not shipped to the phone's runtime beyond its output): writes translation-notes.js.
   For every library verse it fetches the OTHER translation (ESV <-> NIV) from biblegateway.com, then keeps only the
   content words that one translation uses and the other does not for that verse. The other translation's full text is
   cached outside the repo (../scripture-memory-data/) and is never committed or shipped; the output is word lists only.
   sm-v25: besides the set difference, the two texts are aligned word by word (Levenshtein, words with the same stem count as equal),
   and each differing stretch is kept as a pair, e.g. NIV "what you can bear" <-> ESV "your ability". VARIANTS adds other common
   wordings seen in real attempts (not ESV or NIV), with their source.
   Usage: node build-translation-notes.js */
const fs = require('fs'), path = require('path');
const G = require('./grading.js');
global.window = {};
eval(fs.readFileSync(path.join(__dirname, 'library-verses.js'), 'utf8'));
const cacheDir = path.join(__dirname, '..', 'scripture-memory-data');
fs.mkdirSync(cacheDir, { recursive: true });
const cacheFile = path.join(cacheDir, 'other-translation.json');
const cache = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, 'utf8')) : {};
const STOP = new Set('a an and the of to in on for is are was were be been it its that this these those but he him his she her they them their i me my you your we us our with by as so not or at from who whom which what when then there if than into out up all shall will do does did have has had no nor'.split(' '));
const unesc = s => s.replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n)).replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lsquo;|&rsquo;/g, "'").replace(/&ldquo;|&rdquo;/g, '"').replace(/&nbsp;/g, ' ');
async function fetchText(ref, version) {
  const key = version + '|' + ref;
  if (cache[key]) return cache[key];
  const url = 'https://www.biblegateway.com/passage/?search=' + encodeURIComponent(ref) + '&version=' + version;
  const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' } });
  const h = await r.text();
  const m = /<meta property="og:description" content="([^"]+)"/.exec(h);
  if (!m) throw new Error('no text for ' + ref + ' ' + version);
  cache[key] = unesc(m[1]);
  fs.writeFileSync(cacheFile, JSON.stringify(cache, null, 1));
  await new Promise(r => setTimeout(r, 350));
  return cache[key];
}
// Other common wordings Chris has actually said, keyed by library ref and the card's translation. Source noted per entry.
const VARIANTS = {
  'Proverbs 25:28': { NIV: [{ heard: 'down', target: 'through', label: 'KJV' }] }   // KJV: "like a city that is broken down, and without walls"
};
const isContent = t => !STOP.has(t) && t.length > 2;
function alignPairs(aText, bText) {
  const A = G.normalize(aText, {}), B = G.normalize(bText, {}), n = A.length, m = B.length;
  const eq = (x, y) => x === y || G.stem(x) === G.stem(y);
  const D = [];
  for (let i = 0; i <= n; i++) { D.push(new Array(m + 1).fill(0)); D[i][0] = i; }
  for (let j = 0; j <= m; j++) D[0][j] = j;
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) D[i][j] = Math.min(D[i - 1][j - 1] + (eq(A[i - 1], B[j - 1]) ? 0 : 1), D[i - 1][j] + 1, D[i][j - 1] + 1);
  const ops = []; let i = n, j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && D[i][j] === D[i - 1][j - 1] + (eq(A[i - 1], B[j - 1]) ? 0 : 1)) { ops.push(eq(A[i - 1], B[j - 1]) ? { t: 'm' } : { t: 'x', a: A[i - 1], b: B[j - 1] }); i--; j--; }
    else if (i > 0 && D[i][j] === D[i - 1][j] + 1) { ops.push({ t: 'x', a: A[i - 1] }); i--; }
    else { ops.push({ t: 'x', b: B[j - 1] }); j--; }
  }
  ops.reverse();
  const blocks = []; let cur = null;
  for (const o of ops) {
    if (o.t === 'm') { cur = null; continue; }
    if (!cur) { cur = { a: [], b: [] }; blocks.push(cur); }
    if (o.a) cur.a.push(o.a); if (o.b) cur.b.push(o.b);
  }
  // a word on both sides of a stretch only moved (word order), so it is not a wording difference
  return blocks.map(b => {
    const sa = new Set(b.a.map(G.stem)), sb = new Set(b.b.map(G.stem));
    return { a: [...new Set(b.a.filter(w => isContent(w) && !sb.has(G.stem(w))))], b: [...new Set(b.b.filter(w => isContent(w) && !sa.has(G.stem(w))))] };
  }).filter(b => b.a.length || b.b.length);
}
const content = text => new Set(G.normalize(text, {}).filter(t => !STOP.has(t) && t.length > 2));
(async () => {
  const out = {};
  for (const v of window.LIBRARY_VERSES) {
    const have = v.translation === 'NIV' ? 'NIV' : 'ESV', other = have === 'NIV' ? 'ESV' : 'NIV';
    const otherText = await fetchText(v.ref, other);
    const a = content(v.text), b = content(otherText);
    const onlyHave = [...a].filter(w => !b.has(w)).sort(), onlyOther = [...b].filter(w => !a.has(w)).sort();
    const pairs = alignPairs(v.text, otherText).map(b => ({ [have]: b.a, [other]: b.b }));
    out[v.ref] = { [have]: onlyHave, [other]: onlyOther };
    if (pairs.length) out[v.ref].pairs = pairs;
    if (VARIANTS[v.ref]) out[v.ref].variants = VARIANTS[v.ref];
    console.log(v.ref, '|', have + ' only:', onlyHave.join(' '), '|', other + ' only:', onlyOther.join(' '));
  }
  const body = '/* Words one translation uses and the other does not, per library verse (ESV vs NIV). Word lists only, no verse text.\n   Generated by build-translation-notes.js; used to say "That\'s the NIV wording" when a miss matches the other translation.\n   pairs: aligned differing stretches; variants: other common wordings (e.g. KJV) seen in real attempts. */\nwindow.TRANSLATION_NOTES = ' + JSON.stringify(out) + ';\n';
  fs.writeFileSync(path.join(__dirname, 'translation-notes.js'), body);
  console.log('wrote translation-notes.js', body.length, 'bytes for', Object.keys(out).length, 'verses');
})().catch(e => { console.error(e); process.exit(1); });
