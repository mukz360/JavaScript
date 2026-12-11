/* DJ console: TV visuals controls and the optional live sound feed. */
(function () {
  function $(id) { return document.getElementById(id); }
  if (!$('vizCard')) return;
  var P = null;
  var SRC = { rekordbox: 'locked to the Rekordbox beat grid (rkbx_link)', audio: 'following the live sound', tempo: 'free-running at the track\'s BPM' };

  function post(body, msg) {
    Live.api('POST', '/api/dj/settings', body, function (j) {
      if (!j.ok) Live.toast(j.error || 'Could not save');
      else if (msg) Live.toast(msg);
    });
  }

  function render() {
    if (!P) return;
    var v = P.visuals;
    $('vizFeed').textContent = 'Beat: ' + SRC[P.source] + ', ' + Math.round(P.bpm) + ' BPM' + (P.phrase ? ' · phrase ' + P.phrase : '') + '.';
    var b = document.querySelectorAll('[data-vmode]');
    for (var i = 0; i < b.length; i++) b[i].setAttribute('aria-pressed', b[i].getAttribute('data-vmode') === v.mode ? 'true' : 'false');
    b = document.querySelectorAll('[data-vstyle]');
    for (i = 0; i < b.length; i++) b[i].setAttribute('aria-pressed', b[i].getAttribute('data-vstyle') === v.style ? 'true' : 'false');
    if (document.activeElement !== $('vAmt')) $('vAmt').value = Math.round(v.intensity * 100);
  }

  if (window.EventSource) {
    var es = new EventSource('/pulse');
    es.onmessage = function (e) {
      try { P = JSON.parse(e.data); } catch (err) { return; }
      render();
    };
  }

  document.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('[data-vmode],[data-vstyle]') : null;
    if (!el) return;
    if (el.hasAttribute('data-vmode')) post({ visuals: { mode: el.getAttribute('data-vmode') } });
    else post({ visuals: { style: el.getAttribute('data-vstyle') } });
  });
  $('vAmt').addEventListener('change', function () { post({ visuals: { intensity: Number($('vAmt').value) / 100 } }); });

  // ----- live sound: analyse an audio input here and send levels to the TV -----
  var ctx = null, stream = null, analyser = null, data = null, timer = null, inFlight = false;
  var peak = { bass: 0.05, mid: 0.05, high: 0.05 }, bassAvg = 0, lastOnset = 0;

  function bandAvg(lo, hi) {
    var binHz = ctx.sampleRate / 2 / data.length;
    var a = Math.max(1, Math.floor(lo / binHz)), z = Math.min(data.length - 1, Math.ceil(hi / binHz)), sum = 0;
    for (var i = a; i <= z; i++) sum += data[i];
    return sum / (z - a + 1) / 255;
  }

  function norm(name, x) {
    // Automatic gain: compare against a slowly falling recent peak, so quiet and loud rooms both work
    peak[name] = Math.max(x, peak[name] * 0.995, 0.05);
    return Math.min(1, x / peak[name]);
  }

  function sample() {
    analyser.getByteFrequencyData(data);
    var rawBass = bandAvg(30, 150);
    var bass = norm('bass', rawBass), mid = norm('mid', bandAvg(150, 2000)), high = norm('high', bandAvg(2000, 12000));
    var now = Date.now();
    var onset = rawBass > bassAvg * 1.3 && bass > 0.55 && now - lastOnset > 280;
    if (onset) lastOnset = now;
    bassAvg = bassAvg * 0.92 + rawBass * 0.08;
    var bars = $('vMeter').children;
    bars[0].style.height = Math.round(bass * 100) + '%';
    bars[1].style.height = Math.round(mid * 100) + '%';
    bars[2].style.height = Math.round(high * 100) + '%';
    if (inFlight && !onset) return; // never queue up requests
    inFlight = true;
    Live.api('POST', '/api/dj/pulse', { bass: bass, mid: mid, high: high, level: (bass + mid + high) / 3, onset: onset }, function () { inFlight = false; });
  }

  function stop() {
    clearInterval(timer);
    timer = null;
    if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
    stream = null;
    $('vListen').textContent = 'Listen to an audio input';
    $('vMeter').classList.add('hidden');
  }

  function listen(deviceId) {
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      $('vAudioMsg').textContent = 'This browser can\'t use audio inputs from this address. Open the console on the Mac at http://127.0.0.1 and try again.';
      return;
    }
    stop();
    var c = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    if (deviceId) c.deviceId = { exact: deviceId };
    navigator.mediaDevices.getUserMedia({ audio: c }).then(function (s) {
      stream = s;
      ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state === 'suspended') ctx.resume();
      analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.55;
      data = new Uint8Array(analyser.frequencyBinCount);
      ctx.createMediaStreamSource(s).connect(analyser); // analyser only: nothing is played back
      timer = setInterval(sample, 40);
      $('vListen').textContent = 'Stop listening';
      $('vMeter').classList.remove('hidden');
      $('vAudioMsg').textContent = 'Listening to ' + (s.getAudioTracks()[0].label || 'the default input') + '. Keep this tab open.';
      return navigator.mediaDevices.enumerateDevices();
    }).then(function (list) {
      if (!list) return;
      var ins = list.filter(function (d) { return d.kind === 'audioinput'; });
      var cur = stream && stream.getAudioTracks()[0].getSettings ? stream.getAudioTracks()[0].getSettings().deviceId : '';
      $('vDev').innerHTML = ins.map(function (d, i) {
        return '<option value="' + Live.esc(d.deviceId) + '"' + (d.deviceId === cur ? ' selected' : '') + '>' + Live.esc(d.label || 'Input ' + (i + 1)) + '</option>';
      }).join('');
      $('vDev').classList.toggle('hidden', ins.length < 2);
    }).catch(function (err) {
      $('vAudioMsg').textContent = 'Could not open the audio input: ' + (err && err.message ? err.message : err);
    });
  }

  $('vListen').addEventListener('click', function () { if (timer) stop(); else listen($('vDev').value || null); });
  $('vDev').addEventListener('change', function () { listen($('vDev').value); });
})();
