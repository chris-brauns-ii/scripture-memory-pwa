/* speech.js — recognition engines: Web Speech API (primary), in-browser Whisper via transformers.js (optional).
   Both expose: Speech.listen(opts) -> session {stop(), cancel()}; results come through callbacks. */
(function (root) {
  'use strict';
  var SR = root.SpeechRecognition || root.webkitSpeechRecognition;

  // ---------------- Web Speech API ----------------
  function webSpeech(o) {
    var rec = new SR(), finished = false, heard = false, silenceT = null, startT = null, text = '', stopping = false;
    rec.continuous = true; rec.interimResults = true; rec.lang = o.lang || 'en-US'; rec.maxAlternatives = 1;
    function finish(reason) {
      if (finished) return; finished = true;
      clearTimeout(silenceT); clearTimeout(startT);
      try { rec.abort(); } catch (e) {}
      o.onDone(text.replace(/\s+/g, ' ').trim(), reason);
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
      armSilence();
    };
    rec.onerror = function (ev) {
      if (ev.error === 'no-speech' || ev.error === 'aborted') return;   // handled by onend / timers
      if (finished) return; finished = true; clearTimeout(silenceT); clearTimeout(startT);
      o.onError && o.onError(ev.error === 'not-allowed' || ev.error === 'service-not-allowed'
        ? 'Microphone / speech permission was denied. Allow it in your browser settings, or use "Type it".'
        : 'Speech recognition error: ' + ev.error);
    };
    rec.onend = function () {
      if (finished) return;
      // Browsers end a "continuous" session by themselves after a pause / time limit.
      finish(heard ? 'ended' : 'no-speech');
    };
    try { rec.start(); } catch (e) { setTimeout(function () { o.onError && o.onError('Could not start the microphone: ' + e.message); }, 0); finished = true; }
    startT = setTimeout(function () { if (!heard) { try { rec.stop(); } catch (e) {} setTimeout(function () { finish('no-speech'); }, 500); } }, o.initialWaitMs || 12000);
    return {
      stop: function () { try { rec.stop(); } catch (e) {} setTimeout(function () { finish('done'); }, 700); },
      cancel: function () { finished = true; clearTimeout(silenceT); clearTimeout(startT); try { rec.abort(); } catch (e) {} }
    };
  }

  // ---------------- Whisper (optional) ----------------
  var whisperPipe = null, whisperModelName = null, whisperLoading = null;
  var persistent = { stream: null };
  var TRANSFORMERS_URL = 'https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2';

  function loadWhisper(model, onProgress) {
    if (whisperPipe && whisperModelName === model) return Promise.resolve(whisperPipe);
    if (whisperLoading && whisperModelName === model) return whisperLoading;
    whisperModelName = model;
    whisperLoading = import(TRANSFORMERS_URL).then(function (tf) {
      tf.env.allowLocalModels = false;
      return tf.pipeline('automatic-speech-recognition', model, {
        progress_callback: function (p) { onProgress && onProgress(p); }
      });
    }).then(function (p) { whisperPipe = p; return p; }).catch(function (e) { whisperLoading = null; whisperModelName = null; throw e; });
    return whisperLoading;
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
    function done(text, reason) { if (finished) return; finished = true; cancelAnimationFrame(raf); o.onDone(text, reason); }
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
          if (!speaking) { done('', 'no-speech'); return; }   // Whisper hallucinates words on silence
          o.onState && o.onState('transcribing');
          var blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
          toMono16k(blob).then(function (audio) {
            return pipe(audio, { chunk_length_s: 30, stride_length_s: 5 });
          }).then(function (r) { done((r.text || '').trim(), 'whisper'); }, function (e) { fail('Whisper failed: ' + (e && e.message || e)); });
        };
        rec.start(250);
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
    releaseStream: releaseStream
  };
})(typeof self !== 'undefined' ? self : this);
