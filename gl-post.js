/**
 * Finition commune à toutes les scènes : lumière qui déborde (bloom), rayons diffusés,
 * courbe filmique, vignettage, voile derrière le texte et grain.
 */

import { gl, HDR, HEAD, VS_FULL, makeProgram, makeTarget, free, target, use, tex, drawQuad, u1, u2, u3, u4 } from './gl-core.js';

const DOWN_FS = `${HEAD}
in vec2 vUv;
out vec4 o;
uniform sampler2D uSrc;
uniform vec2 uHalf;
uniform float uKaris;
vec3 s(vec2 d) { return texture(uSrc, vUv + d * uHalf).rgb; }
void main() {
  vec3 a = s(vec2(-1.0, -1.0)), b = s(vec2(1.0, -1.0)), c = s(vec2(-1.0, 1.0)), d = s(vec2(1.0, 1.0));
  if (uKaris > 0.5) {
    const vec3 Y = vec3(0.2126, 0.7152, 0.0722);
    vec4 w = 1.0 / (1.0 + 0.25 * vec4(dot(a, Y), dot(b, Y), dot(c, Y), dot(d, Y)));
    o = vec4((a * w.x + b * w.y + c * w.z + d * w.w) / (w.x + w.y + w.z + w.w), 1.0);
  } else o = vec4((a + b + c + d) * 0.25, 1.0);
}`;

const UP_FS = `${HEAD}
in vec2 vUv;
out vec4 o;
uniform sampler2D uSrc;
uniform sampler2D uAdd;
uniform vec2 uTexel;
uniform float uSpread;
void main() {
  vec2 t = uTexel * 0.6;
  vec3 c = texture(uSrc, vUv + t).rgb + texture(uSrc, vUv - t).rgb
         + texture(uSrc, vUv + vec2(t.x, -t.y)).rgb + texture(uSrc, vUv + vec2(-t.x, t.y)).rgb;
  o = vec4(mix(texture(uAdd, vUv).rgb, c * 0.25, uSpread), 1.0);
}`;

/* Rayons : la lumière proche de la source est étirée vers l'extérieur, en deux passes */
const RAYS_FS = `${HEAD}
in vec2 vUv;
out vec4 o;
uniform sampler2D uSrc;
uniform float uAspect;
uniform vec4 uFrom;   // source (uv), portée², longueur
uniform float uFirst;
void main() {
  vec2 d = (uFrom.xy - vUv) * uFrom.w / 12.0;
  vec2 p = vUv;
  vec3 c = vec3(0.0);
  float w = 1.0, n = 0.0;
  for (int i = 0; i < 12; i++) {
    vec3 s = textureLod(uSrc, p, 0.0).rgb;
    if (uFirst > 0.5) {
      vec2 q = (p - uFrom.xy) * vec2(uAspect, 1.0);
      s = min(s, vec3(4.0)) * exp(-dot(q, q) / uFrom.z);
    }
    c += s * w;
    n += w;
    w *= 0.93;
    p += d;
  }
  o = vec4(c / n, 1.0);
}`;

const FINAL_FS = `${HEAD}
in vec2 vUv;
out vec4 o;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform sampler2D uRays;
uniform vec3 uMix;    // exposition, bloom, rayons
uniform vec3 uVig;    // centre et force du vignettage
uniform vec4 uVeil;   // zone de texte : x0, y0, x1, y1. Seul ce qui brille trop pour lire y est retenu
uniform vec3 uVeilK;  // douceur en x et en y, force : la lumière y plafonne vers 1 / force
uniform float uTime;
vec3 aces(vec3 x) {
  const mat3 A = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
  const mat3 B = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
  x = A * x;
  x = (x * (x + 0.0245786) - 0.000090537) / (x * (0.983729 * x + 0.4329510) + 0.238081);
  return clamp(B * x, 0.0, 1.0);
}
float h12(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
void main() {
  const vec3 Y = vec3(0.2126, 0.7152, 0.0722);
  vec3 c = texture(uScene, vUv).rgb, wide = texture(uBloom, vUv).rgb;
  c = mix(c, wide, uMix.y);
  c += texture(uRays, vUv).rgb * uMix.z;
  c = max(mix(vec3(dot(c, Y)), c, 1.16), 0.0) * uMix.x;
  vec2 vg = (vUv - uVig.xy) * vec2(1.0, 0.9);
  c *= 1.0 - uVig.z * smoothstep(0.16, 0.85, dot(vg, vg) * 1.9);
  vec2 a = smoothstep(uVeil.xy - uVeilK.xy, uVeil.xy + uVeilK.xy, vUv);
  vec2 b = 1.0 - smoothstep(uVeil.zw - uVeilK.xy, uVeil.zw + uVeilK.xy, vUv);
  // Le voile assombrit un peu, puis retient ce qui brille encore trop. Il suit la lumière moyenne du
  // voisinage : les détails et les étoiles gardent leur éclat
  float zone = a.x * a.y * b.x * b.y, dim = 1.0 - 0.45 * zone * uVeilK.z / (uVeilK.z + 1.0);
  float held = uVeilK.z * zone * dim * dot(mix(wide * uMix.x, c, 0.25), Y) + 0.001;
  c *= dim * (1.0 - exp(-held)) / held;
  c = aces(c);
  vec3 r1 = sqrt(c), r2 = sqrt(r1), r3 = sqrt(r2);
  c = max(0.662002687 * r1 + 0.684122060 * r2 - 0.323583601 * r3 - 0.0225411470 * c, 0.0);
  float g = h12(gl_FragCoord.xy + fract(uTime) * 311.0) - 0.5;
  c += g * (1.2 + 2.2 * (1.0 - c)) / 255.0;
  o = vec4(c, 1.0);
}`;

/** Réglages neutres ; chaque scène ne précise que ce qui change */
export const GRADE = {
  exposure: 1.25,
  bloom: 0.16,
  rays: 0, // force ; 0 : passe sautée
  from: [0.5, 0.5, 0.09, 0.08], // source des rayons (uv), portée², longueur
  vignette: [0.5, 0.5, 0.6],
  veil: [0, 0, 1, 1],
  veilK: [0.1, 0.1, 0]
};

/** Passe d'un étalonnage à l'autre pendant un voyage */
export function mixGrade(a, b, k) {
  const out = {};
  for (const key of Object.keys(GRADE)) {
    out[key] = Array.isArray(a[key]) ? a[key].map((v, i) => v + (b[key][i] - v) * k) : a[key] + (b[key] - a[key]) * k;
  }
  return out;
}

export function postPrograms() {
  return {
    down: makeProgram('down', VS_FULL, DOWN_FS),
    up: makeProgram('up', VS_FULL, UP_FS),
    rays: makeProgram('rays', VS_FULL, RAYS_FS),
    final: makeProgram('final', VS_FULL, FINAL_FS)
  };
}

/** Chaîne de finition pour une taille d'image donnée */
export function makePost(P, w, h, levels, withRays) {
  const down = [];
  const up = [];
  for (let i = 1; i <= levels; i++) down.push(makeTarget(w / 2 ** i, h / 2 ** i, HDR));
  for (let i = 0; i < levels - 1; i++) up.push(makeTarget(down[i].w, down[i].h, HDR));
  const rays = [0, 1].map(() => makeTarget(withRays ? w / 4 : 2, withRays ? h / 4 : 2, HDR));

  return {
    /** Développe l'image `source` et l'affiche (out = null : à l'écran) */
    run(source, grade, time, out = null) {
      gl.disable(gl.BLEND);
      use(P.down);
      down.forEach((d, i) => {
        const src = i ? down[i - 1] : source;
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
      const lit = withRays && grade.rays > 0.001;
      if (lit) {
        use(P.rays);
        u1('uAspect', w / h);
        const [x, y, reach, len] = grade.from;
        [[down[1], len, 1], [rays[0], 0.7, 0]].forEach(([src, l, first], i) => {
          target(rays[i]);
          tex(0, 'uSrc', src.tex);
          u4('uFrom', x, y, reach, l);
          u1('uFirst', first);
          drawQuad();
        });
      }
      target(out);
      use(P.final);
      tex(0, 'uScene', source.tex);
      tex(1, 'uBloom', up[0].tex);
      tex(2, 'uRays', rays[1].tex);
      u3('uMix', grade.exposure, grade.bloom, lit ? grade.rays : 0);
      u3('uVig', ...grade.vignette);
      u4('uVeil', ...grade.veil);
      u3('uVeilK', ...grade.veilK);
      u1('uTime', time);
      drawQuad();
    },
    free() {
      [...down, ...up, ...rays].forEach(free);
    }
  };
}
