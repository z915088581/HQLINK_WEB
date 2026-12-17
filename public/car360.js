/* ============================================================
   红旗LINK · 实拍 360° 转台（24 帧全角度 · WebGL 双纹理滑动补帧）
   在 Car3D 初始化后接管车外展台；进入车内时切回 WebGL 座舱。
   车外显示时通过 window.__HQL_PANO_ACTIVE 暂停 Car3D 的渲染循环。
   ============================================================ */
(function () {
  if (typeof window.Car3D !== 'function') return;
  var N = 24;
  var origCar3D = window.Car3D;

  function injectCss() {
    if (document.getElementById('pano360-css')) return;
    var st = document.createElement('style');
    st.id = 'pano360-css';
    st.textContent =
      '.pano360{position:absolute;inset:0;z-index:1;width:100%;height:100%;display:block;touch-action:none;cursor:grab;background:#eef2f9}' +
      '.pano360:active{cursor:grabbing}' +
      '.stage-tag,.sbtn{z-index:3}';
    document.head.appendChild(st);
  }

  var VS = 'attribute vec2 aPos;attribute vec2 aUv;varying vec2 vUv;' +
    'void main(){vUv=aUv;gl_Position=vec4(aPos,0.0,1.0);}';
  var FS = 'precision mediump float;varying vec2 vUv;uniform sampler2D t0;uniform sampler2D t1;uniform float mixv;uniform float paintMode;uniform vec3 paintTint;uniform float paintGain;' +
    'void main(){vec4 c0=texture2D(t0,vUv);vec4 c1=texture2D(t1,vUv);vec3 c=mix(c0.rgb,c1.rgb,mixv);' +
    'if(paintMode>0.5){float l=dot(c,vec3(0.299,0.587,0.114));float blueAmt=smoothstep(0.015,0.07,c.b-c.r)*smoothstep(-0.01,0.04,c.b-c.g)*(1.0-smoothstep(0.86,0.94,l))*(1.0-smoothstep(0.32,0.50,c.b-c.r));vec3 t=paintTint*clamp(l*paintGain,0.0,1.0);c=mix(c,t,blueAmt);}' +
    'gl_FragColor=vec4(c,1.0);}';

  window.Car3D = function (canvas) {
    var api = origCar3D(canvas);
    if (!api || !canvas || !canvas.parentNode) return api;
    var cv = null, gl = null;
    try {
      injectCss();
      var stage = canvas.parentNode;
      cv = document.createElement('canvas');
      cv.className = 'pano360';
      cv.setAttribute('aria-label', '360度实拍转台');
      stage.insertBefore(cv, canvas.nextSibling);

      gl = cv.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false });
      if (!gl) throw new Error('webgl unavailable');
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);

      function sh(t, src) {
        var s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(s));
        return s;
      }
      var prog = gl.createProgram();
      gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
      gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('link: ' + gl.getProgramInfoLog(prog));
      gl.useProgram(prog);

      var buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 0, 0, 1, -1, 1, 0, -1, 1, 0, 1, 1, 1, 1, 1]), gl.STATIC_DRAW);
      var aPos = gl.getAttribLocation(prog, 'aPos');
      var aUv = gl.getAttribLocation(prog, 'aUv');
      gl.enableVertexAttribArray(aPos); gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 16, 0);
      gl.enableVertexAttribArray(aUv); gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 16, 8);
      var uT0 = gl.getUniformLocation(prog, 't0');
      var uT1 = gl.getUniformLocation(prog, 't1');
      var uMix = gl.getUniformLocation(prog, 'mixv');
      var uPaintMode = gl.getUniformLocation(prog, 'paintMode');
      var uPaintTint = gl.getUniformLocation(prog, 'paintTint');
      var uPaintGain = gl.getUniformLocation(prog, 'paintGain');
      gl.uniform1f(uPaintMode, 0);
      gl.uniform3f(uPaintTint, 0, 0, 0);
      gl.uniform1f(uPaintGain, 1);

      gl.clearColor(0.9725, 0.9765, 0.992, 1);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);

      var texs = new Array(N);
      var angle = 0, vel = 0, dragging = false, inertia = false, lastX = 0, lastT = 0, lastTs = 0, raf = 0, dirty = false;
      var settling = false, settleFrom = 0, settleTo = 0, settleT0 = 0;
      var vw = 1, vh = 1, vx = 0, vy = 0;
      function fitViewport() {
        var cw = cv.width || 1, ch = cv.height || 1;
        var fa = 1200 / 520;
        if (cw / ch > fa) { vh = ch; vw = Math.max(1, Math.round(ch * fa)); vx = Math.round((cw - vw) / 2); vy = 0; }
        else { vw = cw; vh = Math.max(1, Math.round(cw / fa)); vx = 0; vy = Math.round((ch - vh) / 2); }
      }

      function upload(idx, img) {
        var tx = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tx);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        try {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
          texs[idx] = tx;
        } catch (e) { try { console.log('car360 tex fail ' + idx + ' ' + e); } catch (_) {} }
        if (idx === 0) { resize(); }
        if (!dragging && !inertia) render(angle, false, true);
      }
      for (var i = 0; i < N; i++) {
        (function (idx) {
          var im = new Image();
          im.crossOrigin = 'anonymous';
          im.onload = function () { upload(idx, im); };
          im.onerror = function () { try { console.log('car360 img fail ' + idx); } catch (_) {} };
          im.src = 'car360/a' + ('00' + (idx * 15)).slice(-3) + '.jpg';
        })(i);
      }

      function resize() {
        var r = cv.getBoundingClientRect();
        if (!r.width || !r.height) return;
        var dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        var w = Math.max(1, Math.round(r.width * dpr));
        var h = Math.max(1, Math.round(r.height * dpr));
        if (cv.width !== w || cv.height !== h) {
          cv.width = w; cv.height = h;
          fitViewport();
          render(angle, dragging || inertia, true);
        }
      }

      function bindTex(unit, tx) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, tx);
      }

      function render(a, blend, force) {
        if (!gl) return;
        var ai = ((a % N) + N) % N;
        var i0 = Math.floor(ai), f = ai - i0;
        if (!blend || f < 0.02) { f = 0; }
        else if (f > 0.98) { i0 = (i0 + 1) % N; f = 0; }
        var i1 = f > 0 ? (i0 + 1) % N : i0;
        var t0 = texs[i0], t1 = texs[i1];
        gl.clear(gl.COLOR_BUFFER_BIT);
        if (!t0 || !t1) return;
        gl.viewport(vx, vy, vw, vh);
        bindTex(0, t0); gl.uniform1i(uT0, 0);
        bindTex(1, t1); gl.uniform1i(uT1, 1);
        gl.uniform1f(uMix, f);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }

      function tick(ts) {
        raf = 0;
        if (dragging) {
          if (dirty) { dirty = false; render(angle, true, true); }
          return;
        }
        if (settling) {
          var sp = Math.min(1, (ts - settleT0) / 150);
          var se = sp * (2 - sp);
          angle = settleFrom + (settleTo - settleFrom) * se;
          if (sp < 1) { render(angle, true, true); raf = requestAnimationFrame(tick); }
          else { settling = false; angle = settleTo; render(angle, false, true); }
          return;
        }
        if (!inertia) return;
        var dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
        lastTs = ts;
        if (Math.abs(vel) > 0.25) {
          angle += vel * dt;
          vel *= Math.pow(0.005, dt);
          render(angle, true, true);
          raf = requestAnimationFrame(tick);
        } else {
          inertia = false; vel = 0;
          beginSettle();
        }
      }
      function beginSettle() {
        settleFrom = angle; settleTo = Math.round(angle);
        if (Math.abs(settleTo - settleFrom) < 0.01) { angle = settleTo; render(angle, false, true); return; }
        settling = true; settleT0 = performance.now();
        schedule();
      }
      function schedule() { if (!raf) raf = requestAnimationFrame(tick); }

      cv.addEventListener('pointerdown', function (e) {
        resize();
        dragging = true; inertia = false; settling = false; dirty = false;
        lastX = e.clientX; lastT = performance.now(); vel = 0;
        try { cv.setPointerCapture(e.pointerId); } catch (_) {}
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
        e.preventDefault();
      });
      cv.addEventListener('pointermove', function (e) {
        if (!dragging) return;
        var now = performance.now();
        var dx = e.clientX - lastX;
        var dt = Math.max(0.004, (now - lastT) / 1000);
        lastX = e.clientX; lastT = now;
        var da = dx / 120; /* 拖 120px 转一帧（15°），帧间按比例双纹理补帧 */
        angle += da;
        vel = da / dt;
        dirty = true;
        schedule();
        e.preventDefault();
      });
      function endDrag(e) {
        if (!dragging) return;
        dragging = false;
        try { cv.releasePointerCapture(e.pointerId); } catch (_) {}
        if (performance.now() - lastT > 90) vel = 0;
        if (Math.abs(vel) > 0.25) {
          inertia = true; lastTs = performance.now(); schedule();
        } else {
          vel = 0; beginSettle();
        }
      }
      cv.addEventListener('pointerup', endDrag);
      cv.addEventListener('pointercancel', endDrag);

      window.addEventListener('resize', resize);
      if (window.ResizeObserver) {
        try { new ResizeObserver(function () { resize(); }).observe(stage); } catch (_) {}
      }
      setTimeout(resize, 300);
      setTimeout(resize, 1200);

      var origSetInterior = api.setInterior;
      var origResetView = api.resetView;
      var panoOn = false;
      var PANO_PAINTS = {
        blue: { m: 0, t: [0, 0, 0], g: 1 },
        black: { m: 1, t: [0.92, 0.94, 0.97], g: 0.45 },
        white: { m: 1, t: [1.0, 1.0, 1.0], g: 4.2 },
        silver: { m: 1, t: [0.97, 0.985, 1.0], g: 3.5 },
        gold: { m: 1, t: [1.06, 0.86, 0.58], g: 3.0 }
      };
      function applyPanoPaint(name) {
        var p = PANO_PAINTS[name] || PANO_PAINTS.silver;
        gl.uniform1f(uPaintMode, 0);
        gl.uniform3f(uPaintTint, p.t[0], p.t[1], p.t[2]);
        gl.uniform1f(uPaintGain, p.g);
        if (panoOn) render(angle, false, true);
      }
      var origSetPaint = api.setPaint;
      api.setPaint = function (name) {
        if (origSetPaint) origSetPaint(name);
        applyPanoPaint(name);
        return api;
      };
      function enablePano() {
        if (api.isInterior && api.isInterior()) {
          if (origSetInterior) origSetInterior(false);
        }
        window.__HQL_PANO_ACTIVE = true;
        cv.style.display = 'block';
        canvas.style.visibility = 'hidden';
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
        dragging = false; inertia = false; settling = false;
        resize();
        render(angle, false, true);
      }
      function disablePano() {
        window.__HQL_PANO_ACTIVE = false;
        cv.style.display = 'none';
        canvas.style.visibility = 'visible';
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
        dragging = false; inertia = false; settling = false;
        if (origResetView) origResetView(); else api.resetView && api.resetView();
      }
      api.setPano = function (on) {
        panoOn = !!on;
        if (panoOn) enablePano(); else disablePano();
        return api;
      };
      api.isPano = function () { return panoOn; };
      api.setInterior = function (on) {
        if (on) {
          panoOn = false;
          window.__HQL_PANO_ACTIVE = false;
          cv.style.display = 'none';
          canvas.style.visibility = 'visible';
          if (raf) { cancelAnimationFrame(raf); raf = 0; }
          dragging = false; inertia = false; settling = false;
          if (origSetInterior) origSetInterior(true);
        } else {
          if (origSetInterior) origSetInterior(false);
          if (panoOn) enablePano();
          else disablePano();
        }
        return api;
      };
      api.resetView = function () {
        if (panoOn) {
          angle = 0; vel = 0; inertia = false; settling = false; render(angle, false, true);
          return;
        }
        if (origResetView) origResetView();
      };
      var origDestroy = api.destroy;
      api.destroy = function () {
        window.__HQL_PANO_ACTIVE = false;
        if (raf) cancelAnimationFrame(raf);
        window.removeEventListener('resize', resize);
        if (cv.parentNode) cv.parentNode.removeChild(cv);
        if (origDestroy) origDestroy();
      };

      window.__HQL_PANO_ACTIVE = false;
      cv.style.display = 'none';
      canvas.style.visibility = 'visible';
      try { console.log('car360 webgl turntable ready N=' + N + ' angle=' + angle); window.__hqlPanoDbg = function(){ return { a: angle, tex: texs.map(function(t){return t?1:0}).join('') }; }; } catch (_) {}
    } catch (err) {
      try { console.log('JSERR car360 ' + err); } catch (_) {}
      if (cv && cv.parentNode) cv.parentNode.removeChild(cv);
      window.__HQL_PANO_ACTIVE = false;
      canvas.style.visibility = 'visible';
    }
    return api;
  };
})();