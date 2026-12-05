/* speech.js — recognition engines: Web Speech API (primary), in-browser Whisper via transformers.js (optional).
   Both expose: Speech.listen(opts) -> session {stop(), cancel()}; results come through callbacks. */
(function (root) {
  'use strict';
  var SR = root.SpeechRecognition || root.webkitSpeechRecognition;

  // ---------------- Debug audio clip (Web Speech path) ----------------
  // Best-effort and fully isolated from recognition: its own short-lived mic stream, every call wrapped, and any failure only
  // reports through o.onClipFailure so the app can turn clip capture off for the session. Recognition never waits on it.
  var CONFLICT_RMS = 0.04;   // louder than steady cabin noise; speech into a phone mic peaks well above this
  function peakRms(samples) {
    var win = 1600, peak = 0;
    for (var i = 0; i < samples.length; i += win) {
      var n = Math.min(win, samples.length - i), s = 0;
      for (var j = 0; j < n; j++) s += samples[i + j] * samples[i + j];
      var r = Math.sqrt(s / n); if (r > peak) peak = r;
    }
    return Math.round(peak * 10000) / 10000;
  }
  function pickMime() {
    return ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].filter(function (m) { return root.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m); })[0];
  }
  function withTimeout(p, ms) { return Promise.race([p, new Promise(function (r) { setTimeout(function () { r(null); }, ms); })]); }
  function startClipRecorder(onFail) {
    var h = { started: false, failed: null, startOffsetMs: null }, t0 = Date.now(), rec = null, stream = null, chunks = [], ended = false;
    function fail(why) { if (h.failed) return; h.failed = why; try { onFail && onFail(why); } catch (e) {} closeStream(); }
    function closeStream() { if (stream) { try { stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {} stream = null; } }
    try {
      if (!root.MediaRecorder || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('MediaRecorder or getUserMedia is not available');
      navigator.mediaDevices.getUserMedia({ audio: true }).then(function (s) {
        stream = s;
        if (ended) { closeStream(); return; }
        try {
          var mime = pickMime();
          rec = new MediaRecorder(s, mime ? { mimeType: mime } : undefined);
          rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
          rec.onerror = function (e) { fail('recorder error: ' + ((e && e.error && e.error.name) || 'unknown')); };
          rec.start(250);
          h.started = true; h.startOffsetMs = Date.now() - t0;
        } catch (e) { fail('recorder could not start: ' + (e && e.name || e)); }
      }, function (e) { fail('mic not available for the clip: ' + (e && e.name || e)); });
    } catch (e) { fail(String(e && e.message || e)); }
    /** Ends the clip. Resolves {blob, mime, ms, startOffsetMs, peakRms} or null; never rejects, never waits long. */
    h.stop = function () {
      ended = true;
      if (!rec || h.failed) { closeStream(); return Promise.resolve(null); }
      var tStop = Date.now();
      return withTimeout(new Promise(function (res) {
        function fin() {
          closeStream();
          if (!chunks.length) { res(null); return; }
          var blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' }), clip = { blob: blob, mime: blob.type, ms: tStop - t0 - (h.startOffsetMs || 0), startOffsetMs: h.startOffsetMs, peakRms: null };
          // The decoded 16 kHz audio rides along (as _audio, never stored) so Whisper does not have to decode the clip a second time.
          withTimeout(toMono16k(blob).then(function (a) { clip._audio = a; return peakRms(a); }), 3000).then(function (p) { clip.peakRms = p; res(clip); }, function () { res(clip); });
        }
        try { if (rec.state === 'inactive') { fin(); return; } rec.onstop = fin; rec.stop(); } catch (e) { fin(); }
      }), 6000).catch(function () { return null; });
    };
    h.abort = function () { ended = true; try { if (rec && rec.state !== 'inactive') { rec.onstop = null; rec.stop(); } } catch (e) {} closeStream(); };
    return h;
  }

  // ---------------- Web Speech API ----------------
  function webSpeech(o) {
    var rec = new SR(), finished = false, heard = false, silenceT = null, startT = null, text = '', stopping = false, clipH = null;
    var t0 = Date.now(), firstResultMs = null, interims = [], alts = null, conf = null;
    rec.continuous = true; rec.interimResults = true; rec.lang = o.lang || 'en-US'; rec.maxAlternatives = 1;
    function finish(reason) {
      if (finished) return; finished = true;
      clearTimeout(silenceT); clearTimeout(startT);
      try { rec.abort(); } catch (e) {}
      var final = text.replace(/\s+/g, ' ').trim(), clipP = clipH ? clipH.stop() : null;
      if (clipP && !final) {
        // Nothing recognised although the clip holds speech-level audio. That alone is NOT proof the recorder starved the recogniser:
        // a recogniser stall after filler speech looks identical. Report it as a suspect; the app only turns clips off after several
        // in a row. Real recorder / audio-capture errors are reported through onClipFailure, which disables immediately.
        clipP.then(function (c) { if (c && c.peakRms > CONFLICT_RMS && c.ms > 3000 && o.onClipSuspect) o.onClipSuspect('recogniser returned nothing while the clip held speech-level audio'); });
      }
      o.onDone(final, reason, { engine: 'webspeech', reason: reason, listenMs: Date.now() - t0, firstResultMs: firstResultMs, interims: interims, alternatives: alts, confidence: conf,
        clip: clipP, clipStatus: !o.recordClip ? 'off' : !clipH ? 'off' : clipH.failed ? 'failed: ' + clipH.failed : clipH.started ? 'recorded' : 'not-started' });
    }
    function armSilence() {
      clearTimeout(silenceT);
      silenceT = setTimeout(function () { stopping = true; try { rec.stop(); } catch (e) {} setTimeout(function () { finish('silence'); }, 700); }, o.silenceMs || 1500);
    }
    rec.onstart = function () { o.onState && o.onState('listening'); };
    rec.onresult = function (ev) {
      heard = true; clearTimeout(startT);
      // Rebuild from ALL results each time (robust against Android Chrome duplicate-chunk quirks).
      var t = '';
      for (var i = 0; i < ev.results.length; i++) t += ev.results[i][0].transcript + ' ';
      text = t; o.onInterim && o.onInterim(t.trim());
      try {   // debug-only capture; must never affect recognition
        if (firstResultMs == null) firstResultMs = Date.now() - t0;
        var tt = t.trim(); if (interims.length < 30 && (!interims.length || interims[interims.length - 1].text !== tt)) interims.push({ t: Date.now() - t0, text: tt });
        var c = [], a = [];
        for (var k = 0; k < ev.results.length; k++) {
          c.push(ev.results[k][0].confidence == null ? null : Math.round(ev.results[k][0].confidence * 1000) / 1000);
          for (var m = 1; m < (ev.results[k].length || 1); m++) a.push({ result: k, transcript: ev.results[k][m].transcript, confidence: ev.results[k][m].confidence });
        }
        conf = c; alts = a.length ? a : null;
      } catch (e) {}
      armSilence();
    };
    rec.onerror = function (ev) {
      if (ev.error === 'no-speech' || ev.error === 'aborted') return;   // handled by onend / timers
      if (finished) return; finished = true; clearTimeout(silenceT); clearTimeout(startT);
      var conflict = !!(clipH && (clipH.started || clipH.failed === null) && ev.error === 'audio-capture');
      if (clipH) clipH.abort();
      if (conflict && o.onClipFailure) o.onClipFailure('recogniser reported audio-capture while the clip recorder was active');
      o.onError && o.onError(ev.error === 'not-allowed' || ev.error === 'service-not-allowed'
        ? 'Microphone / speech permission was denied. Allow it in your browser settings, or use "Type it".'
        : 'Speech recognition error: ' + ev.error, conflict ? { clipConflict: true } : undefined);
    };
    rec.onend = function () {
      if (finished) return;
      // Browsers end a "continuous" session by themselves after a pause / time limit.
      finish(heard ? 'ended' : 'no-speech');
    };
    try { rec.start(); } catch (e) { setTimeout(function () { o.onError && o.onError('Could not start the microphone: ' + e.message); }, 0); finished = true; }
    // Recognition is already running; only now try the best-effort recorder beside it.
    if (!finished && o.recordClip) { try { clipH = startClipRecorder(o.onClipFailure); } catch (e) { clipH = null; } }
    startT = setTimeout(function () { if (!heard) { try { rec.stop(); } catch (e) {} setTimeout(function () { finish('no-speech'); }, 500); } }, o.initialWaitMs || 12000);
    return {
      stop: function () { try { rec.stop(); } catch (e) {} setTimeout(function () { finish('done'); }, 700); },
      cancel: function () { finished = true; clearTimeout(silenceT); clearTimeout(startT); try { rec.abort(); } catch (e) {} if (clipH) clipH.abort(); }
    };
  }

  // ---------------- Whisper (optional) ----------------
  // Several Whisper models can be loaded side by side (sm-v26): the grading model (base.en) and the larger close-miss checker
  // (small.en). transformers.js keeps the downloaded weights in Cache Storage ('transformers-cache'), so each model downloads once.
  var pipes = {};        // model -> { pipe, loading, listeners }
  var loadStats = {};    // model -> { model, startedAt, loadMs, fromNetwork, netBytes, totalBytes, files, error, at }
  var persistent = { stream: null };
  var TRANSFORMERS_URL = 'https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2';
  var MAX_PROMPT_TOKENS = 223;   // Whisper's 448-token context: at most half (minus one) may be previous-text prompt

  function trackProgress(st, p) {
    if (!p || !p.file) return;
    var f = st.files[p.file] || (st.files[p.file] = { loaded: 0, total: 0 });
    if (p.total) f.total = p.total;
    if (p.loaded) f.loaded = p.loaded;
    var tot = 0; Object.keys(st.files).forEach(function (k) { tot += st.files[k].total || 0; });
    st.totalBytes = tot;
  }
  function loadWhisper(model, onProgress) {
    var e = pipes[model] || (pipes[model] = { pipe: null, loading: null, listeners: [] });
    if (e.pipe) return Promise.resolve(e.pipe);
    if (onProgress) e.listeners.push(onProgress);
    if (e.loading) return e.loading;
    var st = loadStats[model] = { model: model, startedAt: Date.now(), loadMs: null, fromNetwork: null, netBytes: 0, cachedBeforeBytes: null, totalBytes: 0, files: {}, error: null, at: new Date().toISOString() };
    // what was already in Cache Storage before this load tells a first download from a load out of the cache
    e.loading = cachedModelBytes(model).then(function (b) { st.cachedBeforeBytes = b; return import(TRANSFORMERS_URL); }).then(function (tf) {
      tf.env.allowLocalModels = false;
      if (root.__smModelHost) { tf.env.remoteHost = root.__smModelHost; tf.env.remotePathTemplate = '{model}/'; }   // test harness only
      return tf.pipeline('automatic-speech-recognition', model, {
        quantized: true,
        progress_callback: function (p) { trackProgress(st, p); e.listeners.forEach(function (f) { try { f(p); } catch (x) {} }); }
      });
    }).then(function (p) {
      e.pipe = p; e.loading = null; e.listeners = []; st.loadMs = Date.now() - st.startedAt;
      st.netBytes = Math.max(0, st.totalBytes - (st.cachedBeforeBytes || 0)); st.fromNetwork = st.netBytes > 1e6;
      return p;
    },
      function (err) { e.loading = null; e.listeners = []; st.error = String(err && (err.message || err.name) || err); st.loadMs = Date.now() - st.startedAt; throw err; });
    return e.loading;
  }
  /** Frees a loaded model's ONNX sessions (memory). Safe to call for a model that is not loaded. */
  function unloadWhisper(model) {
    var e = pipes[model]; delete pipes[model];
    if (e && e.pipe && e.pipe.dispose) { try { return Promise.resolve(e.pipe.dispose()).catch(function () {}); } catch (x) {} }
    return Promise.resolve();
  }
  function whisperStats(model) { var s = loadStats[model]; return s ? JSON.parse(JSON.stringify(s)) : null; }

  /** Token ids for Whisper's special tokens, read from the tokenizer (English-only and multilingual models differ). */
  function specialId(tok, name) {
    var m = tok && tok.model && tok.model.tokens_to_ids;
    var id = m && (m.get ? m.get(name) : m[name]);
    if (id == null && tok.added_tokens) tok.added_tokens.forEach(function (t) { if (t.content === name) id = t.id; });
    return id == null ? null : Number(id);
  }
  /**
   * Prompted decode: the expected verse goes in as Whisper "previous text" (<|startofprev|> prompt <|startoftranscript|> <|notimestamps|>).
   * transformers.js 2.17.2 has no prompt_ids option, so the same tokens go in as decoder_input_ids and are cut off the output.
   * The prompt keeps its last MAX_PROMPT_TOKENS tokens. Clips over 30 s are not prompted (one window only).
   */
  function promptedDecode(pipe, audio, prompt) {
    var tok = pipe.tokenizer;
    var SOP = specialId(tok, '<|startofprev|>'), SOT = specialId(tok, '<|startoftranscript|>'), NOTS = specialId(tok, '<|notimestamps|>');
    if (SOP == null || SOT == null || NOTS == null) return Promise.reject(new Error('special tokens not found'));
    if (audio.length > 30 * 16000) return Promise.reject(new Error('clip longer than 30 s; not prompted'));
    var enc = tok(' ' + String(prompt).trim(), { add_special_tokens: false }).input_ids;
    var pids = Array.from(enc.data || enc).map(Number);
    if (pids.length > MAX_PROMPT_TOKENS) pids = pids.slice(-MAX_PROMPT_TOKENS);
    var ids = [SOP].concat(pids, [SOT, NOTS]);
    return pipe.processor(audio).then(function (inp) {
      return pipe.model.generate(inp.input_features, { decoder_input_ids: ids, forced_decoder_ids: null, max_new_tokens: 200 });
    }).then(function (res) {
      var seq = (res && res.tolist ? res.tolist()[0] : Array.isArray(res) ? res[0] : res.sequences.tolist()[0]).map(Number);
      return { text: tok.decode(seq.slice(ids.length), { skip_special_tokens: true }).trim(), promptTokens: pids.length };
    });
  }

  /**
   * Transcribe a finished clip ({blob, _audio?}) with model (loaded on demand). opts.prompt seeds Whisper with the expected text.
   * Resolves {text, ms, inferMs, audioMs, promptTokens?} or {error}; never rejects, never hangs.
   */
  function transcribeClip(model, clip, timeoutMs, opts) {
    var t0 = Date.now(), tInfer = 0, audioMs = null; opts = opts || {};
    if (!clip || !clip.blob) return Promise.resolve({ error: 'no clip' });
    var work = loadWhisper(model).then(function (pipe) {
      var audioP = clip._audio ? Promise.resolve(clip._audio) : toMono16k(clip.blob);
      return audioP.then(function (a) {
        audioMs = Math.round(a.length / 16);
        tInfer = Date.now();
        if (opts.prompt) return promptedDecode(pipe, a, opts.prompt);
        return pipe(a, { chunk_length_s: 30, stride_length_s: 5 });
      });
    }).then(function (r) { var o = { text: ((r && r.text) || '').trim(), ms: Date.now() - t0, inferMs: tInfer ? Date.now() - tInfer : null, audioMs: audioMs }; if (r && r.promptTokens != null) o.promptTokens = r.promptTokens; return o; },
      function (e) { return { error: 'whisper failed: ' + (e && e.message || e), ms: Date.now() - t0 }; });
    return Promise.race([work, new Promise(function (r) { setTimeout(function () { r({ error: 'whisper timed out after ' + Math.round((timeoutMs || 20000) / 1000) + ' s', ms: Date.now() - t0 }); }, timeoutMs || 20000); })]);
  }
  function whisperReady(model) { return !!(pipes[model] && pipes[model].pipe); }
  function whisperLoading(model) { return !!(pipes[model] && pipes[model].loading); }

  /** Bytes of a model's files already in transformers.js' Cache Storage (from response headers; 0 when none / unsupported). */
  function cachedModelBytes(model) {
    try {
      if (!root.caches) return Promise.resolve(0);
      return caches.open('transformers-cache').then(function (c) { return c.keys().then(function (ks) {
        var mine = ks.filter(function (r) { return r.url.indexOf('/' + model + '/') >= 0; });
        return Promise.all(mine.map(function (r) { return c.match(r).then(function (res) {
          return (res && +res.headers.get('content-length')) || 0;   // never read the body: it can be 150 MB
        }); })).then(function (sizes) { return sizes.reduce(function (a, b) { return a + (b || 0); }, 0); });
      }); }).catch(function () { return 0; });
    } catch (e) { return Promise.resolve(0); }
  }

  function getStream() {
    if (persistent.stream && persistent.stream.getTracks().some(function (t) { return t.readyState === 'live'; })) return Promise.resolve(persistent.stream);
    return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      .then(function (s) { persistent.stream = s; return s; });
  }
  function releaseStream() {
    if (persistent.stream) { persistent.stream.getTracks().forEach(function (t) { t.stop(); }); persistent.stream = null; }
  }

  function toMono16k(blob) {
    return blob.arrayBuffer().then(function (buf) {
      var AC = root.AudioContext || root.webkitAudioContext, ctx = new AC();
      return new Promise(function (res, rej) { ctx.decodeAudioData(buf, res, rej); }).then(function (audio) {
        ctx.close && ctx.close();
        var len = Math.ceil(audio.duration * 16000);
        var off = new OfflineAudioContext(1, len, 16000), src = off.createBufferSource();
        src.buffer = audio; src.connect(off.destination); src.start();
        return off.startRendering().then(function (r) { return r.getChannelData(0); });
      });
    });
  }

  function whisper(o) {
    var finished = false, rec, chunks = [], ctx, raf, speaking = false, lastVoice = 0, startedAt = Date.now(), cancelled = false;
    var meta = { engine: 'whisper', listenMs: null, firstResultMs: null, transcribeMs: null, interims: [], alternatives: null, confidence: null, clip: null, clipStatus: o.recordClip ? 'whisper-reused' : 'off' };
    var recStart = 0, recStop = 0, transcribeStart = 0;
    function done(text, reason) {
      if (finished) return; finished = true; cancelAnimationFrame(raf);
      meta.reason = reason; if (transcribeStart) meta.transcribeMs = Date.now() - transcribeStart;
      o.onDone(text, reason, meta);
    }
    function fail(msg) { if (finished) return; finished = true; cancelAnimationFrame(raf); o.onError && o.onError(msg); }
    loadWhisper(o.model, function (p) { o.onState && o.onState('model', p); }).then(function (pipe) {
      if (cancelled) return null;
      return getStream().then(function (stream) {
        if (cancelled) return;
        var mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].filter(function (m) { return root.MediaRecorder && MediaRecorder.isTypeSupported(m); })[0];
        rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
        rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
        rec.onstop = function () {
          if (cancelled || finished) return;
          recStop = Date.now(); meta.listenMs = recStop - recStart;
          if (!speaking) { meta.clipStatus = o.recordClip ? 'silent (not kept)' : 'off'; done('', 'no-speech'); return; }   // Whisper hallucinates words on silence
          o.onState && o.onState('transcribing');
          var blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
          toMono16k(blob).then(function (audio) {
            // The audio Whisper already recorded is the clip: no second recorder, no extra mic use.
            if (o.recordClip) { try { meta.clip = Promise.resolve({ blob: blob, mime: blob.type, ms: meta.listenMs, startOffsetMs: 0, peakRms: peakRms(audio) }); } catch (e) {} }
            transcribeStart = Date.now();
            return pipe(audio, { chunk_length_s: 30, stride_length_s: 5 });
          }).then(function (r) { done((r.text || '').trim(), 'whisper'); }, function (e) { fail('Whisper failed: ' + (e && e.message || e)); });
        };
        rec.start(250); recStart = Date.now();
        o.onState && o.onState('listening');
        // simple energy VAD on the same stream
        var AC = root.AudioContext || root.webkitAudioContext; ctx = new AC();
        var an = ctx.createAnalyser(); an.fftSize = 1024; ctx.createMediaStreamSource(stream).connect(an);
        var buf = new Float32Array(an.fftSize);
        (function tick() {
          if (finished || cancelled) { ctx.close && ctx.close(); return; }
          an.getFloatTimeDomainData(buf);
          var s = 0; for (var i = 0; i < buf.length; i++) s += buf[i] * buf[i];
          var rms = Math.sqrt(s / buf.length), now = Date.now();
          if (rms > 0.02) { speaking = true; lastVoice = now; o.onInterim && o.onInterim('(listening…)'); }
          if (speaking && now - lastVoice > (o.silenceMs || 1500)) { stop(); ctx.close && ctx.close(); return; }
          if (!speaking && now - startedAt > 12000) { stop(); ctx.close && ctx.close(); return; }
          raf = requestAnimationFrame(tick);
        })();
      });
    }).catch(function (e) {
      fail(/Permission|NotAllowed/i.test(String(e && (e.name || e.message))) ? 'Microphone permission was denied.' : 'Whisper unavailable: ' + (e && e.message || e));
    });
    function stop() { if (rec && rec.state !== 'inactive') { try { rec.stop(); } catch (e) {} } }
    return { stop: stop, cancel: function () { cancelled = true; finished = true; try { rec && rec.state !== 'inactive' && rec.stop(); } catch (e) {} } };
  }

  root.Speech = {
    webSpeechSupported: !!SR,
    whisperSupported: !!(root.MediaRecorder && navigator.mediaDevices && navigator.mediaDevices.getUserMedia),
    listen: function (o) { return o.engine === 'whisper' ? whisper(o) : webSpeech(o); },
    preloadWhisper: loadWhisper,
    unloadWhisper: unloadWhisper,
    whisperReady: whisperReady,
    whisperLoading: whisperLoading,
    whisperStats: whisperStats,
    cachedModelBytes: cachedModelBytes,
    _promptedDecode: promptedDecode, MAX_PROMPT_TOKENS: MAX_PROMPT_TOKENS,
    transcribeClip: transcribeClip,
    releaseStream: releaseStream
  };
})(typeof self !== 'undefined' ? self : this);
