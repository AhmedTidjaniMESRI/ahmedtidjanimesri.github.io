/**
 * Moteur graphique du site : une seule toile WebGL 2 pour l'accueil, les secteurs et le voyage.
 *
 * Chaque lieu est un « monde » (galaxy-gl.js, sector-gl.js) qui découpe son travail en petites tâches :
 *  - quick : ce qu'il faut pour pouvoir le montrer ;
 *  - full  : les détails, calculés derrière la scène déjà affichée, puis fondus dans l'image.
 * Le moteur distribue ces tâches sans jamais figer la page, règle la cadence, fait voyager la caméra
 * d'un monde à l'autre et développe l'image finale (gl-post.js).
 *
 * La qualité suit perf.js. Si WebGL 2 ou les textures flottantes manquent, ou si quelque chose
 * échoue, scenes.js reprend la main avec les fonds 2D.
 */

import { getQuality, isSuspended, onPerfChange, reportFrame } from './perf.js';
import { gl, HDR, setContext, setScreen, programsReady, programReady, makeTarget, free, copy, smooth } from './gl-core.js';
import { noiseProgram, makeNoise } from './gl-noise.js';
import { postPrograms, makePost, mixGrade } from './gl-post.js';
import { DIVE, EMERGE, tripProgram, tripLook, isFast, drawTrip } from './gl-travel.js';
import { galaxyPrograms, makeGalaxy, viewMoved } from './galaxy-gl.js?v=2';
import { SECTOR_IDS, sectorPrograms, forgetSectors, makeSector } from './sector-gl.js';

export const HOME = 'accueil';

/* --------------------------------------------------------------------------
   Réglages. px : nombre maximal de pixels calculés ; ratio : pixels par pixel CSS au plus ;
   idle : intervalle (ms) quand rien d'autre que le décor ne bouge ; keep : secteurs gardés en
   mémoire en plus du lieu affiché. Le reste règle la finesse de chaque monde.
   -------------------------------------------------------------------------- */
const TIERS = {
  high: {
    px: 3.7e6, ratio: 2, idle: 1000 / 30 - 3, keep: 1, noise: 128, bloom: 6, rays: true,
    evolve: true, steps: 30, samples: 2, neb: 0.8, stars: 42000, near: 24,
    vol: 0.75, dust: 300, shade: 22, river: 32, remnant: 180, aurora: 2, auroraSteps: 150
  },
  medium: {
    px: 1.45e6, ratio: 2, idle: 1000 / 30 - 3, keep: 0, noise: 128, bloom: 5, rays: true,
    evolve: true, steps: 26, samples: 2, neb: 0.75, stars: 24000, near: 18,
    vol: 0.8, dust: 240, shade: 18, river: 26, remnant: 140, aurora: 2, auroraSteps: 120
  },
  low: {
    px: 0.8e6, ratio: 1.5, idle: 1000 / 24 - 3, keep: 0, noise: 96, bloom: 4, rays: false,
    evolve: false, steps: 24, samples: 1, neb: 0.75, stars: 6000, near: 12,
    vol: 0.8, dust: 150, shade: 12, river: 18, remnant: 90, aurora: 2, auroraSteps: 70
  },
  minimal: {
    px: 2.1e6, ratio: 2, idle: 1000 / 24 - 3, keep: 0, noise: 128, bloom: 6, rays: true,
    evolve: false, steps: 30, samples: 2, neb: 0.8, stars: 34000, near: 18,
    vol: 0.75, dust: 260, shade: 20, river: 30, remnant: 160, aurora: 2, auroraSteps: 130
  }
};

/* --------------------------------------------------------------------------
   État
   -------------------------------------------------------------------------- */
const root = document.documentElement;
let canvas = null;
let failed = null;
let state = 'off'; // off → compile → on
let lost = false;
let hidden = false;
let rafId = 0;

let P = null; // programmes
let cfg = TIERS.high;
let still = false;
let brisk = 14; // intervalle entre deux images quand ça bouge (ms)
let W = 0;
let H = 0;
let pr = 1;

let noise = null;
let post = null;
let images = []; // images de travail : la scène, le départ du voyage, le mélange, puis scène et mélange en petit
let tiny = null; // image minuscule : un premier dessin invisible termine la compilation des shaders
let shown = null; // ce qui est à l'écran : { image, grade }

const worlds = new Map(); // du moins au plus récemment demandé
let place = HOME; // lieu demandé
let here = null; // son monde
let wanted = null; // lieu survolé dans un menu, préparé d'avance
let trip = null; // voyage en cours
let seen = false; // la galaxie a déjà été allumée
let appear = 1; // montée de lumière d'un secteur ouvert directement
let late = false; // mise en page à revoir après le voyage

let fences = []; // lots de tâches en cours sur la carte graphique
let budget = 12; // coût d'un lot quand rien n'est à l'écran, ajusté à la puissance mesurée
let spare = 4; // coût d'un lot derrière une scène affichée, ajusté pour ne retarder aucune image
let effort = null; // travail fait avant le premier affichage { from, cost } : il mesure la machine
let beat = 1000; // durée d'une image sur cet écran (ms)
let working = false; // du calcul de fond est en cours

let clock = 0;
let lastTick = 0;
let lastFrame = 0;
let lastNow = 0;
let resizeTimer = 0;
let lostTimer = 0;
const mouse = { x: 0, y: 0, tx: 0, ty: 0, at: -9999 };
const scroll = { y: 0, ty: 0, at: -9999 };

/* --------------------------------------------------------------------------
   Mondes
   -------------------------------------------------------------------------- */
function programs(id) {
  if (id !== HOME) return sectorPrograms(id);
  P.home ||= galaxyPrograms();
  return P.home;
}

/** Monde d'un lieu, créé au besoin ; les plus anciens laissent leur place */
function ensure(id) {
  let w = worlds.get(id);
  if (w) worlds.delete(id);
  else {
    const env = { w: W, h: H, pr, aspect: W / H, noise, cfg, still };
    w = id === HOME ? makeGalaxy(programs(id), env) : makeSector(id, env);
    // ready : montrable ; done : les détails sont calculés ; sharp : ils apparaissent en fondu
    Object.assign(w, { id, time: 0, ready: false, done: !w.full.length, sharp: w.full.length ? 0 : 1 });
    w.quick.push({ cost: 4, run: () => w.draw(tiny, { t: 0, dt: 0, mx: 0, my: 0, scroll: 0, sharp: w.sharp }) });
  }
  worlds.set(id, w);
  trim();
  return w;
}

function drop(w) {
  w.free();
  worlds.delete(w.id);
}

function trim() {
  const spare = [...worlds.values()].filter((w) => w.id !== HOME && w.id !== place && w.id !== wanted);
  while (spare.length > cfg.keep) drop(spare.shift());
}

/* --------------------------------------------------------------------------
   Calculs de fond
   -------------------------------------------------------------------------- */
/** Lots terminés : fini tôt, le suivant sera plus gros ; fini trop tard, il sera plus petit */
function drain(now) {
  while (fences.length && gl.getSyncParameter(fences[0].sync, gl.SYNC_STATUS) === gl.SIGNALED) {
    const { sync, at, room } = fences.shift();
    gl.deleteSync(sync);
    const wait = (now - at) / (room || Math.max(16.7, beat));
    if (room) spare = Math.min(30, Math.max(1, spare * (wait < 0.72 ? 1.3 : wait > 1.3 ? 0.6 : 1)));
    else budget = Math.min(60, Math.max(1, budget * (wait < 1.6 ? 1.5 : wait > 3.3 ? 0.6 : 1)));
  }
}

/** Fait avancer la préparation d'un monde. room : temps (ms) d'ici l'image suivante, 0 si rien n'est affiché. */
function advance(w, now, room) {
  // Le bruit, commun à tous les mondes, se calcule pendant que leurs shaders se compilent
  const compiled = programsReady(programs(w.id));
  const jobs = [noise.jobs, w.quick, w.ready ? w.full : []].find((list) => list.length);
  if (!compiled && jobs !== noise.jobs) return;
  if (!jobs) {
    if (fences.length) return; // la carte graphique termine
    if (w.ready) w.done = true;
    else {
      w.check?.();
      w.ready = true;
      // La puissance mesurée donne la taille des premiers lots à calculer derrière la scène
      if (effort) spare = Math.min(24, Math.max(2, (effort.cost / (now - effort.from)) * cfg.idle * 0.4));
      effort = null;
    }
    return;
  }
  // Jamais plus de deux lots d'avance, un seul quand une scène est déjà à l'écran
  if (fences.length > (room ? 0 : 1)) return;
  if (jobs[0].needs && !programReady(jobs[0].needs, now)) return;
  if (!room && jobs === w.quick) effort ||= { from: now, cost: 0 };
  let left = room ? spare : budget;
  do {
    const job = jobs.shift();
    job.run();
    left -= job.cost;
    if (effort) effort.cost += job.cost;
  } while (jobs.length && left > 0);
  fences.push({ sync: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), at: now, room });
  gl.flush();
}

/** Travail de fond, du plus pressé au moins pressé. Renvoie true s'il en reste. */
function prepare(now, room) {
  const compiled = !trip && wanted && programsReady(programs(wanted));
  let w = here;
  if (trip) w = here.ready ? null : here;
  else if (compiled && !ensure(wanted).ready) w = worlds.get(wanted);
  else if (here.done) {
    // Secteur ouvert directement : la galaxie se prépare derrière lui, pour un retour immédiat
    if (!worlds.has(HOME) && (still || here.time > 2)) ensure(HOME);
    w = worlds.get(HOME);
    if (w?.ready) w = null;
  }
  if (w) {
    advance(w, now, room);
    return true;
  }
  return !trip && (Boolean(wanted && !compiled) || compileAhead());
}

// Les shaders des autres lieux se compilent à l'avance, si le navigateur sait le faire sans bloquer
function compileAhead() {
  if (!programsReady(P.trip)) return true;
  if (!P.warm) {
    P.warm = true;
    drawTrip(P.trip.trip, { a: images[0], b: images[0], out: tiny, noise, focus: [0.5, 0.5], aspect: 1, tint: [0, 0, 0], run: 0 }, tripLook({ t: 1, out: 0.1 }));
  }
  if (!gl.getExtension('KHR_parallel_shader_compile')) return false;
  return ![HOME, ...SECTOR_IDS].every((id) => programsReady(programs(id)));
}

/* --------------------------------------------------------------------------
   Taille et qualité
   -------------------------------------------------------------------------- */
// Taille de rendu : la netteté de l'écran, dans la limite d'un nombre de pixels par niveau.
// Un écran 4K ne coûte donc pas quatre fois plus cher, et un téléphone reste net.
function renderSize(tier) {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const ratio = Math.min(window.devicePixelRatio || 1, tier.ratio, Math.sqrt(tier.px / (w * h)));
  return { ratio, w: Math.max(2, Math.floor(w * ratio)), h: Math.max(2, Math.floor(h * ratio)) };
}

function layout() {
  const q = getQuality();
  cfg = TIERS[q.tier] || TIERS.medium;
  still = q.still;
  brisk = q.frameMs > 20 ? q.frameMs : 13; // machine juste : on garde sa cadence réduite
  ({ ratio: pr, w: W, h: H } = renderSize(cfg));
  setScreen(W, H);
  [...worlds.values()].forEach(drop);
  images.forEach(free);
  if (post) post.free();
  tiny ||= makeTarget(2, 2, HDR);
  images = [1, 1, 1, 0.6, 0.6].map((k) => makeTarget(W * k, H * k, HDR));
  post = makePost(P.base, W, H, cfg.bloom, cfg.rays);
  shown = null;
  wanted = null;
  if (!noise || noise.n !== cfg.noise) {
    if (noise) gl.deleteTexture(noise.tex);
    noise = makeNoise(P.base.noise, cfg.noise);
  }
  here = ensure(place);
}

// Recalcule le décor, mais seulement si la taille, le niveau de qualité ou la photo ont changé.
// L'ancienne image reste affichée pendant ce temps.
function relayout() {
  if (state !== 'on' || lost) return;
  if (trip) {
    late = true;
    return;
  }
  attempt(() => {
    const q = getQuality();
    const next = TIERS[q.tier] || TIERS.medium;
    const size = renderSize(next);
    const home = worlds.get(HOME);
    if (next !== cfg || q.still !== still || size.w !== W || size.h !== H) layout();
    else if (home && viewMoved(home.view)) {
      drop(home);
      if (place === HOME) here = ensure(HOME);
    } else return;
    kick();
  });
}

/* --------------------------------------------------------------------------
   Boucle
   -------------------------------------------------------------------------- */
const canRun = () => state !== 'off' && !lost && !hidden && !isSuspended();

function kick() {
  if (!rafId && canRun()) rafId = requestAnimationFrame(loop);
}

function loop(now) {
  rafId = 0;
  if (canRun()) attempt(() => tick(now));
}

function attempt(task) {
  try {
    task();
  } catch (err) {
    fail(err);
  }
}

function tick(now) {
  if (now > lastTick) beat = Math.min(beat, now - lastTick);
  lastTick = now;

  if (state === 'compile') {
    if (programsReady(P.base)) {
      layout();
      state = 'on';
    }
    kick();
    return;
  }

  drain(now);

  // Rien à montrer de ce lieu pour l'instant : toute la puissance va à sa préparation
  if (!trip && !here.ready) {
    advance(here, now, 0);
    if (here.ready) {
      canvas.width = W;
      canvas.height = H;
      enter(here);
      lastNow = lastFrame = now;
      paint(0);
    }
    kick();
    return;
  }

  // Décor figé (machine très juste, ou animations réduites) : on n'affiche que les changements
  const fading = appear < 1 || (here.done && here.sharp < 1);
  if (still && !trip && !fading) {
    if (prepare(now, cfg.idle)) kick();
    return;
  }

  // Le décor évolue lentement : 30 images par seconde suffisent quand rien d'autre ne bouge
  const lively = trip || fading || now - mouse.at < 1200 || now - scroll.at < 500 || here.lively?.();
  const aim = lively ? brisk : cfg.idle;
  if (now - lastFrame < aim) {
    kick();
    return;
  }
  lastFrame = now;
  // Un calcul de fond excuse une image lente, sauf si ses lots sont déjà au plus petit : la machine est trop juste
  const excused = (working && spare > 2) || Boolean(trip) || Boolean(here.settling?.());
  const goal = Math.max(aim, getQuality().frameMs) * (working ? 1.5 : 1);
  const dt = Math.min(0.1, Math.max(0, (now - lastNow) / 1000));
  lastNow = now;
  clock += dt;
  if (!still) {
    const ease = 1 - Math.exp(-dt * 3.2);
    mouse.x += (mouse.tx - mouse.x) * ease;
    mouse.y += (mouse.ty - mouse.y) * ease;
    scroll.y += (scroll.ty - scroll.y) * (1 - Math.exp(-dt * 9));
  }
  if (trip) stepTrip(dt);
  else live(dt);
  paint(dt);
  if (trip && trip.over) endTrip();
  working = prepare(now, aim);
  kick();
  reportFrame(now, goal, excused); // en dernier : une baisse de qualité reconstruit tout le décor
}

/** Le monde affiché vit : son horloge avance et ses détails apparaissent */
function live(dt) {
  if (!still) {
    here.time += dt;
    here.update?.(dt);
  }
  if (here.done) here.sharp = Math.min(1, here.sharp + dt / (still ? 0.6 : 1.8));
  appear = Math.min(1, appear + dt / 0.9);
}

/** Un monde se montre. La photo et le titre s'éclairent avec la galaxie (style.css). */
function enter(w) {
  if (w.id !== HOME) return;
  w.hover(null, 0);
  w.enter(seen);
  seen = true;
  root.dataset.lit = '';
}

/** Dessine l'image : le monde, ou le voyage vers lui, puis la finition */
function paint(dt) {
  const f = { t: here.time, dt, mx: mouse.x, my: mouse.y, scroll: scroll.y, sharp: here.sharp };
  const [scene, start, mix, smallScene, smallMix] = images;
  const fast = trip && !trip.dip && isFast(trip.look);
  let image = fast ? smallScene : scene;
  let grade = here.grade;
  if (!trip || trip.out > 0) here.draw(image, f);
  if (trip) {
    const { look } = trip;
    if (trip.dip) {
      if (!trip.out) [image, grade] = [start, trip.from];
    } else {
      const out = fast ? smallMix : mix;
      drawTrip(P.trip.trip, { ...trip, a: start, b: image, out, noise, aspect: W / H }, look);
      image = out;
      grade = mixGrade(trip.from, here.grade, look.grade);
    }
    grade = { ...grade, exposure: grade.exposure * look.light };
  } else if (appear < 1) grade = { ...grade, exposure: grade.exposure * smooth(0, 1, appear) };
  post.run(image, grade, clock);
  shown = { image, grade };
}

/* --------------------------------------------------------------------------
   Voyage
   -------------------------------------------------------------------------- */
const DIP = 0.24; // fondu au noir, quand les animations sont réduites

/**
 * Part vers un lieu. x, y : étoile visée (pixels) ; tint : sa couleur (lumière linéaire) ;
 * onArrival : le contenu peut apparaître ; onZoom(échelle, opacité) : la page suit la caméra ;
 * onComplete : le voyage est fini.
 */
export function travel({ to, x, y, tint = [0.2, 0.7, 1], onArrival, onZoom, onComplete }) {
  if (trip) endTrip();
  const arrive = once(() => onArrival?.());
  const complete = once(() => {
    arrive();
    onComplete?.();
  });
  if (to === place) {
    complete();
    return;
  }
  const back = to === HOME;
  const inward = place === HOME; // on plonge vraiment vers l'étoile ; entre secteurs, plutôt droit devant
  const from = shown;
  place = to;
  if (wanted === to) wanted = null;
  // Rien à l'écran d'où partir : la destination s'affichera dès qu'elle sera prête
  if (state !== 'on' || lost || !from) {
    appear = back ? 1 : 0;
    attempt(() => {
      if (state === 'on' && !lost) here = ensure(to);
      else if (state === 'compile' && !lost) programs(to);
      kick();
    });
    complete();
    return;
  }
  attempt(() => {
    here = ensure(to);
    appear = 1;
    scroll.y = scroll.ty = 0;
    copy(from.image, images[1]); // on part de l'image affichée, figée
    const w = window.innerWidth;
    const h = window.innerHeight;
    const aim = (v) => (back || inward ? v : 0.5 + (v - 0.5) * 0.35);
    trip = {
      from: from.grade, back, tint, arrive, complete, onZoom, t: 0, out: 0, run: 0, over: false, look: null,
      dip: still || !programsReady(P.trip),
      star: [aim((x ?? w / 2) / w), aim(1 - (y ?? h / 2) / h)],
      focus: [0.5, 0.5]
    };
    lastNow = performance.now();
    lastFrame = 0;
    kick();
  });
  // Onglet masqué ou image bloquée : le contenu arrive quand même
  setTimeout(arrive, DIVE * 1000 + 500);
}

function stepTrip(dt) {
  const step = Math.min(dt, 0.05); // une image lente ralentit le voyage, sans le faire sauter
  const dive = trip.dip ? DIP : DIVE;
  trip.t += step;
  if (trip.t >= dive * 0.86) trip.arrive();
  if (trip.t >= dive && here.ready) {
    if (!trip.out) enter(here);
    trip.out += step;
    live(dt);
  }
  if (trip.dip) {
    trip.look = { light: trip.out ? smooth(0, DIP * 1.6, trip.out) : 1 - smooth(0, DIP, trip.t) };
    trip.over = trip.out > DIP * 1.6;
    trip.onZoom?.(1, trip.out ? smooth(0, DIP, trip.out) : 1 - smooth(0, DIP, trip.t));
    return;
  }
  const look = tripLook(trip);
  trip.look = look;
  trip.run += look.speed * step;
  // Le point de fuite reste sur l'étoile, puis revient au centre à la sortie du tunnel
  const k = trip.back ? 0 : smooth(0, 0.8, trip.out);
  trip.focus = trip.star.map((v) => v + (0.5 - v) * k);
  trip.over = trip.out >= EMERGE;
  trip.onZoom?.(...(trip.back ? [1 / look.zoomB, look.page] : [1 / look.zoomA, look.page]));
}

function endTrip() {
  const { complete } = trip;
  trip = null;
  complete();
  trim();
  if (late) {
    late = false;
    relayout();
  }
}

/** Un voyage est-il trop engagé pour repartir ailleurs ? */
export const travelling = () => Boolean(trip) && !trip.dip && trip.t < DIVE;

/** Un lieu sera sans doute visité (survol, focus) : on le prépare d'avance */
export function prefetch(id) {
  if (state !== 'on' || lost || trip || id === place || wanted === id) return;
  attempt(() => {
    programs(id);
    wanted = id;
    kick();
  });
}

const once = (fn) => {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    fn();
  };
};

/* --------------------------------------------------------------------------
   Démarrage, pannes
   -------------------------------------------------------------------------- */
function fail(err) {
  if (state === 'off') return;
  console.warn('[fond] rendu WebGL impossible, repli 2D :', err.message);
  state = 'off';
  clearTimeout(lostTimer);
  cancelAnimationFrame(rafId);
  rafId = 0;
  delete root.dataset.scene;
  delete root.dataset.lit;
  // Cette toile a reçu un contexte WebGL : on la remplace pour que le 2D puisse la prendre
  canvas.replaceWith(canvas.cloneNode(false));
  setContext(null);
  if (trip) trip.complete();
  trip = null;
  failed(place);
}

function start(context) {
  setContext(context);
  forgetSectors();
  worlds.clear();
  images = [];
  fences = [];
  noise = post = shown = here = wanted = trip = tiny = null;
  P = { base: { noise: noiseProgram(), ...postPrograms() }, home: null, trip: null };
  programs(place);
  P.trip = { trip: tripProgram() };
  state = 'compile';
  root.dataset.scene = 'galaxy';
}

/**
 * Lance le moteur sur #galaxy-canvas, en commençant par le lieu `first`. Renvoie false si la machine
 * ne peut pas suivre ; si l'échec survient plus tard (compilation, mémoire), onFail(lieu) est appelé.
 */
export function startEngine(first, onFail) {
  canvas = document.getElementById('galaxy-canvas');
  if (!canvas) return false;
  failed = onFail;
  place = first;
  appear = first === HOME ? 1 : 0;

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

  const context = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false });
  if (!context) return false;
  start(context);
  listen(context);
  kick();
  return true;
}

function listen(context) {
  hidden = document.hidden;
  window.addEventListener('mousemove', (e) => {
    mouse.tx = 1 - (e.clientX / window.innerWidth) * 2;
    mouse.ty = (e.clientY / window.innerHeight) * 2 - 1;
    mouse.at = performance.now();
  }, { passive: true });
  // Les secteurs défilent dans leur propre cadre : la caméra descend avec la page
  document.addEventListener('scroll', (e) => {
    const el = e.target;
    if (!el.classList?.contains('cosmic-sector')) return;
    scroll.ty = Math.min(1, el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight));
    scroll.at = performance.now();
  }, { passive: true, capture: true });
  document.querySelectorAll('.star-nav-node').forEach((el) => {
    const light = (on) => () => {
      if (place !== HOME || !here) return;
      here.hover(el, on);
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
    if (state === 'off') return;
    lost = true;
    cancelAnimationFrame(rafId);
    rafId = 0;
    if (trip) trip.complete();
    trip = null;
    lostTimer = setTimeout(() => fail(new Error('contexte perdu')), 6000);
  });
  canvas.addEventListener('webglcontextrestored', () => {
    if (state === 'off') return; // le fond 2D a déjà pris la main
    clearTimeout(lostTimer);
    lost = false;
    attempt(() => {
      start(context);
      kick();
    });
  });
  onPerfChange((reason) => {
    if (reason === 'tier') relayout();
    lastNow = performance.now();
    kick();
  });
}
