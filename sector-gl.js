/**
 * Les quatre mondes des secteurs, dessinés par le même moteur que l'accueil :
 * - projets     : pouponnière d'étoiles, piliers de poussière éclairés par un amas bleu
 * - competences : rémanent de supernova, avec le pulsar qui balaie ses filaments
 * - parcours    : fleuve d'étoiles de la Voie lactée et planète à anneaux
 * - contact     : la planète vue de l'orbite, aurores et lumières des villes
 *
 * Chaque monde se prépare par petites tâches (voir gl-engine.js) : d'abord une version rapide,
 * montrée dès l'arrivée, puis la version fine qui prend sa place en fondu.
 */

import {
  gl, VS_FULL, makeProgram, roughly, makeTarget, free, target, tiles, use, tex, drawQuad, makeVertices, freeVertices, randomFrom,
  ui, u1, u2, u3, u4
} from './gl-core.js';
import { GRADE } from './gl-post.js';
import * as S from './sector-shaders.js';

const V = VS_FULL;
const M = 1 + 2 * S.MARGIN; // les images calculées débordent de l'écran, la caméra peut bouger

/**
 * Voile derrière un bloc de texte de la page (voir gl-post.js). La page défile, donc le voile prend
 * toute la hauteur, sauf `fixed` : il s'arrête alors sous le bloc.
 */
function behind(selector, force, fixed = false) {
  const r = document.querySelector(selector)?.getBoundingClientRect();
  if (!r) return {};
  const x = (v) => v / window.innerWidth;
  return { veil: [x(r.left), fixed ? 1 - r.bottom / window.innerHeight : -1, x(r.right), 2], veilK: [0.07, 0.08, force] };
}

/**
 * Volume qui remplit deux images à la fois : la lumière et la transparence, ou deux couches. Avec deux
 * sorties, Direct3D recompilerait ce gros shader à son premier dessin, page figée pendant ce temps.
 * Le calcul écrit donc une seule image d'entiers, grande comme une tuile, qu'un petit shader répartit.
 */
function pairTiles(P, packed, t, tw, th, cost, paint) {
  return tiles(t, tw, th, cost, (x, y) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, packed.fbo);
    gl.viewport(-x, -y, t.w, t.h);
    gl.scissor(0, 0, tw, th);
    paint();
    u2('uFrom', x, y);
    drawQuad();
    target(t);
    gl.scissor(x, y, tw, th);
    use(P.split);
    u2('uFrom', x, y);
    tex(0, 'uPacked', packed.tex);
    drawQuad();
  });
}

const splitProgram = () => makeProgram('répartition', V, S.SPLIT_FS);

function skyJobs(P, t, env, a, b, way = [0, 0, 1, 0]) {
  return tiles(t, 480, 270, 0.4, () => {
    use(P.sky);
    u1('uAspect', env.aspect);
    tex(0, 'uNoise', env.noise.tex, gl.TEXTURE_3D);
    u2('uRes', t.w, t.h);
    u1('uPR', env.pr);
    u3('uTintA', ...a);
    u3('uTintB', ...b);
    u4('uWay', ...way);
    drawQuad();
  });
}

/**
 * Image chère qui vit : trois états en rotation. Deux sont à l'écran, en fondu l'un vers l'autre,
 * pendant que le suivant se calcule par tuiles, réparties sur toute la période.
 */
function rolling(w, h, format, period, [tw, th], paint) {
  const states = [0, 1, 2].map(() => {
    const t = makeTarget(w, h, format);
    t.time = 0;
    t.jobs = tiles(t, tw, th, 1, () => paint(t));
    return t;
  });
  let done = 0;
  states[1].time = period;
  states[2].time = period * 2;
  return {
    states,
    first: [...states[0].jobs, ...states[1].jobs],
    /** Avance jusqu'à l'instant t ; renvoie les deux états à montrer et leur mélange */
    at(t) {
      const next = states[2];
      const k = Math.min(1, Math.max(0, (t - states[0].time) / period));
      const goal = Math.ceil(k * next.jobs.length);
      while (done < goal) next.jobs[done++].run();
      if (k >= 1) {
        states.push(states.shift());
        states[2].time = states[1].time + period;
        done = 0;
      }
      const [a, b] = states;
      return { a, b, k: Math.min(1, Math.max(0, (t - a.time) / period)) };
    }
  };
}

/**
 * Étincelles posées par-dessus la scène : étoiles à aigrettes et poussières en suspension.
 * stars : [x, y, profondeur, taille, r, g, b], tailles en hauteurs d'écran.
 */
function makeSparks(env, seed, stars, motes, tint) {
  const rnd = randomFrom(seed);
  const data = [];
  for (const [x, y, z, size, r, g, b] of stars) data.push(x, y, z, size, r, g, b, 1, 0, 0, rnd() * 6, 0.6 + rnd() * 1.6);
  for (let i = 0; i < motes; i++) {
    const z = 0.25 + rnd() * rnd() * 0.95;
    const glow = 0.25 + rnd() * 0.9;
    data.push((rnd() - 0.5) * env.aspect, rnd() - 0.5, z, 0.0022 + z * z * 0.013 * rnd(), ...tint.map((c) => c * glow), 0);
    data.push((rnd() - 0.5) * 0.010 * z, (rnd() * 0.8 - 0.2) * 0.010 * z, rnd() * 6, 0.3 + rnd());
  }
  const v = makeVertices(data, [4, 4, 4]);
  v.draw = (P, f, cam) => {
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    use(P);
    u1('uAspect', env.aspect);
    u1('uTime', f.t);
    u1('uSize', env.h);
    u2('uCam', ...cam);
    gl.bindVertexArray(v.vao);
    gl.drawArrays(gl.POINTS, 0, v.n);
    gl.disable(gl.BLEND);
  };
  return v;
}

const sparkProgram = () => makeProgram('étincelles', S.SPARK_VS, S.SPARK_FS);

const SECTORS = {
  /* ------------------------------------------------------------------------ */
  competences: {
    programs: () => ({
      sky: makeProgram('ciel', V, S.SKY_FS),
      vol: makeProgram('remanent', V, S.REMNANT_FS),
      split: splitProgram(),
      comp: makeProgram('stack', V, S.STACK_FS),
      spark: sparkProgram()
    }),
    prepare(P, env) {
      const { w, h, aspect, cfg } = env;
      const span = [Math.min(0.92, Math.max(0.27, aspect * 0.47)), 0.46];
      const sky = makeTarget(w * M, h * M, gl.RGBA16F);
      const rough = makeTarget((w * M) / 4, (h * M) / 4, gl.RGBA16F, gl.RGBA16F);
      const fine = makeTarget(w * M * cfg.vol, h * M * cfg.vol, gl.RGBA16F, gl.RGBA16F);
      const packed = makeTarget(340, 200, gl.RGBA32UI);
      const common = () => {
        u1('uAspect', aspect);
        u2('uHeart', 0, 0);
        u2('uSpan', ...span);
        tex(0, 'uNoise', env.noise.tex, gl.TEXTURE_3D);
      };
      const bake = (t, tw, th, cost, steps) => pairTiles(P, packed, t, tw, th, cost, () => {
        use(P.vol);
        common();
        ui('uSteps', steps);
      });
      const rnd = randomFrom(77);
      const sparks = makeSparks(env, 909, Array.from({ length: 9 }, (_, i) => [
        (rnd() - 0.5) * aspect * 0.98, (rnd() - 0.5) * 0.96, 0.05, 0.05 + 0.06 * rnd(), ...(i % 3 ? [0.66, 0.86, 1.2] : [1.15, 0.82, 0.60])
      ]), 60, [0.45, 0.72, 0.80]);
      return {
        targets: [sky, rough, fine, packed],
        sparks,
        quick: [...skyJobs(P, sky, env, [0.003, 0.012, 0.018], [0.014, 0.006, 0.022], [-0.5, 0.06, 0.26, 0.6]), ...bake(rough, 340, 200, 8, 64)],
        full: bake(fine, 160, 160, 3.3, cfg.remnant),
        draw(out, f) {
          const cam = [-f.mx * 0.022, -f.my * 0.014 - f.scroll * 0.022];
          target(out);
          use(P.comp);
          common();
          u1('uTime', f.t);
          u2('uRes', sky.w, sky.h);
          u2('uCam', ...cam);
          u1('uSharp', f.sharp);
          tex(1, 'uSky', sky.tex);
          tex(2, 'uRough0', rough.tex);
          tex(3, 'uRough1', rough.extra);
          tex(4, 'uFine0', fine.tex);
          tex(5, 'uFine1', fine.extra);
          drawQuad();
          sparks.draw(P.spark, f, cam);
        }
      };
    },
    grade: () => ({ ...GRADE, ...behind('#competences .section-desc', 8, true), bloom: 0.17, rays: 0.10, from: [0.5, 0.5, 0.02, 0.10], vignette: [0.5, 0.5, 0.45] })
  },
  /* ------------------------------------------------------------------------ */
  projets: {
    programs: () => ({
      sky: makeProgram('ciel', V, S.SKY_FS),
      vol: makeProgram('pouponniere', V, S.NURSERY_FS, true),
      draft: makeProgram('pouponniere ébauchée', V, roughly(S.NURSERY_FS)),
      split: splitProgram(),
      comp: makeProgram('projets', V, S.PROJETS_FS),
      spark: sparkProgram()
    }),
    prepare(P, env) {
      const { w, h, aspect, cfg } = env;
      const wide = Math.min(1.12, Math.max(0.5, aspect / 1.78));
      const lamp = [0.355 * aspect, 0.37, 0.10];
      const k = 2.3 / (2.3 + lamp[2]); // sa place à l'écran, vue en perspective
      const sky = makeTarget(w * M, h * M, gl.RGBA16F);
      const rough = makeTarget((w * M) / 4, (h * M) / 4, gl.RGBA16F, gl.R8);
      const fine = makeTarget(w * M * cfg.vol, h * M * cfg.vol, gl.RGBA16F, gl.R8);
      const packed = makeTarget(170, 100, gl.RGBA32UI);
      const common = () => {
        u1('uAspect', aspect);
        u3('uLamp', ...lamp);
        u1('uWide', wide);
        tex(0, 'uNoise', env.noise.tex, gl.TEXTURE_3D);
      };
      const bake = (program, t, tw, th, cost, steps, shade) => pairTiles(P, packed, t, tw, th, cost, () => {
        use(program);
        common();
        ui('uSteps', steps);
        ui('uShade', shade);
      });
      const at = (x, y) => [lamp[0] * k + x * wide, lamp[1] * k + y];
      const sparks = makeSparks(env, 4242, [
        [...at(0, 0), 0.1, 0.30, 0.80, 0.92, 1.25],
        [...at(-0.062, 0.030), 0.1, 0.17, 0.62, 0.82, 1.30],
        [...at(0.050, -0.036), 0.1, 0.15, 0.70, 0.86, 1.25],
        [...at(0.026, 0.058), 0.1, 0.11, 0.62, 0.82, 1.30],
        [...at(-0.030, -0.050), 0.1, 0.10, 0.90, 0.94, 1.10],
        [...at(0.110, 0.012), 0.1, 0.09, 0.62, 0.82, 1.30],
        [...at(-0.125, -0.022), 0.1, 0.10, 1.15, 0.86, 0.62],
        [...at(0.085, 0.085), 0.1, 0.07, 0.62, 0.82, 1.30],
        [-0.335 * aspect, 0.42, 0.05, 0.13, 1.20, 0.86, 0.60],
        [-0.45 * aspect, 0.33, 0.05, 0.09, 0.70, 0.86, 1.25],
        [0.325 * aspect, -0.02, 0.05, 0.08, 1.15, 0.80, 0.56],
        [0.46 * aspect, 0.12, 0.05, 0.08, 0.70, 0.86, 1.25]
      ], 70, [0.75, 0.62, 0.48]);
      const world = {
        targets: [sky, rough, fine, packed],
        sparks,
        quick: [...skyJobs(P, sky, env, [0.004, 0.012, 0.030], [0.004, 0.022, 0.034]), ...bake(P.draft, rough, 170, 100, 7, 90, 9)],
        full: [{ cost: 0, needs: P.vol, run() {} }, ...bake(P.vol, fine, 64, 64, 3, cfg.dust, cfg.shade)],
        draw(out, f) {
          const cam = [-f.mx * 0.030, -f.my * 0.018 - f.scroll * 0.030];
          target(out);
          use(P.comp);
          common();
          u1('uTime', f.t);
          u2('uRes', sky.w, sky.h);
          u2('uCam', ...cam);
          u1('uSharp', f.sharp);
          tex(1, 'uSky', sky.tex);
          tex(2, 'uRough', rough.tex);
          tex(3, 'uRoughT', rough.extra);
          tex(4, 'uFineImg', fine.tex);
          tex(5, 'uFineT', fine.extra);
          drawQuad();
          sparks.draw(P.spark, f, cam);
        }
      };
      return world;
    },
    grade: () => ({ ...GRADE, ...behind('#projects-grid', 8), bloom: 0.18, rays: 0.20, from: [0.840, 0.855, 0.05, 0.16], vignette: [0.55, 0.55, 0.6] })
  },
  /* ------------------------------------------------------------------------ */
  parcours: {
    programs: () => ({
      vol: makeProgram('fleuve', V, S.RIVER_FS),
      stars: makeProgram('étoiles du fleuve', V, S.GRAINS_FS),
      comp: makeProgram('parcours', V, S.PARCOURS_FS),
      spark: sparkProgram()
    }),
    prepare(P, env) {
      const { w, h, aspect, cfg } = env;
      const tall = aspect < 1;
      const planet = tall ? [0.34 * aspect, -0.375, 0.135] : [Math.min(0.40 * aspect, aspect / 2 - 0.13), -0.275, 0.225];
      const rough = makeTarget((w * M) / 3, (h * M) / 3, gl.RGBA16F);
      const fine = makeTarget(w * M, h * M, gl.RGBA16F);
      const stars = makeTarget(w * M, h * M, gl.R8);
      const bake = (t, tw, th, cost, steps) => tiles(t, tw, th, cost, () => {
        use(P.vol);
        u1('uAspect', aspect);
        tex(0, 'uNoise', env.noise.tex, gl.TEXTURE_3D);
        ui('uSteps', steps);
        u4('uWay', tall ? -1.02 : -0.50, 0.02, 0.185, -0.34 * aspect);
        drawQuad();
      });
      const rnd = randomFrom(31);
      const sparks = makeSparks(env, 1234, Array.from({ length: 7 }, (_, i) => [
        (rnd() - 0.5) * aspect * 0.96, 0.02 + rnd() * 0.46, 0.05, 0.05 + 0.07 * rnd(), ...(i % 2 ? [0.72, 0.80, 1.25] : [1.15, 0.84, 0.66])
      ]), 60, [0.70, 0.60, 0.90]);
      return {
        targets: [rough, fine, stars],
        sparks,
        quick: [...bake(rough, 300, 170, 6, 16), ...tiles(stars, 480, 270, 0.4, () => {
          use(P.stars);
          tex(0, 'uRough', rough.tex);
          u2('uRes', stars.w, stars.h);
          u1('uPR', env.pr);
          drawQuad();
        })],
        full: bake(fine, 192, 160, 2.5, cfg.river),
        draw(out, f) {
          const cam = [-f.mx * 0.026, -f.my * 0.016 - f.scroll * 0.03];
          target(out);
          use(P.comp);
          u1('uAspect', aspect);
          u1('uTime', f.t);
          u2('uRes', stars.w, stars.h);
          u2('uCam', ...cam);
          u1('uSharp', f.sharp);
          u3('uPlanet', ...planet);
          tex(0, 'uNoise', env.noise.tex, gl.TEXTURE_3D);
          tex(1, 'uRough', rough.tex);
          tex(2, 'uFineImg', fine.tex);
          tex(3, 'uStars', stars.tex);
          drawQuad();
          sparks.draw(P.spark, f, cam);
        }
      };
    },
    grade: () => ({ ...GRADE, ...behind('#timeline-wrap', 7), bloom: 0.15, vignette: [0.5, 0.5, 0.5] })
  },

  /* ------------------------------------------------------------------------ */
  contact: {
    programs: () => ({
      sky: makeProgram('ciel', V, S.SKY_FS),
      aurora: makeProgram('aurores', V, S.AURORA_FS),
      ground: makeProgram('sol', V, S.GROUND_FS),
      comp: makeProgram('orbite', V, S.CONTACT_FS)
    }),
    prepare(P, env) {
      const sky = makeTarget(env.w * M, env.h * M, gl.RGBA16F);
      const part = (p, t, foot) => {
        use(p);
        u1('uAspect', env.aspect);
        u1('uTime', t.time);
        u1('uFoot', foot);
        tex(0, 'uNoise', env.noise.tex, gl.TEXTURE_3D);
      };
      const half = env.cfg.aurora;
      const aurora = rolling((env.w * M) / half, (env.h * M) / half, gl.RGBA16F, 0.6, [160, 170], (t) => {
        part(P.aurora, t, (0.86 / env.h) * half);
        ui('uSteps', env.cfg.auroraSteps);
        drawQuad();
      });
      const [y0, y1] = S.ORBIT_BAND;
      const ground = rolling(env.w * M, env.h * (y1 - y0), gl.RGBA16F, 0.6, [320, 160], (t) => {
        part(P.ground, t, 0.86 / env.h);
        drawQuad();
      });
      return {
        targets: [sky, ...aurora.states, ...ground.states],
        quick: [...skyJobs(P, sky, env, [0.003, 0.011, 0.014], [0.007, 0.006, 0.020], [0.46, 0.21, 0.17, 0.75]), ...ground.first, ...aurora.first],
        full: [],
        draw(out, f) {
          const s = ground.at(f.t);
          const v = aurora.at(f.t);
          target(out);
          use(P.comp);
          u1('uAspect', env.aspect);
          u1('uTime', f.t);
          u2('uRes', out.w, out.h);
          u2('uCam', -f.mx * 0.026, -f.my * 0.016 - f.scroll * 0.02);
          u4('uMoment', s.a.time - f.t, s.b.time - f.t, s.k, v.k);
          tex(1, 'uSky', sky.tex);
          tex(2, 'uAuroraA', v.a.tex);
          tex(3, 'uAuroraB', v.b.tex);
          tex(4, 'uGroundA', s.a.tex);
          tex(5, 'uGroundB', s.b.tex);
          drawQuad();
        }
      };
    },
    grade: () => ({ ...GRADE, ...behind('.contact-info-card', 10), vignette: [0.5, 0.42, 0.5], bloom: 0.17 })
  }
};

export const SECTOR_IDS = Object.keys(SECTORS);

const compiled = new Map(); // programmes de chaque secteur, compilés à la première visite

/** Lance la compilation des shaders d'un secteur (sans attendre) et les renvoie */
export function sectorPrograms(id) {
  if (!compiled.has(id)) compiled.set(id, SECTORS[id].programs());
  return compiled.get(id);
}

/** Contexte perdu : tout est à recompiler */
export function forgetSectors() {
  compiled.clear();
}

/**
 * Prépare un secteur pour une taille d'écran.
 * env : { w, h, pr, aspect, noise, cfg }
 */
export function makeSector(id, env) {
  const def = SECTORS[id];
  const world = def.prepare(sectorPrograms(id), env);
  return {
    quick: world.quick,
    full: world.full,
    draw: world.draw,
    grade: def.grade(env),
    free() {
      world.targets.forEach(free);
      freeVertices(world.sparks);
    }
  };
}
