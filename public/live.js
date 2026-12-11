/* Shared client helpers. Written in plain ES5 style so older smart TV browsers can run it. */
var Live = (function () {
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function api(method, url, body, cb) {
    var x = new XMLHttpRequest();
    x.open(method, url, true);
    x.withCredentials = true;
    if (body !== undefined && typeof body !== 'string') x.setRequestHeader('Content-Type', 'application/json');
    x.onload = function () {
      var j = null;
      try { j = JSON.parse(x.responseText); } catch (e) { j = { ok: false, error: 'Bad response' }; }
      if (x.status === 401) j = { ok: false, error: j.error || 'PIN needed', auth: true };
      if (cb) cb(j);
    };
    x.onerror = function () { if (cb) cb({ ok: false, error: 'Connection lost' }); };
    x.send(body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body));
  }

  /** Subscribe to live state. Uses Server-Sent Events, falls back to polling. */
  function connect(view, onData, onStatus) {
    var es = null;
    var pollTimer = null;
    function poll() {
      api('GET', '/api/snapshot?view=' + view, undefined, function (j) {
        if (j && j.now) { onData(j); if (onStatus) onStatus(true); } else if (onStatus) onStatus(false);
      });
    }
    if (window.EventSource) {
      es = new EventSource('/events?view=' + view);
      es.onmessage = function (e) {
        try { onData(JSON.parse(e.data)); } catch (err) {}
        if (onStatus) onStatus(true);
      };
      es.onerror = function () { if (onStatus) onStatus(false); };
    } else {
      poll();
      pollTimer = setInterval(poll, 4000);
    }
    return { close: function () { if (es) es.close(); if (pollTimer) clearInterval(pollTimer); } };
  }

  var toastTimer = null;
  function toast(msg) {
    var el = document.getElementById('toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast';
      el.className = 'toast';
      el.setAttribute('role', 'status');
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.add('hidden'); }, 2600);
  }

  function keyTag(t) {
    if (!t) return '';
    var bits = [];
    if (t.bpm) bits.push(Math.round(t.bpm) + ' BPM');
    if (t.key) bits.push(t.key);
    var s = bits.join(' · ');
    if (t.estimated) s += ' (est.)';
    return s;
  }

  function trackLine(t) {
    if (!t) return '';
    return '<div class="title">' + esc(t.title) + '</div><div class="meta">' + esc(t.artist) + (keyTag(t) ? ' · ' + esc(keyTag(t)) : '') + (t.source === 'spotify' ? ' · Spotify' : '') + '</div>';
  }

  function statusTag(item) {
    if (item.status === 'soon') return '<span class="tag g">Up soon</span>';
    if (item.status === 'mixable') return '<span class="tag g">Fits the mix</span>';
    if (item.status === 'bridge') return '<span class="tag y">2 tracks away</span>';
    if (item.status === 'ondeck') return '<span class="tag g">On the deck</span>';
    if (item.status === 'cooldown') return '<span class="tag n">Artist resting</span>';
    return '<span class="tag n">Later tonight</span>';
  }

  return { esc: esc, api: api, connect: connect, toast: toast, keyTag: keyTag, trackLine: trackLine, statusTag: statusTag };
})();
