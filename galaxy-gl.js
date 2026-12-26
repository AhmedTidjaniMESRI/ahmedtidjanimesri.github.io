/**
 * Galaxie en WebGL 2 (version 4) : rendu volumétrique, avec la photo de profil pour cœur.
 *
 * Pour être à la fois réaliste et léger, le travail est séparé en deux :
 *  - le ciel profond est calculé une seule fois, et la galaxie (étoiles, bras, poussière en volume)
 *    est recalculée en continu mais au compte-gouttes : une petite tuile de temps en temps. L'écran
 *    fond l'état précédent dans le suivant, chacun replacé dans le plan du disque : la galaxie
 *    tourne sans à-coups pour presque rien ;
 *  - à chaque image, on ne fait qu'assembler : lentille gravitationnelle, bulbe, étoiles, bloom,
 *    rayons et courbe filmique.
 *
 * La qualité suit perf.js. Si WebGL 2 ou les textures flottantes manquent, ou si quelque chose
 * échoue, galaxy.js reprend la main avec son fond 2D.
 */

import { getQuality, isSuspended, onPerfChange, reportFrame } from './perf.js';
import * as S from './galaxy-shaders.js';

/* --------------------------------------------------------------------------
   Réglages
   -------------------------------------------------------------------------- */
const DEG = Math.PI / 180;
const INCLINATION = 56 * DEG;
const SPIN = 0.009; // rotation de la galaxie (rad/s)
const PERIOD = 32; // secondes entre deux états calculés
const START_PHASE = 0.4;

// px : nombre maximal de pixels calculés ; ratio : pixels par pixel CSS au plus ;
// idle : intervalle (ms) quand rien d'autre que la galaxie ne bouge
const TIERS = {
  high: { px: 3.7e6, ratio: 2, idle: 1000 / 30 - 3, steps: 30, samples: 2, evolve: true, noise: 128, neb: 1, nebSteps: 120, stars: 28000, near: 24, bloom: 6, rays: true },
  medium: { px: 1.45e6, ratio: 2, idle: 1000 / 30 - 3, steps: 26, samples: 2, evolve: true, noise: 128, neb: 0.75, nebSteps: 90, stars: 18000, near: 18, bloom: 5, rays: true },
  low: { px: 0.8e6, ratio: 1.5, idle: 1000 / 24 - 3, steps: 24, samples: 1, evolve: false, noise: 96, neb: 0.8, nebSteps: 64, stars: 6000, near: 12, bloom: 4, rays: false },
  minimal: { px: 2.1e6, ratio: 2, idle: 1000, steps: 30, samples: 2, evolve: false, noise: 128, neb: 1, nebSteps: 110, stars: 24000, near: 18, bloom: 6, rays: true }
};

/* --------------------------------------------------------------------------
   État
   -------------------------------------------------------------------------- */
const root = document.documentElement;
let canvas = null;
let gl = null;
let parallel = null;
let maxPoint = 64;
let P = null; // programmes
let quad = null;
let stars = null;
let cfg = TIERS.high;
let HDR = 0; // format des images intermédiaires
let W = 0;
let H = 0;
let pr = 1;
let view = null; // géométrie de la page

let noise = null;
let deep = null;
let bulge = null;
let nebula = null;
let nebJobs = null; // tuiles de la nébuleuse encore à calculer
let nebLight = 0; // elle apparaît en fondu une fois prête
let galaxies = []; // trois états de la galaxie, utilisés à tour de rôle
let scene = null;
let down = [];
let up = [];
let rays = [];

let state = 'off'; // off → compile → bake → run
let queue = [];
let pending = null; // images en cours de calcul, pas encore affichées
let fences = []; // lots de cuisson en cours sur la carte graphique
let budget = 8;
let beat = 1000; // durée d'une image sur cette machine quand la carte graphique ne fait rien (ms)
let stateA = null; // état affiché
let stateB = null; // état suivant
let work = null; // état en préparation
let spinClock = 0;
let fadeFrom = 0;

let clock = 0;
let introAt = null;
let lastNow = 0;
let lastFrame = 0;
let frameMs = 16;
let still = false;
let rafId = 0;
let paused = false;
let hidden = false;
let lost = false;
let failed = null;
let resizeTimer = 0;
const mouse = { x: 0, y: 0, tx: 0, ty: 0, at: 0 };
const hover = { el: null, x: 0, y: 0, k: 0, on: 0 }; // étoile du menu survolée

/* --------------------------------------------------------------------------
   Outils WebGL
   -------------------------------------------------------------------------- */
function makeProgram(name, vs, fs) {
  const prog = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    gl.attachShader(prog, s);
  }
  gl.linkProgram(prog);
  return { prog, name, at: new Map() };
}

function checkProgram(p) {
  if (gl.getProgramParameter(p.prog, gl.LINK_STATUS)) return;
  const logs = gl.getAttachedShaders(p.prog).map((s) => gl.getShaderInfoLog(s)).filter(Boolean);
  throw new Error(`shader « ${p.name} » : ${logs.join('\n') || gl.getProgramInfoLog(p.prog)}`);
}

let current = null;
function use(p) {
  current = p;
  gl.useProgram(p.prog);
}
function loc(name) {
  if (!current.at.has(name)) current.at.set(name, gl.getUniformLocation(current.prog, name));
  return current.at.get(name);
}
const u1 = (n, x) => gl.uniform1f(loc(n), x);
const u2 = (n, x, y) => gl.uniform2f(loc(n), x, y);
const u3 = (n, x, y, z) => gl.uniform3f(loc(n), x, y, z);
function tex(unit, name, t, target = gl.TEXTURE_2D) {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(target, t);
  gl.uniform1i(loc(name), unit);
}

function makeTarget(w, h, format) {
  w = Math.max(2, Math.round(w));
  h = Math.max(2, Math.round(h));
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('cible de rendu incomplète');
  return { tex: t, fbo, w, h };
}

function free(t) {
  if (!t) return;
  gl.deleteTexture(t.tex);
  gl.deleteFramebuffer(t.fbo);
}

function drawQuad() {
  gl.bindVertexArray(quad);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

function target(t) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.fbo : null);
  gl.viewport(0, 0, t ? t.w : W, t ? t.h : H);
}

/* --------------------------------------------------------------------------
   Géométrie de la page : la photo donne le centre de la galaxie
   -------------------------------------------------------------------------- */
// Mesure les éléments de l'accueil à leur vraie place. La plongée vers un secteur agrandit
// l'accueil, et il l'est encore quand la galaxie reprend au retour : on annule cette échelle.
function heroRuler() {
  const hero = document.getElementById('accueil');
  let [k, fx, fy] = [1, 0, 0];
  if (hero) {
    const css = getComputedStyle(hero);
    const r = hero.getBoundingClientRect();
    const [ox, oy] = css.transformOrigin.split(' ').map(parseFloat);
    k = new DOMMatrixReadOnly(css.transform).a;
    [fx, fy] = [r.left + ox * k, r.top + oy * k]; // le point que l'agrandissement laisse en place
  }
  return (el) => {
    const r = el.getBoundingClientRect();
    return { x: fx + (r.left - fx) / k, y: fy + (r.top - fy) / k, w: r.width / k, h: r.height / k };
  };
}

// Rectangle qui contient toute la galaxie vue en perspective, limité aux abords de l'écran :
// ce qui est juste derrière le bord doit exister, puisque la rotation l'amène à l'image
function galaxyBox(aspect, core, [cp, sp, ci, si], radius) {
  const R = 1.1 * radius;
  let [x0, y0, x1, y1] = [9, 9, -9, -9];
  for (let i = 0; i < 64; i++) {
    const u = R * Math.cos((i / 32) * Math.PI);
    const v = R * Math.sin((i / 32) * Math.PI);
    const k = 2.6 / (2.6 + v * si); // même recul que DIST dans les shaders
    const x = (u * cp - v * sp * ci) * k;
    const y = (u * sp + v * cp * ci) * k;
    [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
  }
  const m = 0.2;
  x0 = Math.max(x0, -core[0] * aspect - m);
  x1 = Math.min(x1, (1 - core[0]) * aspect + m);
  y0 = Math.max(y0, -core[1] - m);
  y1 = Math.min(y1, 1 - core[1] + m);
  return [(x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0];
}

function readView() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const place = heroRuler();
  const card = document.querySelector('.avatar-card');
  const a = card && card.offsetWidth ? place(card) : { x: w * 0.68 - 120, y: h * 0.5 - 120, w: 240, h: 240 };
  // Une nouvelle mise en page fait glisser les étoiles du menu : c'est leur place d'arrivée qui compte
  const menu = document.querySelector('.hero-stars-nav');
  menu?.getAnimations?.({ subtree: true }).forEach((t) => t.transitionProperty && t.finish());
  const nav = [...document.querySelectorAll('.star-nav-node')].slice(0, 4).map((n) => {
    const b = place(n.querySelector('.star-nav-core') || n);
    const m = /#([0-9a-f]{6})/i.exec(getComputedStyle(n).getPropertyValue('--star-color'));
    const v = m ? parseInt(m[1], 16) : 0xffffff;
    const lin = (k) => Math.pow(((v >> k) & 255) / 255, 2.2);
    return { el: n, x: (b.x + b.w / 2) / w, y: 1 - (b.y + b.h / 2) / h, col: [lin(16), lin(8), lin(0)] };
  });
  // Zone du texte (en fractions d'écran), où l'on ne met pas de grosse étoile
  const content = document.querySelector('.hero-content');
  let text = [0.08, 0.14, 0.47, 0.86];
  if (content && content.offsetWidth) {
    const t = place(content);
    text = [t.x / w - 0.03, 1 - (t.y + t.h) / h - 0.04, (t.x + t.w) / w + 0.03, 1 - t.y / h + 0.04];
  }
  const aspect = w / h;
  const orientation = (aspect > 1.1 ? 33 : 56) * DEG;
  const core = [(a.x + a.w / 2) / w, 1 - (a.y + a.h / 2) / h, a.w / 2 / h];
  const tilt = [Math.cos(orientation), Math.sin(orientation), Math.cos(INCLINATION), Math.sin(INCLINATION)];
  const radius = Math.min(0.8, 0.3 + aspect * 0.33);
  return { aspect, core, tilt, radius, nav, text, box: galaxyBox(aspect, core, tilt, radius) };
}

function setView() {
  u1('uAspect', view.aspect);
  u3('uCore', ...view.core);
  gl.uniform4f(loc('uTilt'), ...view.tilt);
  u1('uGR', view.radius);
  gl.uniform4f(loc('uBox'), ...view.box);
}

/* --------------------------------------------------------------------------
   Construction
   -------------------------------------------------------------------------- */
function compileAll() {
  const V = S.VS_FULL;
  P = {
    noise: makeProgram('noise', V, S.NOISE_FS),
    deep: makeProgram('deep', V, S.DEEP_FS),
    galaxy: makeProgram('galaxy', V, S.GALAXY_FS),
    bulge: makeProgram('bulge', V, S.BULGE_FS),
    neb: makeProgram('neb', V, S.NEB_FS.replace(/NEB_M/g, S.NEB_M.toFixed(3))),
    comp: makeProgram('comp', V, S.COMP_FS.replace(/NEB_M/g, S.NEB_M.toFixed(3))),
    star: makeProgram('star', S.STAR_VS.replace(/NEB_M/g, S.NEB_M.toFixed(3)), S.STAR_FS),
    down: makeProgram('down', V, S.DOWN_FS),
    up: makeProgram('up', V, S.UP_FS),
    rays: makeProgram('rays', V, S.RAYS_FS),
    final: makeProgram('final', V, S.FINAL_FS)
  };
}

// Vérifie les programmes dès qu'ils sont prêts. Sans compilation parallèle, la vérification attend
// le pilote : un seul programme par image, pour ne pas figer la page.
function programsReady() {
  const left = Object.values(P).filter((p) => !p.ok);
  for (const p of left) {
    if (parallel && !gl.getProgramParameter(p.prog, parallel.COMPLETION_STATUS_KHR)) return false;
    checkProgram(p);
    p.ok = true;
    if (!parallel) return left.length === 1;
  }
  return true;
}

function buildQuad() {
  quad = gl.createVertexArray();
  gl.bindVertexArray(quad);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
}

// Générateur à graine fixe : la même galaxie à chaque visite
function randomFrom(seed) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

// Étoiles individuelles : d'abord celles du disque, puis les étoiles proches, plus grosses
function buildStars() {
  if (stars) {
    gl.deleteVertexArray(stars.vao);
    gl.deleteBuffer(stars.buf);
  }
  const rnd = randomFrom(20260);
  const gauss = () => rnd() + rnd() + rnd() - 1.5;
  const data = [];
  for (let i = 0; i < cfg.stars; i++) {
    const R = Math.min(1.05, 0.14 - 0.34 * Math.log(1 - rnd() * 0.94));
    const inArm = rnd() < 0.72;
    const a = inArm ? 2.75 * Math.log(R / 0.1) + (rnd() < 0.5 ? 0 : Math.PI) + (gauss() * 0.22) / (0.25 + R) - 0.1 : rnd() * Math.PI * 2;
    const hot = inArm && rnd() < 0.75;
    const mag = Math.pow(rnd(), 14);
    const lum = 0.05 + 0.16 * rnd() + 1.7 * mag;
    const c = hot ? [0.5 + 0.2 * rnd(), 0.72, 1] : [1, 0.74 + 0.16 * rnd(), 0.5 + 0.3 * rnd()];
    data.push(Math.cos(a) * R, Math.sin(a) * R, gauss() * 0.016, 0, ...c, lum, rnd(), mag > 0.12 ? 0.0065 : 0.0040);
  }
  // Étoiles proches, à l'écart du texte et de la photo
  const [tx0, ty0, tx1, ty1] = view.text;
  const spots = [];
  for (let k = 0; spots.length < cfg.near && k < 900; k++) {
    const x = rnd();
    const y = rnd();
    const dx = (x - view.core[0]) * view.aspect;
    const dy = y - view.core[1];
    if (Math.hypot(dx, dy) < view.core[2] * 1.7) continue;
    if (x > tx0 && x < tx1 && y > ty0 && y < ty1) continue;
    if (spots.some((p) => Math.hypot((p[0] - x) * view.aspect, p[1] - y) < 0.13)) continue;
    if (view.nav.some((n) => Math.hypot((n.x - x) * view.aspect, n.y - y) < 0.12)) continue;
    spots.push([x, y]);
  }
  const tints = [[0.62, 0.78, 1], [1, 0.93, 0.86], [1, 0.76, 0.52], [0.78, 0.88, 1], [1, 0.62, 0.42]];
  spots.forEach(([x, y], i) => {
    const big = i < 3 ? 1 : i < 9 ? 0.55 : 0.28;
    data.push(x, y, 0.4 + big, 1, ...tints[i % tints.length], big * 2.4, rnd(), 0.030 + 0.115 * big);
  });
  const buf = gl.createBuffer();
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
  [[0, 4, 0], [1, 4, 16], [2, 2, 32]].forEach(([i, n, at]) => {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, n, gl.FLOAT, false, 40, at);
  });
  gl.bindVertexArray(null);
  stars = { vao, buf, n: data.length / 10 };
}

function buildScreenTargets() {
  [scene, ...down, ...up, ...rays].forEach(free);
  scene = makeTarget(W, H, HDR);
  down = [];
  up = [];
  for (let i = 1; i <= cfg.bloom; i++) down.push(makeTarget(W / 2 ** i, H / 2 ** i, HDR));
  for (let i = 0; i < cfg.bloom - 1; i++) up.push(makeTarget(down[i].w, down[i].h, HDR));
  rays = [0, 1].map(() => makeTarget(cfg.rays ? W / 4 : 2, cfg.rays ? H / 4 : 2, HDR));
}

/* --------------------------------------------------------------------------
   Cuissons : une file de petites tâches, dosée pour laisser la page fluide
   -------------------------------------------------------------------------- */
function tiles(t, tw, th, cost, draw) {
  const jobs = [];
  for (let y = 0; y < t.h; y += th) {
    for (let x = 0; x < t.w; x += tw) {
      jobs.push({
        cost,
        run() {
          target(t);
          gl.enable(gl.SCISSOR_TEST);
          gl.scissor(x, y, tw, th);
          draw();
          gl.disable(gl.SCISSOR_TEST);
        }
      });
    }
  }
  return jobs;
}

function noiseJobs(n) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_3D, t);
  gl.texStorage3D(gl.TEXTURE_3D, 6, gl.RGBA8, n, n, n);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R].forEach((w) => gl.texParameteri(gl.TEXTURE_3D, w, gl.REPEAT));
  const fbo = gl.createFramebuffer();
  noise = { tex: t, n, ready: false };
  return Array.from({ length: n }, (_, z) => ({
    cost: 0.4,
    run() {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, t, 0, z);
      gl.viewport(0, 0, n, n);
      use(P.noise);
      u1('uZ', (z + 0.5) / n);
      drawQuad();
      if (z < n - 1) return;
      gl.deleteFramebuffer(fbo);
      gl.bindTexture(gl.TEXTURE_3D, t);
      gl.generateMipmap(gl.TEXTURE_3D);
      noise.ready = true;
    }
  }));
}

function deepJobs(t) {
  return tiles(t, 480, 270, 1, () => {
    use(P.deep);
    setView();
    tex(0, 'uNoise', noise.tex, gl.TEXTURE_3D);
    u2('uRes', t.w, t.h);
    u1('uPR', pr);
    drawQuad();
  });
}

function drawBulge(t) {
  target(t);
  use(P.bulge);
  setView();
  drawQuad();
}

// Position d'une étoile du menu dans le repère de la scène
const navAt = (n) => [(n.x - view.core[0]) * view.aspect, n.y - view.core[1]];

// Le gaz s'illumine autour de l'étoile survolée ou sélectionnée
function placeHover() {
  const n = view && view.nav.find((v) => v.el === hover.el);
  if (n) [hover.x, hover.y] = navAt(n);
}

function nebulaJobs(t) {
  return tiles(t, 112, 64, 2, () => {
    use(P.neb);
    setView();
    tex(0, 'uNoise', noise.tex, gl.TEXTURE_3D);
    gl.uniform1i(loc('uSteps'), cfg.nebSteps);
    for (let i = 0; i < 4; i++) {
      const n = view.nav[i];
      u3(`uNav[${i}]`, ...(n ? navAt(n) : [9, 9]), n ? 1 : 0);
      u3(`uNavCol[${i}]`, ...(n ? n.col : [0, 0, 0]));
    }
    drawQuad();
  });
}

function galaxyJobs(t, phase, samples) {
  return tiles(t, 72, 64, 1.4, () => {
    use(P.galaxy);
    setView();
    tex(0, 'uNoise', noise.tex, gl.TEXTURE_3D);
    u2('uRes', t.w, t.h);
    u1('uPhase', phase);
    gl.uniform1i(loc('uSteps'), cfg.steps);
    gl.uniform1i(loc('uSamples'), samples);
    drawQuad();
  });
}

const galaxyTarget = () => makeTarget(view.box[2] * H, view.box[3] * H, gl.RGBA16F);
const phaseAt = (t) => START_PHASE + SPIN * t;

// Tout ce qui dépend de la taille de l'écran. Les anciennes images restent affichées pendant ce temps.
function queueBakes() {
  queue = [];
  work = null;
  if (pending) Object.values(pending).forEach(free); // calcul interrompu par un autre redimensionnement
  const F = gl.RGBA16F;
  const next = {
    deep: makeTarget(W, H, F),
    bulge: makeTarget(W / 4, H / 4, F),
    nebula: makeTarget(W * cfg.neb, H * cfg.neb, F),
    galaxy: galaxyTarget()
  };
  pending = next;
  // Animée, la scène s'affiche dès que possible : premier état allégé, nébuleuse calculée ensuite
  const later = nebulaJobs(next.nebula);
  const quick = cfg.evolve && !still;
  if (!noise || !noise.ready || noise.n !== cfg.noise) {
    if (noise) gl.deleteTexture(noise.tex);
    queue.push(...noiseJobs(cfg.noise));
  }
  const t0 = clock;
  queue.push({ cost: 1, run: () => drawBulge(next.bulge) });
  queue.push(...deepJobs(next.deep), ...galaxyJobs(next.galaxy, phaseAt(t0), quick ? 1 : cfg.samples));
  if (!quick) queue.push(...later);
  queue.push({
    cost: 0,
    run() {
      if (!looksValid(next.galaxy)) throw new Error('image vide');
      pending = null;
      [deep, bulge, nebula, ...galaxies].forEach(free);
      ({ deep, bulge, nebula } = next);
      nebJobs = quick ? later : null;
      nebLight = quick ? 0 : 1;
      galaxies = [next.galaxy];
      if (quick) galaxies.push(galaxyTarget(), galaxyTarget());
      spinClock = t0;
      stateA = { t: galaxies[0], at: t0 };
      stateB = null;
    }
  });
}

// Contrôle : une galaxie entièrement noire trahit un pilote défaillant, mieux vaut alors le fond 2D
function looksValid(t) {
  const px = new Float32Array(4 * 16);
  gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
  gl.readPixels(Math.floor((0.5 - view.box[0] / view.box[2]) * t.w), Math.floor((0.5 - view.box[1] / view.box[3]) * t.h), 4, 4, gl.RGBA, gl.FLOAT, px);
  return px.some((v, i) => i % 4 < 3 && v > 0);
}

// Exécute quelques tâches de cuisson. Renvoie true quand tout est terminé.
function runQueue(now) {
  while (fences.length && gl.getSyncParameter(fences[0].sync, gl.SYNC_STATUS) === gl.SIGNALED) {
    const { sync, at } = fences.shift();
    gl.deleteSync(sync);
    // Lot fini dès l'image suivante : on en donne plus. S'il a fallu attendre, on en donne moins.
    const wait = (now - at) / Math.max(16.7, beat);
    budget = Math.min(60, Math.max(1, budget * (wait < 1.6 ? 1.5 : wait > 3.3 ? 0.6 : 1)));
  }
  if (!queue.length) return !fences.length;
  // Jamais plus de deux lots d'avance ; la dernière tâche relit des pixels, elle attend tous les autres
  if (fences.length > (queue.length > 1 ? 1 : 0)) return false;
  let left = budget;
  do {
    const job = queue.shift();
    job.run();
    left -= job.cost;
  } while (queue.length > 1 && left > 0);
  fences.push({ sync: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), at: now });
  gl.flush();
  return false;
}

// La nébuleuse se calcule derrière la scène déjà affichée, puis s'allume
function stepNebula(dt) {
  if (nebJobs) {
    // Le débit dépend de la puissance mesurée pendant la première cuisson
    const n = Math.min(5, Math.max(1, Math.round(budget / 12)));
    nebJobs.splice(0, n).forEach((job) => job.run());
    if (!nebJobs.length) nebJobs = null;
  } else nebLight = Math.min(1, nebLight + dt / 1.8);
}

/* Rotation : A (affiché) → B (prochain), pendant qu'un troisième état se prépare */
function stepSpin(dt) {
  if (!cfg.evolve || galaxies.length < 3) return;
  spinClock = Math.min(spinClock + dt, stateB ? stateB.at : stateA.at + PERIOD);
  if (nebJobs) return; // une chose à la fois
  if (!work) {
    const busy = [stateA.t, stateB && stateB.t];
    const at = (stateB || stateA).at + PERIOD;
    const t = galaxies.find((g) => !busy.includes(g));
    const jobs = galaxyJobs(t, phaseAt(at), cfg.samples);
    work = { t, at, jobs, total: jobs.length, from: spinClock };
  }
  if (work.jobs.length) {
    // Le premier état se prépare vite, les suivants sont étalés jusqu'au moment où on en a besoin
    const end = stateB ? stateB.at : work.from + PERIOD * 0.3;
    const span = Math.max(0.5, (end - work.from) * 0.9);
    const want = Math.ceil(Math.min(1, (spinClock - work.from + dt) / span) * work.total);
    let n = Math.min(3, want - (work.total - work.jobs.length));
    while (n-- > 0 && work.jobs.length) work.jobs.shift().run();
  } else if (!stateB) {
    stateB = { t: work.t, at: work.at };
    fadeFrom = spinClock;
    work = null;
  } else if (spinClock >= stateB.at) {
    stateA = stateB;
    stateB = { t: work.t, at: work.at };
    fadeFrom = stateA.at;
    work = null;
  }
}

/* --------------------------------------------------------------------------
   Une image
   -------------------------------------------------------------------------- */
const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function draw() {
  const t = clock;
  const I = still ? 99 : t - introAt;
  const light = smooth(0.1, 2.6, I);
  const starsK = smooth(0, 1.2, I);
  const ring = smooth(0.2, 0.9, I) * (1 + 1.8 * Math.exp(-(((I - 1.2) / 0.45) ** 2)));
  const b = stateB || stateA;
  const fade = stateB ? Math.min(1, Math.max(0, (spinClock - fadeFrom) / Math.max(0.01, stateB.at - fadeFrom))) : 0;

  gl.disable(gl.BLEND);
  target(scene);
  use(P.comp);
  setView();
  tex(0, 'uDeep', deep.tex);
  tex(1, 'uGalA', stateA.t.tex);
  tex(2, 'uGalB', b.t.tex);
  tex(3, 'uBulge', bulge.tex);
  tex(4, 'uNeb', nebula.tex);
  u2('uCam', mouse.x * 0.012, mouse.y * 0.012);
  gl.uniform4f(loc('uHover'), hover.x, hover.y, hover.k, smooth(0, 1, nebLight));
  u3('uFade', fade, SPIN * (spinClock - stateA.at), SPIN * (spinClock - b.at));
  u1('uTime', t);
  u2('uRes', W, H);
  u3('uLight', light, starsK, ring);
  drawQuad();

  // Étoiles individuelles
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);
  use(P.star);
  setView();
  tex(0, 'uGalA', stateA.t.tex);
  tex(1, 'uNeb', nebula.tex);
  u1('uNebK', smooth(0, 1, nebLight));
  u1('uRotNow', phaseAt(spinClock));
  u1('uRotA', phaseAt(stateA.at));
  u1('uTime', t);
  u2('uRes', W, H);
  u2('uCam', mouse.x * 0.012, mouse.y * 0.012);
  u3('uLight', light, starsK, ring);
  u1('uMaxPt', maxPoint);
  gl.bindVertexArray(stars.vao);
  gl.drawArrays(gl.POINTS, 0, stars.n);
  gl.disable(gl.BLEND);

  // Lumière qui déborde
  use(P.down);
  down.forEach((d, i) => {
    const src = i ? down[i - 1] : scene;
    target(d);
    tex(0, 'uSrc', src.tex);
    u2('uHalf', 1 / src.w, 1 / src.h);
    u1('uKaris', i ? 0 : 1);
    drawQuad();
  });
  use(P.up);
  for (let i = up.length - 1; i >= 0; i--) {
    const src = i === up.length - 1 ? down[i + 1] : up[i + 1];
    target(up[i]);
    tex(0, 'uSrc', src.tex);
    tex(1, 'uAdd', down[i].tex);
    u2('uTexel', 1 / src.w, 1 / src.h);
    u1('uSpread', 0.62);
    drawQuad();
  }
  if (cfg.rays) {
    use(P.rays);
    setView();
    [[down[1], 0.08, 1], [rays[0], 0.7, 0]].forEach(([src, len, first], i) => {
      target(rays[i]);
      tex(0, 'uSrc', src.tex);
      u1('uLen', len);
      u1('uFirst', first);
      drawQuad();
    });
  }

  target(null);
  use(P.final);
  setView();
  tex(0, 'uScene', scene.tex);
  tex(1, 'uBloom', up[0].tex);
  tex(2, 'uRays', rays[1].tex);
  u3('uMix', 1.25, 0.16, cfg.rays ? 0.12 : 0);
  u1('uShade', view.aspect > 1.1 ? 0 : 0.68);
  u1('uTime', t);
  drawQuad();
}

/* --------------------------------------------------------------------------
   Taille, boucle, cycle de vie
   -------------------------------------------------------------------------- */
// Taille de rendu : la netteté de l'écran, dans la limite d'un nombre de pixels par niveau.
// Un écran 4K ne coûte donc pas quatre fois plus cher, et un téléphone reste net.
function renderSize(tier) {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const ratio = Math.min(window.devicePixelRatio || 1, tier.ratio, Math.sqrt(tier.px / (w * h)));
  return { ratio, w: Math.max(2, Math.floor(w * ratio)), h: Math.max(2, Math.floor(h * ratio)) };
}

function resize() {
  const q = getQuality();
  cfg = TIERS[q.tier] || TIERS.medium;
  still = q.still;
  frameMs = q.frameMs;
  ({ ratio: pr, w: W, h: H } = renderSize(cfg));
  view = readView();
  placeHover();
  buildScreenTargets();
  buildStars();
  queueBakes();
}

const canRun = () => state !== 'off' && !lost && !paused && !hidden && !isSuspended();

function kick() {
  if (!rafId && canRun()) rafId = requestAnimationFrame(loop);
}

function loop(now) {
  rafId = 0;
  if (!canRun()) return;
  try {
    tick(now);
  } catch (err) {
    fail(err);
  }
}

function tick(now) {
  if (state === 'compile') {
    if (lastNow) beat = Math.min(beat, now - lastNow);
    lastNow = now;
    if (programsReady()) {
      resize();
      state = 'bake';
    }
    kick();
    return;
  }
  if (state === 'bake') {
    if (now > lastNow) beat = Math.min(beat, now - lastNow);
    lastNow = now;
    if (runQueue(now)) {
      state = 'run';
      canvas.width = W;
      canvas.height = H;
      if (introAt === null) introAt = clock;
      root.dataset.lit = ''; // la photo et le titre s'éclairent en même temps (style.css)
      draw();
      if (still) return;
    }
    kick();
    return;
  }
  // La galaxie tourne très lentement : 30 images par seconde suffisent quand rien d'autre ne bouge
  const lively = cfg.evolve && (nebJobs || clock - introAt < 3.5 || now - mouse.at < 1200);
  const aim = lively ? frameMs : cfg.idle;
  if (now - lastFrame < aim) {
    kick();
    return;
  }
  lastFrame = now;
  reportFrame(now, aim, Boolean(nebJobs) || (galaxies.length > 1 && !stateB));
  const dt = Math.min(0.1, Math.max(0, (now - lastNow) / 1000));
  lastNow = now;
  clock += dt;
  const ease = 1 - Math.exp(-dt * 3.2);
  mouse.x += (mouse.tx - mouse.x) * ease;
  mouse.y += (mouse.ty - mouse.y) * ease;
  hover.k += (hover.on - hover.k) * (1 - Math.exp(-dt * 6));
  stepNebula(dt);
  stepSpin(dt);
  draw();
  if (!still) kick();
}

function fail(err) {
  console.warn('[fond] rendu WebGL impossible, repli 2D :', err.message);
  state = 'off';
  cancelAnimationFrame(rafId);
  rafId = 0;
  delete root.dataset.scene;
  delete root.dataset.lit;
  // Cette toile a reçu un contexte WebGL : on la remplace pour que le 2D puisse la prendre
  canvas.replaceWith(canvas.cloneNode(false));
  gl = null;
  if (failed) failed();
}

function start() {
  noise = deep = bulge = nebula = nebJobs = pending = scene = stars = stateA = stateB = work = null;
  galaxies = [];
  fences = [];
  down = [];
  up = [];
  rays = [];
  parallel = gl.getExtension('KHR_parallel_shader_compile');
  if (gl.getExtension('EXT_color_buffer_float')) HDR = gl.R11F_G11F_B10F;
  else if (gl.getExtension('EXT_color_buffer_half_float')) HDR = gl.RGBA16F;
  else throw new Error('textures flottantes indisponibles');
  maxPoint = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1];
  buildQuad();
  compileAll();
  state = 'compile';
  root.dataset.scene = 'galaxy';
}

/**
 * Lance la galaxie sur #galaxy-canvas. Renvoie false si la machine ne peut pas l'afficher ;
 * si l'échec survient plus tard (compilation, mémoire), onFail est appelé.
 */
export function startShaderGalaxy(onFail) {
  canvas = document.getElementById('galaxy-canvas');
  if (!canvas) return false;
  failed = onFail;

  // Sonde sur une toile séparée : WebGL 2, textures flottantes, et pas de rendu logiciel
  const probe = document.createElement('canvas').getContext('webgl2');
  if (!probe) return false;
  try {
    const info = probe.getExtension('WEBGL_debug_renderer_info');
    const name = info ? String(probe.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
    if (/swiftshader|llvmpipe|softpipe|basic render|software/i.test(name)) return false;
    if (!probe.getExtension('EXT_color_buffer_float') && !probe.getExtension('EXT_color_buffer_half_float')) return false;
  } finally {
    probe.getExtension('WEBGL_lose_context')?.loseContext();
  }

  gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false });
  if (!gl) return false;
  start();

  hidden = document.hidden;
  window.addEventListener('mousemove', (e) => {
    mouse.tx = 1 - (e.clientX / window.innerWidth) * 2;
    mouse.ty = (e.clientY / window.innerHeight) * 2 - 1;
    mouse.at = performance.now();
  }, { passive: true });
  document.querySelectorAll('.star-nav-node').forEach((el) => {
    const light = (on) => () => {
      if (on) hover.el = el;
      placeHover();
      hover.on = on;
      mouse.at = performance.now();
    };
    el.addEventListener('pointerenter', light(1));
    el.addEventListener('pointerleave', light(0));
    el.addEventListener('focus', light(1));
    el.addEventListener('blur', light(0));
  });
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(relayout, 160);
  });
  document.fonts?.ready.then(relayout); // les polices arrivées, la photo a pu bouger
  document.addEventListener('visibilitychange', () => {
    hidden = document.hidden;
    lastNow = performance.now();
    kick();
  });
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    lost = true;
    cancelAnimationFrame(rafId);
    rafId = 0;
  });
  canvas.addEventListener('webglcontextrestored', () => {
    if (!gl) return; // le fond 2D a déjà pris la main
    lost = false;
    try {
      start();
      kick();
    } catch (err) {
      fail(err);
    }
  });
  onPerfChange((reason) => {
    if (state === 'off') return;
    if (reason === 'tier') relayout();
    lastNow = performance.now();
    kick();
  });
  kick();
  return true;
}

// Recalcule la scène, mais seulement si la taille, le niveau de qualité ou la photo ont changé.
// En pause (secteur ouvert), rien ne presse : setShaderPaused s'en charge au retour.
function relayout() {
  if (!gl || lost || paused || state === 'off' || state === 'compile') return;
  const q = getQuality();
  const next = TIERS[q.tier] || TIERS.medium;
  const size = renderSize(next);
  const core = readView().core;
  const moved = core.some((v, i) => Math.abs(v - view.core[i]) * window.innerHeight > 1.5);
  if (next === cfg && q.still === still && size.w === W && size.h === H && !moved) return;
  try {
    resize();
    state = 'bake';
    kick();
  } catch (err) {
    fail(err);
  }
}

/** Met la galaxie en pause (secteur ouvert) ou la relance. */
export function setShaderPaused(value) {
  paused = value;
  lastNow = performance.now();
  if (value) return;
  relayout(); // la fenêtre a pu changer de taille pendant la pause
  kick();
}
