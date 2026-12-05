/* node:test custom reporter: writes one NDJSON event per finished test to the file given by
   --test-reporter-destination (the dashboard tails it). Used next to the stock `spec` reporter. */
module.exports = async function* (source) {
  for await (const ev of source) {
    if (ev.type !== 'test:pass' && ev.type !== 'test:fail') continue;
    const d = ev.data || {};
    if (d.details && d.details.type === 'suite') continue;
    const err = d.details && d.details.error;
    let message = null;
    if (err) {
      const cause = err.cause && err.cause.message ? err.cause.message : err.message;
      message = String(cause || err).slice(0, 4000);
      if (err.cause && err.cause.stack) message = String(err.cause.stack).slice(0, 4000);
    }
    yield JSON.stringify({
      name: d.name, file: d.file || null, nesting: d.nesting || 0,
      status: ev.type === 'test:fail' ? 'fail' : d.skip ? 'skip' : d.todo ? 'skip' : 'pass',
      ms: d.details ? Math.round((d.details.duration_ms || 0) * 100) / 100 : 0,
      line: d.line || null, error: message,
    }) + '\n';
  }
};
