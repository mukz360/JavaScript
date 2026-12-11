/* Music-reactive visuals for the TV screen (WebGL, plain ES5 for smart TV browsers).
   Beat clock: Rekordbox beats via the server when rkbx_link runs, else audio onsets from the
   DJ console, else free-running at the playing track's BPM. Sound levels (bass/mid/high) come
   from the DJ console's audio input when it is shared.
   Photosensitivity: no strobes or hard flashes; the beat is a smooth swell, capped by intensity. */
var Visuals = (function () {
  var FRAG = [
    'precision mediump float;',
    'uniform vec2 uRes; uniform float uT, uKick, uBass, uMid, uHigh, uHue, uStyle, uAmt, uSeg;',
    'vec3 pal(float t){ return 0.5+0.5*cos(6.28318*(t+vec3(0.0,0.33,0.67)+uHue)); }',
    'float hash(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }',
    'float noise(vec2 p){ vec2 i=floor(p); vec2 f=fract(p); vec2 u=f*f*(3.0-2.0*f);',
    '  return mix(mix(hash(i),hash(i+vec2(1.0,0.0)),u.x),mix(hash(i+vec2(0.0,1.0)),hash(i+vec2(1.0,1.0)),u.x),u.y); }',
    'float fbm(vec2 p){ float v=0.0; float a=0.5; for(int i=0;i<5;i++){ v+=a*noise(p); p=p*2.02+vec2(1.7,9.2); a*=0.5; } return v; }',
    'void main(){',
    '  vec2 uv=(gl_FragCoord.xy-0.5*uRes)/uRes.y;',
    '  uv*=1.0-0.12*uKick*uAmt;',
    '  float r=length(uv); float a=atan(uv.y,uv.x);',
    '  vec3 col;',
    '  if(uStyle<0.5){',
    '    float seg=6.2831853/uSeg; a=mod(a+uT*0.03,seg); a=abs(a-seg*0.5);',
    '    vec2 p=vec2(cos(a),sin(a))*r*2.6;',
    '    vec2 q=vec2(fbm(p+uT*0.15),fbm(p-uT*0.12+3.1));',
    '    float f=fbm(p+2.5*q*(0.6+uBass*uAmt)+uT*0.1);',
    '    col=pal(f*1.4+r*0.6-uT*0.05)*(0.55+0.9*f);',
    '  } else if(uStyle<1.5){',
    '    float z=0.35/max(r,0.02)+uT*0.8;',
    '    float f=fbm(vec2(cos(a)*1.5+z,sin(a)*1.5)+uMid*uAmt);',
    '    float rings=0.5+0.5*sin(z*6.2831853+f*3.0+a*uSeg);',
    '    col=pal(z*0.08+f*0.6)*(0.35+0.65*rings)*smoothstep(0.0,0.35,r);',
    '  } else {',
    '    vec2 p=uv*2.0;',
    '    vec2 q=vec2(fbm(p+vec2(0.0,uT*0.2)),fbm(p+vec2(5.2,1.3)-uT*0.15));',
    '    vec2 w=vec2(fbm(p+3.0*q*(0.7+uBass*uAmt)+vec2(1.7,9.2)+uT*0.12),fbm(p+3.0*q+vec2(8.3,2.8)));',
    '    float f=fbm(p+3.0*w);',
    '    col=pal(f*1.2+length(q)*0.5+uT*0.03)*(0.4+f*1.1);',
    '  }',
    '  col+=uHigh*uAmt*0.15*pal(r+uT);',
    '  col*=1.0+0.25*uKick*uAmt;',
    '  col*=1.0-0.35*r*r;',
    '  gl_FragColor=vec4(col,1.0);',
    '}'
  ].join('\n');
  var VERT = 'attribute vec2 p; void main(){ gl_Position=vec4(p,0.0,1.0); }';
  var STYLES = { kaleido: 0, tunnel: 1, liquid: 2 };
  var SEGMENTS = [6, 8, 5, 10, 7];

  var canvas, gl, prog, U = {};
  var scale = 0.5; // render below native resolution: TV GPUs are slow
  var running = false;
  var P = { bpm: 120, beatAt: null, source: 'tempo', phrase: '', level: null, visuals: { mode: 'off', style: 'kaleido', intensity: 0.7 } };
  var offset = null; // server clock minus ours
  var t = 0, lastFrame = 0, hue = 0, hueTarget = 0, segIdx = 0, lastBeatNo = -1;
  var lv = { bass: 0, mid: 0, high: 0 };
  var fpsFrames = 0, fpsSince = 0;
  var onMode = null;

  function compile(type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }

  function setup() {
    canvas = document.createElement('canvas');
    canvas.id = 'viz';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.insertBefore(canvas, document.body.firstChild);
    gl = canvas.getContext('webgl', { antialias: false, alpha: false, preserveDrawingBuffer: false }) || canvas.getContext('experimental-webgl');
    if (!gl) return false;
    try {
      prog = gl.createProgram();
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
      gl.linkProgram(prog);
      gl.useProgram(prog);
    } catch (e) {
      if (window.console) console.error('Visuals shader failed', e);
      return false;
    }
    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    var loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    ['uRes', 'uT', 'uKick', 'uBass', 'uMid', 'uHigh', 'uHue', 'uStyle', 'uAmt', 'uSeg'].forEach(function (n) { U[n] = gl.getUniformLocation(prog, n); });
    resize();
    window.addEventListener('resize', resize);
    return true;
  }

  function resize() {
    if (!canvas) return;
    canvas.width = Math.max(320, Math.round(window.innerWidth * scale));
    canvas.height = Math.max(180, Math.round(window.innerHeight * scale));
    if (gl) gl.viewport(0, 0, canvas.width, canvas.height);
  }

  function serverNow() { return Date.now() + (offset || 0); }

  function frame(ts) {
    if (!running) return;
    requestAnimationFrame(frame);
    var dt = lastFrame ? Math.min(0.1, (ts - lastFrame) / 1000) : 0;
    lastFrame = ts;
    var v = P.visuals;
    var amt = Math.max(0, Math.min(1, v.intensity));
    var bpm = P.bpm || 120;
    var period = 60000 / bpm;

    // Beat phase: anchored to the last real beat when we have one, else free-running
    var now = serverNow();
    var since = P.beatAt ? now - P.beatAt : now;
    var beatNo = Math.floor(since / period);
    var phase = (since % period) / period;
    var kick = Math.exp(-phase * 4);

    // Sound levels ease towards the latest reading and fade out when the feed stops
    var src = P.level || { bass: 0, mid: 0, high: 0 };
    var k = Math.min(1, dt * 12);
    lv.bass += (src.bass - lv.bass) * k;
    lv.mid += (src.mid - lv.mid) * k;
    lv.high += (src.high - lv.high) * k;
    if (P.level) kick = Math.max(kick * 0.7, lv.bass * 0.9); // real bass makes the pulse follow the sound

    // Slow colour drift; every 64 beats the kaleidoscope changes shape
    if (beatNo !== lastBeatNo) {
      if (lastBeatNo >= 0 && beatNo % 64 === 0) segIdx = (segIdx + 1) % SEGMENTS.length;
      lastBeatNo = beatNo;
    }
    hueTarget += dt * 0.004 * (bpm / 120);
    hue += (hueTarget - hue) * Math.min(1, dt * 1.5);

    t += dt * (bpm / 120) * (0.6 + 0.8 * lv.bass * amt) * (0.5 + 0.5 * amt);

    gl.uniform2f(U.uRes, canvas.width, canvas.height);
    gl.uniform1f(U.uT, t);
    gl.uniform1f(U.uKick, kick);
    gl.uniform1f(U.uBass, lv.bass);
    gl.uniform1f(U.uMid, lv.mid);
    gl.uniform1f(U.uHigh, lv.high);
    gl.uniform1f(U.uHue, hue);
    gl.uniform1f(U.uStyle, STYLES[v.style] || 0);
    gl.uniform1f(U.uAmt, amt);
    gl.uniform1f(U.uSeg, SEGMENTS[segIdx]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // If the TV struggles, drop the resolution once or twice
    fpsFrames++;
    if (!fpsSince) fpsSince = ts;
    if (ts - fpsSince > 3000) {
      var fps = (fpsFrames * 1000) / (ts - fpsSince);
      if (fps < 28 && scale > 0.26) {
        scale = scale > 0.4 ? 0.35 : 0.25;
        resize();
      }
      fpsFrames = 0;
      fpsSince = ts;
    }
  }

  function apply() {
    var mode = P.visuals.mode;
    var on = mode === 'background' || mode === 'full';
    document.body.classList.toggle('viz-on', on);
    document.body.classList.toggle('viz-full', mode === 'full');
    if (on && !running && gl) {
      running = true;
      lastFrame = 0;
      requestAnimationFrame(frame);
    } else if (!on) running = false;
    if (onMode) onMode(on ? mode : 'off');
  }

  function update(j) {
    var o = j.now - Date.now();
    offset = offset === null ? o : Math.max(offset - 5, o); // the largest offset seen has the least network delay
    if (j.phrase && P.phrase && j.phrase !== P.phrase) hueTarget += 0.3; // new phrase, new colours
    P = j;
    apply();
  }

  // onReact(emoji) gets guests' emoji taps from the same feed, even when WebGL is missing
  function start(cb, onReact) {
    onMode = cb;
    var ok = setup();
    if (!ok && window.console) console.warn('No WebGL on this browser: visuals are off');
    if (!window.EventSource) return;
    var es = new EventSource('/pulse');
    es.onmessage = function (e) {
      if (!ok) return;
      try { update(JSON.parse(e.data)); } catch (err) {}
    };
    if (onReact) es.addEventListener('react', function (e) {
      try { onReact(JSON.parse(e.data).e); } catch (err) {}
    });
  }

  return { start: start, state: function () { return P; } };
})();
