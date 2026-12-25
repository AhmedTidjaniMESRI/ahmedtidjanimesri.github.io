/**
 * Fond galactique en WebGL (shaders) — remplace le rendu 2D quand le navigateur le permet.
 *
 * Deux passes par image :
 *  1. Nébuleuse volumétrique (bras en spirale déformés par du bruit, poussière qui
 *     absorbe la lumière, gaz cyan / rose / or) calculée à BASSE résolution : elle est
 *     floue par nature, donc ça ne se voit pas, et ça coûte 4 fois moins cher.
 *  2. Étoiles nettes (trois couches à profondeurs différentes, parallaxe souris et défilement),
 *     bloom, météores, tonemapping filmique, vignettage et grain de pellicule.
 *
 * Les textures de bruit et d'étoiles sont générées une seule fois au démarrage.
 * La qualité suit le palier de perf.js (résolution, taille de la nébuleuse, cadence).
 * Si WebGL ou les shaders échouent, la fonction renvoie false et galaxy.js prend le relais en 2D.
 */

import { getQuality, isSuspended, onPerfChange, reportFrame } from './perf.js';

// Part de la résolution utilisée pour la nébuleuse, selon le palier de performance
const NEB_SCALE = { high: 0.5, medium: 0.42, low: 0.3, minimal: 0.3 };
const ROT_SPEED = 0.02; // rad/s : rotation lente du disque
const NEB_INTERVAL = 0.03; // s : la nébuleuse évolue lentement, on la recalcule à ~30 Hz
const GL_OPTS = { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false };

/* --------------------------------------------------------------------------
   Shaders
   -------------------------------------------------------------------------- */
const VERT = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const PRECISION = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif`;

// Passe 1 : nébuleuse (sortie encodée à moitié pour tenir dans une texture 8 bits)
const NEB_FRAG = PRECISION + `
uniform sampler2D uNoise;
uniform vec2 uCenter;
uniform vec2 uAspect;
uniform vec2 uMouse;
uniform float uTime;
uniform float uRot;
varying vec2 vUv;

float fbm(vec2 p) {
  float s = 0.5 * texture2D(uNoise, p).r;
  s += 0.25 * texture2D(uNoise, p * 2.03 + vec2(0.31, 0.17)).g;
  s += 0.125 * texture2D(uNoise, p * 4.07 + vec2(0.73, 0.41)).b;
  s += 0.0625 * texture2D(uNoise, p * 8.21 + vec2(0.11, 0.89)).a;
  return s / 0.9375;
}

void main() {
  vec2 p = (vUv - 0.5) * uAspect + uMouse * 0.01;
  vec2 q = p - uCenter;

  // rotation du disque puis inclinaison (le disque est vu de biais)
  float ca = cos(uRot);
  float sa = sin(uRot);
  q = vec2(ca * q.x - sa * q.y, sa * q.x + ca * q.y);
  q.y /= 0.5;
  float r = length(q) + 0.001;

  // bras déformés par du bruit de domaine : pas de spirale parfaite, plus organique
  vec2 w = vec2(fbm(q * 1.6 + vec2(0.0, uTime * 0.01)), fbm(q * 1.6 + vec2(4.3, 1.9))) - 0.5;
  vec2 qw = q + w * 0.28;
  float rw = length(qw) + 0.001;
  float phase = 2.0 * (atan(qw.y, qw.x) - 2.2 * log(rw));
  float arms = pow(0.5 + 0.5 * cos(phase), 2.2);

  float disc = exp(-r * 2.4);
  float core = exp(-r * 7.0);

  // gaz lumineux, plus dense dans les bras, détail fin
  float gasN = fbm(q * 4.0 + w * 1.4 + vec2(3.0, -2.0));
  float gas = disc * (0.08 + arms) * smoothstep(0.35, 0.85, gasN);

  // poussière : fines bandes sombres qui absorbent la lumière derrière elles
  float dustN = fbm(q * 7.0 - w * 1.2 + vec2(-1.0, 2.0));
  float dust = smoothstep(0.55, 0.8, dustN) * arms * exp(-r * 1.8);
  float absorb = exp(-dust * 1.3);

  // couleurs d'émission : cyan (oxygène ionisé), rose (hydrogène), violet en périphérie
  float colN = fbm(q * 3.0 + vec2(7.0, 3.0));
  vec3 cyan = vec3(0.10, 0.62, 1.0);
  vec3 rose = vec3(0.95, 0.28, 0.66);
  vec3 violet = vec3(0.45, 0.35, 1.0);
  vec3 emit = mix(cyan, rose, smoothstep(0.42, 0.72, colN));
  emit = mix(emit, violet, smoothstep(0.6, 0.9, fbm(q * 2.0 + vec2(9.0, 1.0))) * 0.5);

  vec3 gold = vec3(1.0, 0.7, 0.42);
  vec3 col = emit * gas * 0.55;
  col += gold * core * 1.1;
  col += gold * pow(core, 0.5) * 0.06;
  col += vec3(0.25, 0.32, 1.0) * disc * 0.05;
  col *= absorb;
  col *= 1.0 - dust * 0.35;

  // fond spatial bleu nuit, qui s'assombrit vers les bords
  col += vec3(0.008, 0.012, 0.03) * (1.2 - smoothstep(0.0, 1.0, length(p)));

  gl_FragColor = vec4(col * 0.5, 1.0);
}`;

// Passe 2 : étoiles, bloom, météores, tonemapping, vignettage, grain (pleine résolution)
const COMP_FRAG = PRECISION + `
uniform sampler2D uNeb;
uniform sampler2D uStar1;
uniform sampler2D uStar2;
uniform sampler2D uStar3;
uniform sampler2D uBloom;
uniform vec2 uAspect;
uniform vec2 uMouse;
uniform float uScroll;
uniform float uTime;
varying vec2 vUv;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

// Étoile filante : une trainée qui apparaît de temps en temps, puis s'éteint
float meteor(vec2 p) {
  float period = 9.0;
  float k = floor(uTime / period);
  float f = fract(uTime / period);
  float h1 = hash(vec2(k, 1.0));
  float h2 = hash(vec2(k, 2.0));
  float h3 = hash(vec2(k, 3.0));
  if (h3 > 0.45) return 0.0;
  float life = 0.16;
  if (f > life) return 0.0;
  float u = f / life;
  vec2 start = vec2((h1 - 0.5) * uAspect.x * 0.8, 0.5 + h2 * 0.15);
  vec2 dir = normalize(vec2(0.82, -0.57));
  vec2 head = start + dir * (u * 1.5);
  vec2 tail = head - dir * (0.22 + h2 * 0.12);
  vec2 pa = p - tail;
  vec2 ba = head - tail;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  float d = length(pa - ba * h);
  float streak = exp(-d * 420.0) * h * h;
  float headGlow = exp(-length(p - head) * 260.0);
  float fade = smoothstep(0.0, 0.15, u) * (1.0 - smoothstep(0.6, 1.0, u));
  return (streak * 0.9 + headGlow) * fade;
}

void main() {
  vec2 p = (vUv - 0.5) * uAspect;
  vec3 nb = texture2D(uNeb, vUv).rgb * 2.0;
  vec3 col = nb;

  // trois couches d'étoiles : plus une couche est proche, plus elle bouge avec la souris
  vec2 drift = vec2(uTime * 0.0009, uTime * 0.0002);
  vec2 par1 = uMouse * 0.004 + vec2(0.0, uScroll * 0.01);
  vec2 par2 = uMouse * 0.010 + vec2(0.0, uScroll * 0.03);
  vec2 par3 = uMouse * 0.020 + vec2(0.0, uScroll * 0.06);
  vec3 s1 = texture2D(uStar1, p + par1 + drift).rgb;
  vec3 s2 = texture2D(uStar2, p * 1.15 + par2 + drift * 1.5).rgb;
  vec3 s3 = texture2D(uStar3, p * 0.85 + par3 + drift * 2.0).rgb;
  vec3 bl = texture2D(uBloom, p * 0.85 + par3 + drift * 2.0).rgb;
  // Plus d'étoiles dans la Voie lactée : la nébuleuse sert de carte de densité (aucune lecture de texture en plus)
  float band = dot(nb, vec3(0.333));
  col += s1 * (0.9 + 3.0 * band) + s2 * (1.0 + 2.0 * band) + s3 * 1.2 + bl * 0.35;

  col += meteor(p) * vec3(0.78, 0.92, 1.0);

  // vignettage doux
  vec2 v = vUv - 0.5;
  float vig = 1.0 - smoothstep(0.2, 0.85, length(v * vec2(1.0, 1.15)));
  col *= 0.45 + 0.55 * vig;

  // tonemapping filmique (ACES) : les hautes lumières se compressent au lieu de cramer
  col = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);
  col = pow(col, vec3(0.95));

  // grain de pellicule : casse les bandes des dégradés sombres
  float g = hash(gl_FragCoord.xy + fract(uTime) * 61.7) - 0.5;
  col += g * 0.035;

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

const NEB_UNIFORMS = ['uNoise', 'uCenter', 'uAspect', 'uMouse', 'uTime', 'uRot'];
const COMP_UNIFORMS = ['uNeb', 'uStar1', 'uStar2', 'uStar3', 'uBloom', 'uAspect', 'uMouse', 'uScroll', 'uTime'];

/* --------------------------------------------------------------------------
   Générateurs de textures (CPU, une seule fois)
   -------------------------------------------------------------------------- */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Bruit périodique lisse sur 4 canaux indépendants (RGBA), à trois échelles
function makeNoiseData(N) {
  const data = new Uint8Array(N * N * 4);
  const rnd = mulberry32(4242);
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  for (let ch = 0; ch < 4; ch++) {
    const field = new Float32Array(N * N);
    [[4, 0.55], [8, 0.3], [16, 0.15]].forEach(([L, weight]) => {
      const grid = new Float32Array(L * L);
      for (let i = 0; i < grid.length; i++) grid[i] = rnd();
      for (let y = 0; y < N; y++) {
        const gy = (y / N) * L;
        const iy = Math.floor(gy);
        const sy = fade(gy - iy);
        const y0 = iy % L;
        const y1 = (iy + 1) % L;
        for (let x = 0; x < N; x++) {
          const gx = (x / N) * L;
          const ix = Math.floor(gx);
          const sx = fade(gx - ix);
          const x0 = ix % L;
          const x1 = (ix + 1) % L;
          const a = grid[y0 * L + x0];
          const b = grid[y0 * L + x1];
          const c = grid[y1 * L + x0];
          const d = grid[y1 * L + x1];
          const top = a + (b - a) * sx;
          const bottom = c + (d - c) * sx;
          field[y * N + x] += weight * (top + (bottom - top) * sy);
        }
      }
    });
    let min = Infinity;
    let max = -Infinity;
    for (const v of field) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
    const span = max - min || 1;
    for (let i = 0; i < N * N; i++) {
      data[i * 4 + ch] = Math.round(((field[i] - min) / span) * 255);
    }
  }
  return data;
}

const STAR_TINTS = [
  [255, 246, 236], // blanc chaud
  [206, 228, 255], // blanc-bleu
  [255, 236, 196], // jaune
  [255, 196, 130]  // orangé
];

function tintFor(rnd) {
  const r = rnd();
  if (r < 0.56) return STAR_TINTS[0];
  if (r < 0.78) return STAR_TINTS[1];
  if (r < 0.92) return STAR_TINTS[2];
  return STAR_TINTS[3];
}

// Copies décalées d'un motif près du bord, pour que la tuile se répète sans couture
function wrapOffsets(v, R, S) {
  const o = [0];
  if (v - R < 0) o.push(S);
  if (v + R > S) o.push(-S);
  return o;
}

// Tuile 1024² d'étoiles sur fond noir (répétée en mosaïque, additionnée à l'écran)
function makeStarTile(seed, count, opts) {
  const S = 1024;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const g = c.getContext('2d');
  g.fillStyle = '#000';
  g.fillRect(0, 0, S, S);
  g.globalCompositeOperation = 'lighter';
  const rnd = mulberry32(seed);

  for (let i = 0; i < count; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const m = Math.pow(rnd(), opts.bias); // beaucoup d'étoiles faibles, peu de brillantes
    const rad = opts.minR + (opts.maxR - opts.minR) * m;
    const amp = opts.minI + (opts.maxI - opts.minI) * m;
    const [cr, cg, cb] = tintFor(rnd);
    const R = rad * opts.glow;

    for (const ox of wrapOffsets(x, R, S)) {
      for (const oy of wrapOffsets(y, R, S)) {
        const px = x + ox;
        const py = y + oy;
        const grad = g.createRadialGradient(px, py, 0, px, py, R);
        grad.addColorStop(0, `rgba(${cr},${cg},${cb},${amp})`);
        grad.addColorStop(0.2, `rgba(${cr},${cg},${cb},${amp * 0.5})`);
        grad.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
        g.fillStyle = grad;
        g.fillRect(px - R, py - R, R * 2, R * 2);
      }
    }

    // aigrettes de diffraction (croix lumineuse) pour les plus belles étoiles
    if (opts.spikes && m > opts.spikes) {
      const L = rad * (5 + 9 * m);
      for (const ox of wrapOffsets(x, L, S)) {
        for (const oy of wrapOffsets(y, L, S)) {
          const px = x + ox;
          const py = y + oy;
          const hg = g.createLinearGradient(px - L, py, px + L, py);
          hg.addColorStop(0, `rgba(${cr},${cg},${cb},0)`);
          hg.addColorStop(0.5, `rgba(${cr},${cg},${cb},${amp * 0.7})`);
          hg.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
          g.fillStyle = hg;
          g.fillRect(px - L, py - 0.6, L * 2, 1.2);
          const vg = g.createLinearGradient(px, py - L, px, py + L);
          vg.addColorStop(0, `rgba(${cr},${cg},${cb},0)`);
          vg.addColorStop(0.5, `rgba(${cr},${cg},${cb},${amp * 0.7})`);
          vg.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
          g.fillStyle = vg;
          g.fillRect(px - 0.6, py - L, 1.2, L * 2);
        }
      }
    }
  }
  return c;
}

// Version floutée d'une tuile (halo des étoiles brillantes), sans couture aux bords
function makeBloomTile(src, blurPx) {
  const S = src.width;
  const M = 256; // marge : le flou ne voit jamais le bord de la tuile
  const big = document.createElement('canvas');
  big.width = S + 2 * M;
  big.height = S + 2 * M;
  const bg = big.getContext('2d');
  for (let ox = -1; ox <= 1; ox++) {
    for (let oy = -1; oy <= 1; oy++) {
      bg.drawImage(src, M + ox * S, M + oy * S);
    }
  }
  const out = document.createElement('canvas');
  out.width = S;
  out.height = S;
  const og = out.getContext('2d');
  if ('filter' in og) {
    og.filter = `blur(${blurPx}px)`;
    og.drawImage(big, -M, -M);
  } else {
    // Navigateurs sans filtre de canvas (Safari notamment) : flou par sous-échantillonnage, moins net mais doux
    const k = 8;
    const small = document.createElement('canvas');
    small.width = big.width / k;
    small.height = big.height / k;
    small.getContext('2d').drawImage(big, 0, 0, small.width, small.height);
    og.imageSmoothingEnabled = true;
    og.drawImage(small, -M, -M, big.width, big.height);
  }
  return out;
}

/* --------------------------------------------------------------------------
   Compilation
   -------------------------------------------------------------------------- */
function compileShader(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error(log || 'compilation shader impossible');
  }
  return s;
}

function compileProgram(gl, fragSrc, uniformNames) {
  const prog = gl.createProgram();
  gl.attachShader(prog, compileShader(gl, gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, compileShader(gl, gl.FRAGMENT_SHADER, fragSrc));
  gl.bindAttribLocation(prog, 0, 'aPos');
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(log || 'édition de liens impossible');
  }
  const loc = {};
  uniformNames.forEach((name) => { loc[name] = gl.getUniformLocation(prog, name); });
  return { prog, loc };
}

function compileAll(gl) {
  return {
    neb: compileProgram(gl, NEB_FRAG, NEB_UNIFORMS),
    comp: compileProgram(gl, COMP_FRAG, COMP_UNIFORMS)
  };
}

function makeTexture(gl, source, w, h) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  if (source instanceof Uint8Array) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
  } else {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  return tex;
}

/* --------------------------------------------------------------------------
   Démarrage
   -------------------------------------------------------------------------- */
let assets = null; // textures CPU, générées une seule fois
let controller = null; // pilotage (pause) depuis galaxy.js

function prepareAssets() {
  if (assets) return assets;
  const dense = makeStarTile(11, 1400, { bias: 3.4, minR: 0.45, maxR: 0.9, minI: 0.2, maxI: 0.7, glow: 2.4 });
  const medium = makeStarTile(29, 260, { bias: 2.6, minR: 1.0, maxR: 1.9, minI: 0.35, maxI: 0.9, glow: 3 });
  const bright = makeStarTile(47, 16, { bias: 1.6, minR: 2.0, maxR: 3.0, minI: 0.9, maxI: 1.0, glow: 3, spikes: 0.6 });
  assets = {
    noise: makeNoiseData(256),
    stars: [dense, medium, bright],
    bloom: makeBloomTile(bright, 8)
  };
  return assets;
}

/**
 * Lance le fond WebGL sur #galaxy-canvas.
 * Renvoie false si WebGL ou les shaders ne sont pas disponibles (le fond 2D prend le relais).
 */
export function startShaderGalaxy() {
  const canvas = document.getElementById('galaxy-canvas');
  if (!canvas) return false;

  // Test préalable sur une toile séparée : si les shaders échouent, la vraie toile reste libre pour le 2D.
  // Un rendu logiciel (pas de carte graphique) est plus lent en shaders que le 2D : on garde le 2D.
  const probe = document.createElement('canvas').getContext('webgl');
  if (!probe) return false;
  try {
    const info = probe.getExtension('WEBGL_debug_renderer_info');
    const renderer = info ? String(probe.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
    if (/swiftshader|llvmpipe|softpipe|basic render|software/i.test(renderer)) return false;
    compileAll(probe);
  } catch (err) {
    console.warn('[fond] shaders indisponibles, repli 2D :', err.message);
    return false;
  } finally {
    probe.getExtension('WEBGL_lose_context')?.loseContext();
  }

  const data = prepareAssets();

  let gl = null;
  let neb = null;
  let comp = null;
  let quadBuf = null;
  let noiseTex = null;
  let nebTex = null;
  let fbo = null;
  let starTex = [];
  let bloomTex = null;
  let W = 2;
  let H = 2;
  let FW = 2;
  let FH = 2;
  let aspect = 1;
  let frameMs = 1000 / 60 - 2;
  let still = false;
  let lastT = 0;
  let lost = false;
  let nebValid = false; // la nébuleuse est-elle à jour dans sa texture ?
  let lastNebT = 0;
  let paused = false;
  let hidden = document.hidden;
  let rafId = 0;
  let lastFrame = 0;
  let resizeTimer = null;

  const mouse = { x: 0, y: 0 };
  const mouseTarget = { x: 0, y: 0 };
  let scroll = 0;
  let scrollTarget = 0;

  function buildGL() {
    nebValid = false;
    gl = canvas.getContext('webgl', GL_OPTS);
    const progs = compileAll(gl);
    neb = progs.neb;
    comp = progs.comp;

    quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

    noiseTex = makeTexture(gl, data.noise, 256, 256);
    starTex = data.stars.map((c) => makeTexture(gl, c));
    bloomTex = makeTexture(gl, data.bloom);

    // Cible de la nébuleuse : taille fixée au redimensionnement, bords figés
    nebTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, nebTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, nebTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  function resize() {
    const q = getQuality();
    const cssW = window.innerWidth;
    const cssH = window.innerHeight;
    W = Math.max(2, Math.floor(cssW * q.pixelRatio));
    H = Math.max(2, Math.floor(cssH * q.pixelRatio));
    canvas.width = W;
    canvas.height = H;
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;

    const ns = NEB_SCALE[q.tier] || 0.4;
    FW = Math.max(2, Math.floor(W * ns));
    FH = Math.max(2, Math.floor(H * ns));
    aspect = cssW / cssH;
    frameMs = q.frameMs;
    still = q.still;

    if (gl && !gl.isContextLost()) {
      gl.bindTexture(gl.TEXTURE_2D, nebTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, FW, FH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      nebValid = false;
      draw(lastT);
    }
  }

  function bindQuad(program) {
    gl.useProgram(program.prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }

  function bindTex(unit, tex, loc) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(loc, unit);
  }

  function draw(t) {
    if (!gl || gl.isContextLost()) return;
    lastT = t;

    // Passe 1 : nébuleuse à basse résolution, recalculée à ~30 Hz seulement (elle évolue lentement)
    if (!nebValid || t - lastNebT >= NEB_INTERVAL) {
      lastNebT = t;
      nebValid = true;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.viewport(0, 0, FW, FH);
      bindQuad(neb);
      bindTex(0, noiseTex, neb.loc.uNoise);
      gl.uniform2f(neb.loc.uCenter, (0.64 - 0.5) * aspect, 0);
      gl.uniform2f(neb.loc.uAspect, aspect, 1);
      gl.uniform2f(neb.loc.uMouse, mouse.x, mouse.y);
      gl.uniform1f(neb.loc.uTime, t);
      gl.uniform1f(neb.loc.uRot, t * ROT_SPEED + 0.6);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // Passe 2 : étoiles, bloom, météores, tonemapping, grain (pleine résolution)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    bindQuad(comp);
    bindTex(0, nebTex, comp.loc.uNeb);
    bindTex(1, starTex[0], comp.loc.uStar1);
    bindTex(2, starTex[1], comp.loc.uStar2);
    bindTex(3, starTex[2], comp.loc.uStar3);
    bindTex(4, bloomTex, comp.loc.uBloom);
    gl.uniform2f(comp.loc.uAspect, aspect, 1);
    gl.uniform2f(comp.loc.uMouse, mouse.x, mouse.y);
    gl.uniform1f(comp.loc.uScroll, scroll);
    gl.uniform1f(comp.loc.uTime, t);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function step() {
    mouse.x += (mouseTarget.x - mouse.x) * 0.05;
    mouse.y += (mouseTarget.y - mouse.y) * 0.05;
    scroll += (scrollTarget - scroll) * 0.08;
  }

  function canRun() {
    return !lost && !paused && !hidden && !isSuspended();
  }

  function loop(time) {
    rafId = 0;
    if (!canRun()) return;
    if (time - lastFrame < frameMs) {
      rafId = requestAnimationFrame(loop);
      return;
    }
    lastFrame = time;
    step();
    draw(time / 1000);
    reportFrame(time);
    // Niveau minimal ou mouvement réduit : une image fixe suffit
    if (!still) rafId = requestAnimationFrame(loop);
  }

  function kick() {
    if (!rafId && canRun()) rafId = requestAnimationFrame(loop);
  }

  // Construction des ressources GPU : en cas d'échec, la toile est remplacée et le 2D prend le relais
  try {
    buildGL();
  } catch (err) {
    console.warn('[fond] WebGL indisponible, repli 2D :', err.message);
    canvas.replaceWith(canvas.cloneNode(false));
    return false;
  }

  // Souris (parallaxe) et défilement (profondeur des étoiles)
  window.addEventListener('mousemove', (e) => {
    mouseTarget.x = (e.clientX / window.innerWidth) * 2 - 1;
    mouseTarget.y = 1 - (e.clientY / window.innerHeight) * 2;
  });
  window.addEventListener('scroll', () => {
    scrollTarget = window.scrollY / Math.max(1, window.innerHeight);
  }, { passive: true });

  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resize, 120);
  });

  document.addEventListener('visibilitychange', () => {
    hidden = document.hidden;
    kick();
  });

  // Perte du contexte graphique (pilote redémarré, etc.) : on se met en veille puis on reconstruit
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    lost = true;
    cancelAnimationFrame(rafId);
    rafId = 0;
  });
  canvas.addEventListener('webglcontextrestored', () => {
    try {
      buildGL();
      lost = false;
      resize();
      kick();
    } catch (err) {
      console.warn('[fond] reprise WebGL impossible :', err.message);
    }
  });

  onPerfChange((reason) => {
    if (reason === 'tier') resize();
    kick();
  });

  controller = {
    setPaused(value) {
      paused = value;
      if (!value) kick();
    }
  };

  resize();
  kick();
  return true;
}

/** Met le fond WebGL en pause (secteur ouvert) ou le relance. */
export function setShaderPaused(value) {
  if (controller) controller.setPaused(value);
}
