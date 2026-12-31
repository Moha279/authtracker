/* "Follow one key": one cloud of characters, drawn with WebGL2, that forms every scene of the story.
   1 unit = 1 CSS pixel, origin in the middle of the stage, y up. main.js hands over real AES-GCM text. */
{
  const VERT = `#version 300 es
  precision highp float;
  in vec2 q; in vec4 pA, rA, pB, rB; // position + advance, pitch + yaw + alpha
  in vec4 ch;                        // plain character, locked character, kind, order
  in vec4 m;                         // seed, seed, ring speed, tint
  uniform vec2 uRes; uniform vec3 uCam, uLens; uniform vec4 uMode; uniform vec2 uTurnAB;
  uniform float uF, uT, uTime, uSpin, uLock, uTurn, uTurnY, uAmp;
  out vec2 vq; flat out vec2 vCell; flat out vec4 vInfo; flat out float vAlpha;
  const float PI = 3.14159265;
  vec3 place(vec4 p, float cyl, float drift, float turn, inout float pitch, inout float al) {
    vec3 v = p.xyz;
    if (cyl > .5 && m.z != 0.) {
      float a = p.y + uSpin * m.z * 2. * PI;
      v = vec3(p.x, sin(a) * p.z + uTurnY, cos(a) * p.z);
      pitch = PI - mod(a + PI, 2. * PI); al *= mix(.16, 1., smoothstep(-.3, .6, cos(a)));
    }
    if (drift > .5 && ch.z < .5) {
      float e = .8 * uRes.x * (uF - v.z) / uF;
      v.x = mod(v.x + uTime * (10. + 22. * m.y) + e, 2. * e) - e;
    }
    if (turn > .5 && ch.z < .5) {
      float c = cos(uTurn), s = sin(uTurn), y = v.y - uTurnY;
      v.yz = vec2(y * c - v.z * s + uTurnY, y * s + v.z * c);
    }
    return v;
  }
  void main() {
    bool isKey = ch.z > .5 && ch.z < 1.5;
    float lag = isKey ? ch.w * .45 : m.x * .5;
    float e = clamp((uT * 1.5 - lag) , 0., 1.); e = e * e * (3. - 2. * e);
    float pitchA = rA.x, pitchB = rB.x, aA = rA.z, aB = rB.z;
    vec3 a = place(pA, uMode.x, uMode.z, uTurnAB.x, pitchA, aA);
    vec3 b = place(pB, uMode.y, uMode.w, uTurnAB.y, pitchB, aB);
    vec3 P = mix(a, b, e);
    float bump = sin(e * PI);
    P += bump * (isKey ? vec3(0., 0., 90.) : uAmp * (vec3(m.x, m.y, fract(m.x * 7.3)) - .5) * 2.);
    float adv = mix(pA.w, pB.w, e), pitch = mix(pitchA, pitchB, e), yaw = mix(rA.y, rB.y, e), al = mix(aA, aB, e);

    float locked = 1.;
    if (isKey) {
      float f = smoothstep(0., 1., (uLock * 1.25 - ch.w) / .25);
      locked = step(.5, f);
      pitch += PI * (f < .5 ? f : f - 1.);
    }
    float glyph = (isKey && locked < .5 && ch.x >= 0.) ? ch.x : ch.y;

    vec3 c = vec3(q.x * adv * 1.13, q.y * adv * 2.03, 0.);
    c.yz = vec2(c.y * cos(pitch), c.y * sin(pitch));
    c.xz = vec2(c.x * cos(yaw) + c.z * sin(yaw), c.z * cos(yaw) - c.x * sin(yaw));
    P += c;
    float cy = cos(uCam.x), sy = sin(uCam.x), cp = cos(uCam.y), sp = sin(uCam.y);
    P.xz = vec2(P.x * cy + P.z * sy, P.z * cy - P.x * sy);
    P.yz = vec2(P.y * cp - P.z * sp, P.y * sp + P.z * cp);
    float w = (uF - P.z - uCam.z) / uF;
    if (ch.z < .5 && uLens.z > 0.) { // the field makes room for the lens
      vec2 s = P.xy / w - uLens.xy; float d = length(s);
      float k = 1. - smoothstep(uLens.z, uLens.z * 1.7, d);
      P.xy += normalize(s + .001) * k * 46.; al = min(1., al * (1. + 1.6 * k));
    }
    if (ch.z < .5) al *= smoothstep(.12, .4, w);
    gl_Position = (w < .08 || al < .004) ? vec4(2., 2., 2., 1.) : vec4(P.xy * 2. / uRes, 0., w);
    vq = q; vCell = vec2(mod(glyph, 16.), floor(glyph / 16.)); vInfo = vec4(ch.z, m.w, locked, 0.); vAlpha = al;
  }`;

  const SIDE = `
  uniform vec2 uRes; uniform float uDpr, uRad; uniform vec4 uLine, uRect;
  float onDevice(vec2 p) {
    float l = clamp(.5 - dot(p - uLine.xy, uLine.zw), 0., 1.);
    vec2 d = abs(p - uRect.xy) - uRect.zw + uRad;
    float r = length(max(d, 0.)) + min(max(d.x, d.y), 0.) - uRad;
    return max(l, clamp(.5 - r, 0., 1.));
  }`;

  const FRAG = `#version 300 es
  precision highp float;
  in vec2 vq; flat in vec2 vCell; flat in vec4 vInfo; flat in float vAlpha;
  uniform sampler2D uTex; uniform vec2 uField; uniform float uBlend, uTile;
  out vec4 o;
  ${SIDE}
  const vec3 COBALT = vec3(.145, .341, .839), NAVY = vec3(.043, .075, .204), CORAL = vec3(1., .49, .42), PALE = vec3(.66, .74, .98);
  void main() {
    float g = texture(uTex, (vCell + vec2(vq.x + .5, .5 - vq.y)) / vec2(16.)).a;
    float dev = onDevice(gl_FragCoord.xy / uDpr - uRes * .5);
    if (vInfo.x < .5) {
      float a = g * vAlpha * mix(uField.y, uField.x, dev);
      o = vec4(mix(PALE, COBALT, dev) * a, a); return;
    }
    vec2 d = abs(vq * vec2(1.13, 2.03)) - vec2(.47, .86) + .1;
    float s = length(max(d, 0.)) - .1, tile = clamp(.5 - s / fwidth(s), 0., 1.);
    vec3 ink, back;
    if (vInfo.x > 1.5) { ink = NAVY; back = CORAL; }
    else if (vInfo.z < .5) { ink = vec3(1.); back = COBALT; tile *= uTile; }
    else {
      ink = vInfo.y < .5 ? vec3(1.) : vInfo.y < 1.5 ? CORAL : PALE;
      ink = mix(ink, PALE, uBlend); back = NAVY; tile *= dev;
    }
    float a = max(tile, g) * vAlpha;
    o = vec4(mix(back, ink, g) * a, a);
  }`;

  const BACK_VERT = `#version 300 es
  void main() { gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0., 1.); }`;
  const BACK_FRAG = `#version 300 es
  precision highp float;
  uniform vec3 uServer; out vec4 o;
  ${SIDE}
  void main() {
    vec2 p = gl_FragCoord.xy / uDpr - uRes * .5;
    vec3 c = mix(uServer, vec3(1.), onDevice(p));
    c = mix(vec3(1., .49, .42), c, clamp(abs(dot(p - uLine.xy, uLine.zw)) - 1.5, 0., 1.));
    o = vec4(c, 1.);
  }`;

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const mix = (a, b, t) => a + (b - a) * t;
  const ease = (t) => t * t * (3 - 2 * t);
  /* Value of a keyframe list [[position, value], ...] at u. */
  function track(u, keys) {
    if (u <= keys[0][0]) return keys[0][1];
    for (let i = 1; i < keys.length; i++) {
      const [u1, v1] = keys[i], [u0, v0] = keys[i - 1];
      if (u < u1) return mix(v0, v1, ease((u - u0) / (u1 - u0)));
    }
    return keys[keys.length - 1][1];
  }

  /* The story in screens of scrolling. Formations: 0 field, 1 key, 2 rings, 3 blocks, 4 locked, 5 wall, 6 phone, 7 opened, 8 key again. */
  const END = 9.7;
  const FORM = [[1.35, 0], [1.9, 1], [2.4, 1], [2.95, 2], [4.1, 2], [4.65, 3], [5, 3], [5.6, 4], [6.5, 4], [7.1, 5], [7.55, 5], [8.15, 6], [8.45, 6], [8.85, 7], [9.2, 7], [9.6, 8]];
  const YAW = [[1.95, 0], [2.95, 0.42], [4.1, -0.34], [4.65, -0.42], [5.35, 0.1], [5.95, 0], [6.5, 0], [7.1, -0.4], [7.5, 0.25], [7.75, 0]];
  const PITCH = [[1.95, 0], [2.95, 0.2], [4.1, 0.12], [4.65, -0.16], [5.5, 0.1], [5.95, 0], [6.5, 0], [7.1, 0.1], [7.5, -0.08], [7.75, 0]];
  const DOLLY = [[6.5, 0], [7.1, 300], [7.5, -200], [7.75, 0]];
  const STEPS = [[1.95, 2.5], [2.65, 4.25], [4.4, 5.8], [5.9, 6.95], [7, 7.45], [8.05, 9.15]];
  const FOLLOW = 2.05; // where "Follow your key" lands
  const KEYS = 400, PASS = 24, STAGES = 9;

  window.AuthStory = function AuthStory({ canvas, story, view, hero, range, line, steps, counter, handset, closing, closePlain }) {
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, powerPreference: "high-performance" });
    if (!gl) return null;

    function program(vs, fs) {
      const p = gl.createProgram();
      for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
        const s = gl.createShader(type);
        gl.shaderSource(s, src.replace(/^\s+#version/, "#version")); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
        gl.attachShader(p, s);
      }
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      const u = {};
      for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) { const { name } = gl.getActiveUniform(p, i); u[name] = gl.getUniformLocation(p, name); }
      return { p, u };
    }
    const glyphs = program(VERT, FRAG), back = program(BACK_VERT, BACK_FRAG);
    const at = (name) => gl.getAttribLocation(glyphs.p, name);
    const A = { q: at("q"), pA: at("pA"), rA: at("rA"), pB: at("pB"), rB: at("rB"), ch: at("ch"), m: at("m") };
    const vao = gl.createVertexArray(), empty = gl.createVertexArray(), quad = gl.createBuffer(), info = gl.createBuffer();
    const stages = Array.from({ length: STAGES }, () => gl.createBuffer());
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-.5, -.5, .5, -.5, -.5, .5, .5, .5]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(A.q); gl.vertexAttribPointer(A.q, 2, gl.FLOAT, false, 0, 0);
    for (const k of ["pA", "rA", "pB", "rB", "ch", "m"]) { gl.enableVertexAttribArray(A[k]); gl.vertexAttribDivisor(A[k], 1); }
    gl.bindBuffer(gl.ARRAY_BUFFER, info);
    gl.vertexAttribPointer(A.ch, 4, gl.FLOAT, false, 32, 0); gl.vertexAttribPointer(A.m, 4, gl.FLOAT, false, 32, 16);
    gl.bindVertexArray(null);

    const back2d = document.createElement("canvas"), pen = back2d.getContext("2d");
    const tex = gl.createTexture();
    let W = 0, H = 0, dpr = 1, unit = 1, small = false, nField = 0, N = 0, data = null, spot = null;
    let phone = { x: 0, y: 0, w: 0, h: 0 }, midY = 0;

    /* All characters in use, drawn once into a texture. */
    function buildAtlas(list) {
      back2d.width = 1280; back2d.height = 2304; // 16 x 16 cells of 80 x 144
      pen.clearRect(0, 0, 1280, 2304);
      pen.font = '600 117px "Red Hat Mono", Consolas, monospace';
      pen.textAlign = "center"; pen.textBaseline = "alphabetic"; pen.fillStyle = "#fff";
      list.forEach((c, i) => pen.fillText(c, (i % 16) * 80 + 40, Math.floor(i / 16) * 144 + 110, 78));
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, back2d);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }

    /* Widest letters that let n characters fit into a box. */
    function fit(n, boxW, boxH, maxAdv) {
      let best = { cols: n, adv: 0 };
      for (let cols = 1; cols <= n; cols++) {
        const adv = Math.min(maxAdv, boxW / cols, boxH / (Math.ceil(n / cols) * 1.95));
        if (adv > best.adv || (adv === best.adv && cols > best.cols)) best = { cols, adv };
      }
      return best;
    }
    /* No short last line. */
    const even = (n, box) => (n % box.cols && n % box.cols < box.cols * 0.7 ? { ...box, cols: Math.ceil(n / Math.ceil(n / box.cols)) } : box);
    /* Position of character i of n in centred lines. */
    function cell(i, n, { cols, adv }, cx, cy) {
      const rows = Math.ceil(n / cols), row = Math.floor(i / cols);
      return [cx + ((i % cols) - (Math.min(cols, n) - 1) / 2) * adv, cy + ((rows - 1) / 2 - row) * adv * 1.95];
    }

    function build() {
      const f = H * 1.1;
      let seed = 7;
      const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647); // same layout on every visit
      const cols = data.cols, field = data.field;
      nField = Math.floor(field.length / cols) * cols;
      N = nField + PASS + KEYS;
      const plain = [...data.key], cipher = data.text, pass = [...data.pass].slice(0, PASS), L = Math.min(cipher.length, KEYS);
      const dataStart = cipher.lastIndexOf(".") + 1, n = plain.length;

      const list = [...new Set([...field, ...cipher, ...plain, ...pass])].slice(0, 256);
      const index = new Map(list.map((c, i) => [c, i]));
      buildAtlas(list);

      const S = Array.from({ length: STAGES }, () => new Float32Array(N * 8));
      const set = (s, i, x, y, z, adv, alpha, pitch = 0, yaw = 0) => S[s].set([x, y, z, adv, pitch, yaw, alpha, 0], i * 8);
      const meta = new Float32Array(N * 8);

      const R = small ? Math.min(W * 0.25, H * 0.15) : Math.min(185, H * 0.225), ringStep = Math.min(W * (small ? 0.76 : 0.86) / pass.length, 46), perRing = 20;
      const scale = Math.min(1.15, W / 760), keyCells = keyShape(small ? 13 : 9.5), nKey = Math.min(nField, keyCells.length), keyY = midY + (small ? 104 : 92), lockedY = midY - (small ? 92 : 118);
      const wallAdv = small ? 15 : 20, wallLine = wallAdv * 2.1, keyRows = Math.ceil(L / cols), rows = nField / cols + keyRows, keyRow = Math.floor(rows / 2);
      let run = null;
      for (let i = 0; i < nField; i++) {
        const row = Math.floor(i / cols), col = i % cols, a = rnd(), b = rnd();
        // 0 and 1: pieces of locked text floating at many depths
        if (col % 27 === 0 || !run) { const z = mix(-1700, 120, Math.sqrt(rnd())), e = (f - z) / f; run = { z, x: (rnd() - 0.5) * 1.6 * W * e, y: (rnd() - 0.5) * 1.15 * H * e, adv: mix(11, 17, rnd()), a: mix(0.16, 0.5, rnd()) }; }
        const x0 = run.x + (col % 27) * run.adv;
        set(0, i, x0, run.y, run.z, run.adv, run.a);
        set(1, i, x0, run.y + Math.sign(run.y || 1) * H * 0.22, run.z - 500, run.adv, run.a * 0.7);
        // 2: one ring per password letter, the rest circles far around them
        const ring = i % perRing === 0 ? -1 : Math.floor(i / perRing);
        let rate;
        if (ring >= 0 && ring < pass.length) {
          rate = ringRate(ring);
          set(2, i, (ring - (pass.length - 1) / 2) * ringStep, (i % perRing) / perRing * Math.PI * 2, R, ringStep * 0.72, 0.95);
        } else {
          rate = 1;
          const x = (a - 0.5) * 2.6 * W;
          set(2, i, x, x * 0.006 + Math.floor(b * 7) * 0.9, mix(R * 2.6, R * 5, b), 14, small ? 0.14 : 0.3);
        }
        // 3 and 4: a key made of locked text
        if (i < nKey) {
          const [x, y, z, adv] = keyCells[i];
          for (const s of [3, 4]) set(s, i, (x + 25) * scale, y * scale + keyY, z * scale, adv * scale, z > 0 ? 1 : z < 0 ? 0.28 : 0.4);
        } else {
          for (const s of [3, 4]) set(s, i, x0, run.y + Math.sign(run.y || 1) * H * 0.3, run.z - 600, run.adv, run.a * 0.6);
        }
        // 5 to 8: the server, one locked entry per line
        const line5 = row < keyRow ? row : row + keyRows, wx = (col - (cols - 1) / 2) * wallAdv, wy = ((rows - 1) / 2 - line5) * wallLine;
        const wz = (wx * wx) / (W * 3);
        set(5, i, wx, wy, wz, wallAdv, 0.85);
        for (const s of [6, 7, 8]) set(s, i, wx, wy, wz - 330, wallAdv, 0.4);
        meta.set([0, index.get(field[i]), 0, 0, a, b, rate, 0], i * 8);
      }

      // The password: one letter per ring
      for (let k = 0; k < PASS; k++) {
        const i = nField + k, on = k < pass.length, x = (k - (pass.length - 1) / 2) * ringStep;
        for (let s = 0; s < STAGES; s++) set(s, i, x, s === 2 ? 0 : midY, s === 2 ? R + 3 : 0, ringStep * 0.8, on && s === 2 ? 1 : 0);
        const g = on ? index.get(pass[k]) ?? 0 : 0;
        meta.set([g, g, 2, 0, 0.3, 0.3, ringRate(k), 0], i * 8);
      }

      // The key itself: characters n plain, L locked
      const big = even(n, fit(n, W * 0.86, H * 0.4, small ? 30 : 46));
      const lockedBox = fit(L, W * 0.86, H * 0.36, small ? 24 : 38);
      const inPhone = fit(L, phone.w - 34, phone.h * 0.5, 30), openPhone = even(n, fit(n, phone.w - 34, phone.h * 0.3, 30));
      const bytes = plain.map((c) => new TextEncoder().encode(c).length);
      const offsets = bytes.map((_, i) => bytes.slice(0, i).reduce((s, v) => s + v, 0));
      const blocks = Math.ceil((offsets[n - 1] + bytes[n - 1]) / 16), blockAdv = Math.min(W * 0.86 / 16, 40, H * 0.24 / (blocks * 1.95));
      const blockTop = keyY - (small ? 128 : 150) * Math.max(scale, 0.75);
      for (let k = 0; k < KEYS; k++) {
        const i = nField + PASS + k, j = k - dataStart, isPlain = j >= 0 && j < n, on = k < L;
        const p = isPlain ? j : 0, vis = isPlain ? 1 : 0, all = on ? 1 : 0;
        set(0, i, spot.x + (p / n - 0.5) * 60, spot.y, 0, 3, 0);
        const [x1, y1] = cell(p, n, big, 0, midY);
        set(1, i, x1, y1, 0, big.adv, vis); set(8, i, x1, y1, 0, big.adv, vis);
        const wait = Math.min(small ? 11 : 17, W * 0.86 / n);
        set(2, i, (p - (n - 1) / 2) * wait, midY + R + (small ? 44 : 66), 0, wait, vis);
        const block = Math.floor(offsets[p] / 16);
        set(3, i, (offsets[p] % 16 - 7.5) * blockAdv, blockTop - block * blockAdv * 2.15, 30, blockAdv, vis);
        const [x4, y4] = cell(k, L, lockedBox, 0, lockedY);
        set(4, i, x4, y4, 40, lockedBox.adv, all);
        const c5 = k % cols, wx = (c5 - (cols - 1) / 2) * wallAdv;
        set(5, i, wx, ((rows - 1) / 2 - keyRow - Math.floor(k / cols)) * wallLine, (wx * wx) / (W * 3), wallAdv, all);
        const [x6, y6] = cell(k, L, inPhone, phone.x, phone.y - phone.h * 0.12);
        set(6, i, x6, y6, 0, inPhone.adv, all);
        const [x7, y7] = cell(p, n, openPhone, phone.x, phone.y - phone.h * 0.12);
        set(7, i, x7, y7, 0, openPhone.adv, vis);
        meta.set([isPlain ? index.get(plain[j]) ?? 0 : -1, on ? index.get(cipher[k]) ?? 0 : 0, 1, on ? k / L : 0, 0.5, 0.5, 0, k < 2 ? 0 : k < dataStart - 1 && k > 2 ? 1 : k < dataStart ? 0 : 2], i * 8);
      }
      S.forEach((arr, s) => { gl.bindBuffer(gl.ARRAY_BUFFER, stages[s]); gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW); });
      gl.bindBuffer(gl.ARRAY_BUFFER, info); gl.bufferData(gl.ARRAY_BUFFER, meta, gl.STATIC_DRAW);
      bound = -1;
    }
    /* A key cut out of lines of text, in three layers. */
    function keyShape(adv) {
      const cells = [];
      for (const z of [24, 0, -24]) for (let y = 126; y > -128; y -= adv * 1.6) for (let x = -355; x < 300; x += adv) {
        if (((x + 230) ** 2 + y ** 2 < 125 ** 2 && (x + 252) ** 2 + y ** 2 > 58 ** 2) || (x > -120 && x < 290 && Math.abs(y) < 29) || (y < -20 && ((x > 172 && x < 215 && y > -96) || (x > 238 && x < 288 && y > -76)))) cells.push([x, y, z, adv]);
      }
      return cells;
    }
    const ringRate = (k) => (3 + ((k * 5) % 7)) * (k % 2 ? -1 : 1); // whole turns, so the letters line up again

    let bound = -1;
    function bind(a) {
      if (a === bound) return;
      bound = a;
      gl.bindBuffer(gl.ARRAY_BUFFER, stages[a]);
      gl.vertexAttribPointer(A.pA, 4, gl.FLOAT, false, 32, 0); gl.vertexAttribPointer(A.rA, 4, gl.FLOAT, false, 32, 16);
      gl.bindBuffer(gl.ARRAY_BUFFER, stages[Math.min(a + 1, STAGES - 1)]);
      gl.vertexAttribPointer(A.pB, 4, gl.FLOAT, false, 32, 0); gl.vertexAttribPointer(A.rB, 4, gl.FLOAT, false, 32, 16);
    }

    /* ---------- What is on screen at one moment ---------- */
    const pointer = { x: 0, y: 0, t: -1e9 }, lens = { x: 0, y: 0 };
    let force = 0, focusLine = false, shownStep = -1, shownCount = -1;
    const lensSize = () => clamp(W * 0.135, 104, 190);
    const barX = () => 22 + (range.value / 1000) * (W - 44);

    function moveLens(now, dt) {
      const t = now / 1000, idle = now - pointer.t > 2600;
      const tx = idle ? W * (0.46 + 0.36 * Math.sin(t * 0.45 + 4.4)) : pointer.x;
      const ty = idle ? H * (0.6 + 0.24 * Math.sin(t * 0.7 + 0.3)) : pointer.y;
      const k = 1 - Math.exp(-dt * (idle ? 2.2 : 14));
      lens.x = mix(lens.x, tx, k); lens.y = mix(lens.y, ty, k);
    }

    /* The lens is a circle. Growing without limit, its edge becomes the straight line. */
    function clipHero(open, x) {
      const r0 = lensSize(), r = r0 * Math.pow(W * 60 / r0, open), edge = mix(lens.x + r0, x, open);
      const cy = mix(lens.y, H / 2, open), cx = edge - r;
      const shape = (pad) => open >= 1 ? `inset(0 ${W - x - pad}px 0 0)` : `circle(${r + pad}px at ${cx}px ${cy}px)`;
      hero.plain.style.clipPath = shape(0);
      hero.rim.style.clipPath = shape(4);
      return { cx, cy, r };
    }

    function draw(o) {
      const { u: g } = glyphs, { u: b } = back;
      gl.viewport(0, 0, canvas.width, canvas.height);
      for (const [p, u] of [[back.p, b], [glyphs.p, g]]) {
        gl.useProgram(p);
        gl.uniform2f(u.uRes, W, H); gl.uniform1f(u.uDpr, canvas.width / W); gl.uniform1f(u.uRad, o.radius);
        gl.uniform4f(u.uLine, o.lineX - W / 2, 0, Math.cos(o.tilt), Math.sin(o.tilt)); gl.uniform4f(u.uRect, o.rect.x, o.rect.y, o.rect.w / 2, o.rect.h / 2);
      }
      gl.bindVertexArray(empty);
      gl.useProgram(back.p); gl.disable(gl.BLEND);
      gl.uniform3fv(b.uServer, o.server); gl.drawArrays(gl.TRIANGLES, 0, 3);
      const a = Math.min(Math.floor(o.form), STAGES - 1), turn = (s) => (s === 3 || s === 4 ? 1 : 0);
      gl.bindVertexArray(vao); bind(a);
      gl.useProgram(glyphs.p); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform1f(g.uT, o.form - a); gl.uniform1f(g.uF, H * 1.1); gl.uniform1f(g.uTime, o.time);
      gl.uniform1f(g.uSpin, o.spin); gl.uniform1f(g.uLock, o.lock); gl.uniform1f(g.uTurn, o.turn);
      gl.uniform1f(g.uTurnY, a === 1 || a === 2 && o.form - a < 0.001 ? midY : mix(midY, midY + (small ? 104 : 92), clamp(o.form - 2, 0, 1)));
      gl.uniform1f(g.uAmp, small ? 110 : 190); gl.uniform1f(g.uBlend, o.blend); gl.uniform1f(g.uTile, 1);
      gl.uniform4f(g.uMode, a === 2 ? 1 : 0, a === 1 ? 1 : 0, a < 2 ? 1 : 0, a < 1 ? 1 : 0);
      gl.uniform2f(g.uTurnAB, turn(a), turn(a + 1)); gl.uniform2f(g.uField, o.field[0], o.field[1]);
      gl.uniform3f(g.uCam, o.yaw, o.pitch, o.dolly); gl.uniform3f(g.uLens, o.lens.x, o.lens.y, o.lens.r);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, N);
      gl.bindVertexArray(null);
    }

    const COBALT = [0.145, 0.341, 0.839], NAVY = [0.043, 0.075, 0.204], FAR = 1e5;
    function showStory(u, now, dt) {
      moveLens(now, dt);
      force = clamp(force + (focusLine ? dt : -dt) * 2.5, 0, 1);
      const open = Math.max(ease(clamp((u - 0.12) / 0.75, 0, 1)), ease(force)), sweep = ease(clamp((u - 1.3) / 0.6, 0, 1));
      const x = mix(barX(), W * 1.04, sweep), inHero = u < 1.95;
      hero.el.hidden = !inHero;
      let clip = null;
      if (inHero) {
        clip = clipHero(open, x);
        hero.el.classList.toggle("bar", open >= 1);
        line.style.transform = `translateX(${x}px)`;
        line.style.opacity = open >= 1 ? 1 : 0;
        hero.el.style.setProperty("--rest", 1 - clamp((u - 1.3) / 0.3, 0, 1));
      }

      let step = STEPS.findIndex(([a, b]) => u >= a && u < b);
      const lineX = u < 5.85 ? (open >= 1 ? (inHero ? x : FAR) : -FAR) : mix(W * 1.08, -W * 0.08, clamp((u - 5.85) / 1.05, 0, 1));
      if (step === 3 && !small && lineX < 600) step = -1; // the line is about to pass the words
      if (step !== shownStep) {
        shownStep = step;
        steps.forEach((li, i) => li.classList.toggle("on", i === step));
      }
      view.classList.toggle("done", u > 9.2);
      view.classList.toggle("dark", u > (small ? 6.6 : 6.9) && u < 9.5);

      const count = Math.round(600000 * clamp((u - 2.95) / 1.1, 0, 1)), counting = u > 2.7 && u < 4.3;
      counter.classList.toggle("on", counting);
      if (counting && count !== shownCount) { shownCount = count; counter.textContent = count.toLocaleString("en"); }

      const rise = ease(clamp((u - 7.5) / 0.55, 0, 1)), grow = ease(clamp((u - 9.2) / 0.45, 0, 1));
      const rect = rise > 0
        ? { x: phone.x, y: mix(phone.y - H * 1.1, phone.y * (1 - grow), rise), w: mix(phone.w, W * 1.1, grow), h: mix(phone.h, H * 1.1, grow) }
        : { x: FAR, y: FAR, w: 1, h: 1 };
      handset.hidden = !(rise > 0 && grow < 1);
      if (!handset.hidden) {
        handset.style.width = `${rect.w}px`; handset.style.height = `${rect.h}px`;
        handset.style.transform = `translate(${W / 2 + rect.x - rect.w / 2}px, ${H / 2 - rect.y - rect.h / 2}px)`;
        handset.style.opacity = 1 - clamp(grow * 3, 0, 1);
        handset.classList.toggle("a", u > 8.2); handset.classList.toggle("b", u > 8.4);
      }

      const sway = u > 1.95 && u < 7.4 && now - pointer.t < 1e4 ? (pointer.x / W - 0.5) * 0.1 : 0;
      draw({
        form: track(u, FORM), time: now / 1000, spin: track(u, [[2.98, 0], [4.35, 1]]), turn: track(u, [[4.95, 0], [5.6, Math.PI]]),
        lock: u < 7 ? track(u, [[5.05, 0], [5.6, 1]]) : track(u, [[8.5, 1], [8.9, 0]]),
        blend: track(u, [[7.1, 0], [7.45, 1], [7.55, 1], [7.9, 0]]),
        yaw: track(u, YAW) + sway, pitch: track(u, PITCH), dolly: track(u, DOLLY),
        lineX, tilt: 0.24 * Math.sin(Math.PI * clamp((u - 5.85) / 1.05, 0, 1)), rect, radius: small ? 26 : 34,
        server: COBALT.map((c, i) => mix(c, NAVY[i], u > 1.95 ? 1 : open)),
        field: [track(u, [[1.3, 0], [1.9, 0.45], [2.95, 0.9], [7.4, 0.9], [7.5, 0]]), track(u, [[0, 0.6], [0.9, 0.8], [6, 0.9], [7, 1]])],
        lens: clip && open < 1 ? { x: clip.cx - W / 2, y: H / 2 - clip.cy, r: Math.min(clip.r, 4000) } : { x: 0, y: 0, r: 0 },
      });
    }

    /* The last scene: the same field and the same lens, which now opens one answer. */
    function showClosing(p, now, dt) {
      moveLens(now, dt);
      const o = ease(clamp((p - 0.35) / 0.55, 0, 1)), r = mix(lensSize() * 0.7, Math.hypot(W, H) * 0.42, o);
      const x = mix(lens.x, W / 2, o), y = mix(lens.y, H * 0.46, o);
      closePlain.style.clipPath = `circle(${r}px at ${x}px ${y}px)`;
      draw({ form: 0, time: now / 1000, spin: 0, turn: 0, lock: 1, blend: 0, yaw: 0, pitch: 0, dolly: 0, lineX: -FAR, tilt: 0, rect: { x: FAR, y: FAR, w: 1, h: 1 }, radius: 0, server: COBALT, field: [0, 0.75], lens: { x: x - W / 2, y: H / 2 - y, r } });
    }

    /* ---------- Running ---------- */
    let live = false, raf = 0, last = 0, cur = null, host = view, seen = false;
    const target = () => (scrollY - story.offsetTop) / unit;
    function frame(now) {
      raf = 0;
      if (!live || !seen || document.hidden) return;
      const dt = Math.min(0.05, (now - last) / 1000 || 0.016);
      last = now;
      if (host === view) {
        const t = clamp(target(), 0, END);
        cur = cur === null || Math.abs(t - cur) > 1.6 ? t : mix(cur, t, 1 - Math.exp(-dt * 11));
        showStory(cur, now, dt);
      } else {
        const r = closing.getBoundingClientRect();
        showClosing(clamp((innerHeight - r.top) / r.height, 0, 1), now, dt);
      }
      raf = requestAnimationFrame(frame);
    }
    const wake = () => { if (!raf && live) { last = performance.now(); raf = requestAnimationFrame(frame); } };
    const watch = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) {
        const next = e.target === story ? view : closing;
        if (host !== next) { host = next; host.prepend(canvas); }
      }
      seen = [story, closing].some((el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; });
      if (seen) wake();
    });
    document.addEventListener("visibilitychange", wake);

    function measure() {
      W = view.clientWidth; H = view.clientHeight; small = W < 768;
      dpr = Math.min(devicePixelRatio || 1, 2);
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      unit = H * (small ? 0.8 : 0.88);
      story.style.height = `${END * unit + H}px`;
      follow.style.top = `${FOLLOW * unit}px`;
      midY = small ? H * 0.13 : Math.min(80, H * 0.1);
      const h = small ? Math.min(H * 0.6, 460) : Math.min(H * 0.74, 610);
      phone = { x: 0, y: small ? H / 2 - 20 - h / 2 : midY * 0.55, w: h * 0.49, h };
      const c = hero.plain.querySelector("li code")?.getBoundingClientRect(), v = view.getBoundingClientRect();
      spot = c?.width ? { x: c.left + c.width / 2 - v.left - W / 2, y: H / 2 - (c.top + c.height / 2 - v.top) } : { x: 0, y: 0 };
      if (!lens.x) { lens.x = W * 0.2; lens.y = H * 0.66; }
    }
    const follow = document.createElement("span");
    follow.id = "your-key"; follow.className = "follow";
    story.append(follow);

    const seePointer = (e) => { const r = host.getBoundingClientRect(), p = e.touches ? e.touches[0] : e; pointer.x = p.clientX - r.left; pointer.y = p.clientY - r.top; pointer.t = performance.now(); };
    for (const el of [view, closing]) for (const type of ["pointermove", "pointerdown", "touchmove"]) el.addEventListener(type, seePointer, { passive: true });
    range.addEventListener("focus", () => { focusLine = range.matches(":focus-visible"); });
    range.addEventListener("blur", () => { focusLine = false; });

    return {
      start() { live = true; cur = null; measure(); build(); watch.observe(story); watch.observe(closing); },
      stop() { live = false; story.style.height = ""; watch.disconnect(); hero.el.hidden = false; canvas.remove(); view.prepend(canvas); host = view; },
      resize() { hero.el.hidden = false; measure(); build(); },
      setData(next) { data = { ...data, ...next }; if (live) build(); },
      size: () => [view.clientWidth, view.clientHeight],
      canvas,
    };
  };
}
