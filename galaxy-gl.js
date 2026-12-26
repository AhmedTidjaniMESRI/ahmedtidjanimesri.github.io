/**
 * La galaxie de l'accueil : rendu volumétrique, avec la photo de profil pour cœur.
 *
 * Pour être à la fois réaliste et léger, le travail est séparé en deux :
 *  - le ciel profond est calculé une seule fois, et la galaxie (étoiles, bras, poussière en volume)
 *    est recalculée en continu mais au compte-gouttes : une petite tuile de temps en temps. L'écran
 *    fond l'état précédent dans le suivant, chacun replacé dans le plan du disque : la galaxie
 *    tourne sans à-coups pour presque rien ;
 *  - à chaque image, on ne fait qu'assembler : lentille gravitationnelle, bulbe, étoiles.
 *
 * Le moteur (gl-engine.js) s'occupe du reste : files de calcul, finition, voyage, cadence.
 */

import {
  gl, VS_FULL, maxPoint, makeProgram, roughly, makeTarget, free, target, tiles, use, tex, drawQuad, makeVertices, freeVertices,
  randomFrom, smooth, ui, u1, u2, u3, u4
} from './gl-core.js';
import { GRADE } from './gl-post.js';
import * as S from './galaxy-shaders.js?v=2';

const DEG = Math.PI / 180;
const INCLINATION = 56 * DEG;
const DISC_INCLINATION = 73 * DEG; // le disque de plasma est vu presque par la tranche
const SPIN = 0.009; // rotation de la galaxie (rad/s)
const PERIOD = 32; // secondes entre deux états calculés
const START_PHASE = 0.4;
const phaseAt = (t) => START_PHASE + SPIN * t;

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
    const label = place(n.querySelector('.star-nav-title') || n);
    const all = place(n);
    const m = /#([0-9a-f]{6})/i.exec(getComputedStyle(n).getPropertyValue('--star-color'));
    const v = m ? parseInt(m[1], 16) : 0xffffff;
    const lin = (k) => Math.pow(((v >> k) & 255) / 255, 2.2);
    return { el: n, label, x: (b.x + b.w / 2) / w, y: 1 - (b.y + b.h / 2) / h, under: 1 - (all.y + all.h) / h, col: [lin(16), lin(8), lin(0)] };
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
  const tilt = axes(orientation, INCLINATION);
  const discTurn = (aspect > 1.1 ? 33 : 20) * DEG; // sur téléphone, il reste au-dessus du titre
  const radius = Math.min(0.8, 0.3 + aspect * 0.33);
  // Le disque de plasma s'éteint avant les étoiles du menu et leurs légendes
  const plane = axes(discTurn, DISC_INCLINATION);
  const seenAt = (x, y) => discAt((x - (a.x + a.w / 2)) / (a.w / 2), (a.y + a.h / 2 - y) / (a.w / 2), plane);
  const reach = nav.flatMap(({ x, y, label: l }) => [
    1.2 * seenAt(x * w, (1 - y) * h),
    ...[0, 0.25, 0.5, 0.75, 1].flatMap((k) => [1.1 * seenAt(l.x + l.w * k, l.y), 1.1 * seenAt(l.x + l.w * k, l.y + l.h)])
  ]);
  const disc = Math.min(7.8, Math.max(5.6, Math.min(...reach, 9)));
  return { aspect, core, orientation, discTurn, disc, tilt, radius, nav, text, box: galaxyBox(aspect, core, tilt, radius) };
}

const axes = (turn, lean) => [Math.cos(turn), Math.sin(turn), Math.cos(lean), Math.sin(lean)];

/**
 * Rayon du disque de plasma vu en un point (x, y en rayons de la photo, depuis son centre).
 * Comme dans BEND_FS, on suit la lumière, courbée par la masse, jusqu'au plan du disque.
 */
function discAt(x, y, [cp, sp, ci, si]) {
  const d = Math.max(Math.hypot(x, y), 1e-3);
  const n = (sp * si * x - cp * si * y) / d;
  const h = Math.acos(n / Math.hypot(n, ci)) / 32;
  let u = 0;
  let v = 1 / Math.max(d * 2.598, 0.05);
  for (let i = 0; i < 32 && u < 1; i++) {
    v += h * 0.5 * (1.5 * u * u - u);
    u += h * v;
    v += h * 0.5 * (1.5 * u * u - u);
  }
  return 1 / Math.max(u, 1e-3);
}

/** Le disque passe devant le buste : la photo y devient transparente et laisse voir la scène */
function frontMask({ discTurn, disc }) {
  const n = 128;
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const ink = c.getContext('2d');
  const img = ink.createImageData(n, n);
  const plane = axes(discTurn, DISC_INCLINATION);
  const rin = +S.DISC_IN;
  for (let i = 0; i < n * n; i++) {
    const x = (((i % n) + 0.5) / n) * 2 - 1;
    const y = 1 - ((Math.floor(i / n) + 0.5) / n) * 2;
    const r = discAt(x, y, plane);
    const front = smooth(rin * 0.985, rin * 1.13, r) * smooth(disc, disc * 0.62, r);
    img.data[i * 4 + 3] = 255 * (1 - 0.86 * front);
  }
  ink.putImageData(img, 0, 0);
  return `url(${c.toDataURL()})`;
}

/** La photo a-t-elle bougé depuis que cette vue a été mesurée ? */
export function viewMoved(view) {
  return readView().core.some((v, i) => Math.abs(v - view.core[i]) * window.innerHeight > 1.5);
}

/* --------------------------------------------------------------------------
   Construction
   -------------------------------------------------------------------------- */
export function galaxyPrograms() {
  const V = VS_FULL;
  const margin = (code) => code.replace(/NEB_M/g, S.NEB_M.toFixed(3));
  return {
    deep: makeProgram('deep', V, S.DEEP_FS),
    galaxy: makeProgram('galaxy', V, S.GALAXY_FS),
    bulge: makeProgram('bulge', V, S.BULGE_FS),
    neb: makeProgram('neb', V, margin(S.NEB_FS), true),
    draft: makeProgram('ébauche', V, roughly(margin(S.NEB_FS))),
    bend: makeProgram('bend', V, S.BEND_FS),
    plasma: makeProgram('plasma', V, S.PLASMA_FS),
    comp: makeProgram('comp', V, margin(S.COMP_FS)),
    star: makeProgram('star', margin(S.STAR_VS), S.STAR_FS)
  };
}

/**
 * Étoiles individuelles : d'abord celles du disque, puis les étoiles proches, plus grosses.
 * Elles sont placées par petits lots, pour ne jamais retenir la page ; ready(étoiles) à la fin.
 */
function starJobs(view, cfg, ready) {
  const rnd = randomFrom(20260);
  const gauss = () => rnd() + rnd() + rnd() - 1.5;
  const data = new Float32Array((cfg.stars + cfg.near) * 10);
  let n = 0;
  const put = (star) => { for (const v of star) data[n++] = v; };
  const discStar = () => {
    const R = Math.min(1.12, 0.14 - 0.42 * Math.log(1 - rnd() * 0.94));
    const inArm = rnd() < 0.72;
    const a = inArm ? 2.75 * Math.log(R / 0.1) + (rnd() < 0.5 ? 0 : Math.PI) + (gauss() * 0.22) / (0.25 + R) - 0.1 : rnd() * Math.PI * 2;
    const hot = inArm && rnd() < 0.75;
    const mag = Math.pow(rnd(), 14);
    const lum = 0.07 + 0.20 * rnd() + 2.1 * mag;
    const c = hot ? [0.5 + 0.2 * rnd(), 0.72, 1] : [1, 0.74 + 0.16 * rnd(), 0.5 + 0.3 * rnd()];
    put([Math.cos(a) * R, Math.sin(a) * R, gauss() * 0.008, 0, c[0], c[1], c[2], lum, rnd(), mag > 0.12 ? 0.0065 : 0.0040]);
  };
  const jobs = [];
  for (let left = cfg.stars; left > 0; left -= 3000) {
    jobs.push({ cost: 2, run() { for (let i = Math.min(3000, left); i > 0; i--) discStar(); } });
  }
  jobs.push({ cost: 2, run() {
    nearStars(view, cfg, rnd, put);
    ready(makeVertices(data.subarray(0, n), [4, 4, 2]));
  } });
  return jobs;
}

/** Étoiles proches, à l'écart du texte et de la photo */
function nearStars(view, cfg, rnd, put) {
  const [tx0, ty0, tx1, ty1] = view.text;
  const spots = [];
  for (let k = 0; spots.length < cfg.near && k < 900; k++) {
    const x = rnd();
    const y = rnd();
    const dx = (x - view.core[0]) * view.aspect;
    const dy = y - view.core[1];
    if (Math.hypot(dx, dy) < view.core[2] * 1.7) continue;
    // ni devant le disque de plasma
    const [cp, sp] = axes(view.discTurn, 0);
    if (Math.hypot((dx * cp + dy * sp) / 3.7, (dy * cp - dx * sp) / 2.4) < view.core[2]) continue;
    if (x > tx0 && x < tx1 && y > ty0 && y < ty1) continue;
    if (spots.some((p) => Math.hypot((p[0] - x) * view.aspect, p[1] - y) < 0.13)) continue;
    if (view.nav.some((n) => Math.hypot((n.x - x) * view.aspect, n.y - y) < 0.12)) continue;
    spots.push([x, y]);
  }
  const tints = [[0.62, 0.78, 1], [1, 0.93, 0.86], [1, 0.76, 0.52], [0.78, 0.88, 1], [1, 0.62, 0.42]];
  spots.forEach(([x, y], i) => {
    const big = i < 3 ? 1 : i < 9 ? 0.55 : 0.28;
    put([x, y, 0.4 + big, 1, ...tints[i % tints.length], big * 2.4, rnd(), 0.030 + 0.115 * big]);
  });
}

/**
 * Prépare la galaxie pour une taille d'écran. env : { w, h, pr, noise, cfg, still }
 */
export function makeGalaxy(P, env) {
  const { w, h, pr, cfg, still } = env;
  const view = readView();
  const F = gl.RGBA16F;
  const deep = makeTarget(w, h, F);
  const bulge = makeTarget(w / 4, h / 4, F);
  const nebula = makeTarget(w * cfg.neb, h * cfg.neb, F);
  const rough = makeTarget(w / 4, h / 4, F); // son ébauche, pour montrer la scène sans attendre
  const bend = makeTarget(512, 192, F);
  const galaxyTarget = () => makeTarget(view.box[2] * h, view.box[3] * h, F);
  const live = cfg.evolve && !still;
  // Trois états de la galaxie, utilisés à tour de rôle : affiché, suivant, en préparation
  const galaxies = live ? [galaxyTarget(), galaxyTarget(), galaxyTarget()] : [galaxyTarget()];
  let stars = null;
  let front = '';
  let stateA = { t: galaxies[0], at: 0 };
  let stateB = null;
  let work = null;
  let spinClock = 0;
  let fadeFrom = 0;
  let introAt = null;
  const hover = { el: null, x: 0, y: 0, k: 0, on: 0 }; // étoile du menu survolée

  const setView = () => {
    u1('uAspect', view.aspect);
    u3('uCore', ...view.core);
    u4('uTilt', ...view.tilt);
    u1('uGR', view.radius);
    u4('uBox', ...view.box);
  };
  // Position d'une étoile du menu dans le repère de la scène
  const navAt = (n) => [(n.x - view.core[0]) * view.aspect, n.y - view.core[1]];
  const noise = () => tex(0, 'uNoise', env.noise.tex, gl.TEXTURE_3D);

  const deepJobs = tiles(deep, 480, 270, 0.4, () => {
    use(P.deep);
    setView();
    noise();
    u2('uRes', w, h);
    u1('uPR', pr);
    drawQuad();
  });
  const drawBulge = () => {
    target(bulge);
    use(P.bulge);
    setView();
    drawQuad();
    target(bend);
    use(P.bend);
    drawQuad();
  };
  const nebulaTiles = (program, t, tw, th, cost, steps, shade) => tiles(t, tw, th, cost, () => {
    use(program);
    setView();
    noise();
    ui('uSteps', steps);
    ui('uShade', shade);
    // Grand écran : la muraille passe sous la légende de l'étoile la plus basse
    const last = view.aspect > 1.1 && view.nav.length ? view.nav.reduce((a, b) => (b.y < a.y ? b : a)) : null;
    if (last) u2('uLow', navAt(last)[0] * 2, (last.under - view.core[1] - 0.095) * 2);
    else u2('uLow', 99, 0);
    for (let i = 0; i < 4; i++) {
      const n = view.nav[i];
      // Sur téléphone, les étoiles se suivent en rangée : moins de gaz autour d'elles, la roche reste nette
      u3(`uNav[${i}]`, ...(n ? navAt(n) : [9, 9]), !n ? 0 : portrait ? 0.55 : 1);
      u3(`uNavCol[${i}]`, ...(n ? n.col : [0, 0, 0]));
    }
    drawQuad();
  });
  const galaxyJobs = (t, phase, samples) => tiles(t, 72, 64, 0.6 * samples, () => {
    use(P.galaxy);
    setView();
    noise();
    u2('uRes', t.w, t.h);
    u1('uPhase', phase);
    ui('uSteps', cfg.steps);
    ui('uSamples', samples);
    drawQuad();
  });

  /* Rotation : A (affiché) → B (prochain), pendant qu'un troisième état se prépare */
  function stepSpin(dt) {
    spinClock = Math.min(spinClock + dt, stateB ? stateB.at : stateA.at + PERIOD);
    if (!world.done) return; // une chose à la fois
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

  const portrait = view.aspect <= 1.1;
  // Téléphone couché : le menu forme une rangée en bas de l'écran, sur la crête de la muraille
  const heights = view.nav.map((n) => n.y);
  const row = !portrait && heights.length > 1 && Math.max(...heights) - Math.min(...heights) < 0.03;
  const grade = {
    ...GRADE,
    bloom: 0.13,
    rays: cfg.rays ? 0.14 : 0,
    from: [view.core[0], view.core[1], 0.09, 0.08],
    vignette: [0.58, 0.5, 0.6],
    // Derrière le texte, le décor s'assombrit en douceur : à gauche, sous la photo ou derrière la rangée du menu
    veil: portrait ? [-1, Math.max(0.12, view.text[1] - 0.01), 2, view.core[1] - 0.135]
      : row ? [-1, -1, 2, heights[0] + 0.02]
      : [view.text[0], view.text[1] - 0.02, view.text[2] + 0.02, view.text[3]],
    veilK: portrait ? [0.1, 0.05, 12] : row ? [0.1, 0.075, 12] : [0.10, 0.13, 12]
  };

  const world = {
    view,
    grade,
    // La scène s'affiche dès que possible : premier état allégé, nébuleuse ébauchée puis détaillée
    quick: [
      { cost: 1, run: drawBulge },
      { cost: 4, run() { front = frontMask(view); } },
      ...starJobs(view, cfg, (v) => { stars = v; }),
      ...deepJobs,
      ...galaxyJobs(galaxies[0], phaseAt(0), live ? 1 : cfg.samples),
      ...nebulaTiles(P.draft, rough, 100, 90, 4, 110, 9)
    ],
    full: [{ cost: 0, needs: P.neb, run() {} }, ...nebulaTiles(P.neb, nebula, 64, 64, 2.5, cfg.dust, cfg.shade)],

    // Contrôle : une galaxie entièrement noire trahit un pilote défaillant, mieux vaut alors le fond 2D
    check() {
      const t = galaxies[0];
      const px = new Float32Array(4 * 16);
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
      gl.readPixels(Math.floor((0.5 - view.box[0] / view.box[2]) * t.w), Math.floor((0.5 - view.box[1] / view.box[3]) * t.h), 4, 4, gl.RGBA, gl.FLOAT, px);
      if (!px.some((v, i) => i % 4 < 3 && v > 0)) throw new Error('image vide');
    },
    /** Première apparition : la lumière monte. Au retour d'un voyage, tout est déjà allumé. */
    enter(lit) {
      if (introAt === null) introAt = lit ? -99 : world.time;
      const card = document.querySelector('.avatar-card')?.style;
      card?.setProperty('--devant', front);
      card?.setProperty('--lueur', `${-view.discTurn / DEG}deg`); // le disque éclaire le buste
    },
    // Elle s'allume à pleine cadence, sauf si la nébuleuse se calcule encore derrière
    lively: () => world.done && world.time - introAt < 3.5,
    settling: () => live && world.done && !stateB,
    hover(el, on) {
      if (on) hover.el = el;
      const n = view.nav.find((v) => v.el === hover.el);
      if (n) [hover.x, hover.y] = navAt(n);
      hover.on = on;
    },
    update(dt) {
      hover.k += (hover.on - hover.k) * (1 - Math.exp(-dt * 6));
      if (live) stepSpin(dt);
    },
    draw(out, f) {
      const I = still ? 99 : f.t - introAt;
      const light = smooth(0.1, 2.6, I);
      const starsK = smooth(0, 1.2, I);
      const ring = smooth(0.2, 0.9, I) * (1 + 1.8 * Math.exp(-(((I - 1.2) / 0.45) ** 2)));
      const b = stateB || stateA;
      const fade = stateB ? Math.min(1, Math.max(0, (spinClock - fadeFrom) / Math.max(0.01, stateB.at - fadeFrom))) : 0;
      const cam = [f.mx * 0.012, f.my * 0.012];
      // La galaxie et le disque penchent avec la souris : on tourne vraiment autour d'eux
      const lean = axes(view.orientation + f.mx * 0.026, INCLINATION - f.my * 0.040);
      const plane = axes(view.discTurn + f.mx * 0.030, DISC_INCLINATION - f.my * 0.045);

      target(out);
      use(P.comp);
      setView();
      tex(0, 'uDeep', deep.tex);
      tex(1, 'uGalA', stateA.t.tex);
      tex(2, 'uGalB', b.t.tex);
      tex(3, 'uBulge', bulge.tex);
      tex(4, 'uNeb', nebula.tex);
      tex(5, 'uNebRough', rough.tex);
      u2('uCam', ...cam);
      u4('uHover', hover.x, hover.y, hover.k, f.sharp);
      u3('uFade', fade, SPIN * (spinClock - stateA.at), SPIN * (spinClock - b.at));
      u4('uLean', ...lean);
      u1('uTime', f.t);
      u2('uRes', w, h);
      u3('uLight', light, starsK, ring);
      drawQuad();

      // Étoiles individuelles
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      use(P.star);
      setView();
      tex(0, 'uGalA', stateA.t.tex);
      tex(1, 'uNeb', nebula.tex);
      tex(2, 'uNebRough', rough.tex);
      u1('uNebK', f.sharp);
      u4('uLean', ...lean);
      u1('uRotNow', phaseAt(spinClock));
      u1('uRotA', phaseAt(stateA.at));
      u1('uTime', f.t);
      u2('uRes', w, h);
      u2('uCam', ...cam);
      u3('uLight', light, starsK, ring);
      u1('uMaxPt', maxPoint);
      gl.bindVertexArray(stars.vao);
      gl.drawArrays(gl.POINTS, 0, stars.n);

      // Trou noir et disque de plasma, dessinés seulement autour de la photo
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      use(P.plasma);
      setView();
      tex(0, 'uBend', bend.tex);
      tex(1, 'uNoise', env.noise.tex, gl.TEXTURE_3D);
      u4('uPlane', ...plane);
      u1('uSwirl', f.t);
      u2('uRes', out.w, out.h);
      u2('uGlow', ring, 3.9 + (view.disc - 3.9) * smooth(0.2, 2.4, I)); // il se déploie depuis son bord intérieur
      const span = (view.disc / 2.598 + 0.55) * view.core[2] * out.h;
      const reach = [span, span * 0.92];
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(Math.floor(view.core[0] * out.w - reach[0]), Math.floor(view.core[1] * out.h - reach[1]), Math.ceil(reach[0] * 2), Math.ceil(reach[1] * 2));
      drawQuad();
      gl.disable(gl.SCISSOR_TEST);
      gl.disable(gl.BLEND);
    },
    free() {
      [deep, bulge, nebula, rough, bend, ...galaxies].forEach(free);
      freeVertices(stars);
    }
  };
  return world;
}
