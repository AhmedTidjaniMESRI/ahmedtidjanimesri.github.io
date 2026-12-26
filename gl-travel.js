/**
 * Le voyage d'un lieu à l'autre : la caméra plonge vers l'étoile choisie, la lumière s'étire
 * et se décompose, puis le nouveau monde sort du tunnel. Au retour, elle recule depuis l'étoile.
 */

import { HEAD, VS_FULL, makeProgram, target, use, tex, drawQuad, smooth, ui, u1, u2, u3, u4 } from './gl-core.js';

export const DIVE = 0.46; // secondes jusqu'à l'arrivée (le contenu de la page apparaît)
export const EMERGE = 1.0; // sortie du tunnel, pendant que l'on commence à lire

const TRIP_FS = `${HEAD}
in vec2 vUv;
out vec4 o;
uniform sampler2D uA;
uniform sampler2D uB;
uniform sampler3D uNoise;
uniform vec2 uFocus;    // point vers lequel on plonge
uniform float uAspect;
uniform vec4 uLook;     // échelle de A et de B, présence de A et de B
uniform vec4 uRush;     // longueur des traînées de lumière, force du tunnel, avance, éclat
uniform int uTaps;      // lectures par pixel : plus la traînée est longue, plus il en faut
uniform vec3 uTint;
float h12(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
// Étoiles étirées : cases en (angle, logarithme de la distance), qui filent vers les bords
vec3 streaks(float a, float r, float cells, float seed) {
  float x = a * cells, i = floor(x);
  float h = h12(vec2(i, seed)), g = h12(vec2(i + 41.0, seed + 7.0));
  float y = log(r + 0.012) * (0.55 + 0.5 * g) - uRush.z * (0.55 + 0.9 * h) + h * 9.0;
  float j = floor(y), f = y - j;
  float on = step(0.52, h12(vec2(i * 1.7 + j * 13.0, seed + 3.0)));
  float tail = pow(f, 3.0) * smoothstep(1.0, 0.94, f);
  float side = (fract(x) - 0.5) * r * TAU / cells;
  float thin = 0.0007 + 0.0016 * r * (0.4 + h);
  vec3 c = mix(vec3(1.0), uTint * 1.8, 0.25 + 0.75 * g);
  return c * on * tail * exp(-side * side / (thin * thin)) * (0.35 + 1.5 * h * h);
}
void main() {
  vec2 d = vUv - uFocus, q = d * vec2(uAspect, 1.0);
  float r = length(q), j = h12(gl_FragCoord.xy);
  vec3 a = vec3(0.0), b = vec3(0.0), n = vec3(0.0);
  for (int i = 0; i < uTaps; i++) {
    float k = (float(i) + j) / float(uTaps);
    float s = 1.0 - uRush.x * k;
    // Chaque couleur occupe une partie différente de la traînée : la lumière se décompose
    vec3 w = max(vec3(1.0 - abs(k - 0.18) * 1.7, 1.0 - abs(k - 0.50) * 1.7, 1.0 - abs(k - 0.82) * 1.7), 0.0);
    if (uLook.z > 0.0) a += textureLod(uA, uFocus + d * s * uLook.x, 0.0).rgb * w;
    if (uLook.w > 0.0) b += textureLod(uB, uFocus + d * s * uLook.y, 0.0).rgb * w;
    n += w;
  }
  // Le nouveau monde s'ouvre depuis le point visé
  float open = smoothstep(0.0, 1.0, uLook.w * 2.6 - r * 1.5);
  vec3 col = a / n * uLook.z * (1.0 - open) + b / n * open;
  if (uRush.y > 0.001) {
    float an = atan(q.y, q.x) / TAU + 0.5;
    vec3 t = streaks(an, r, 210.0, 1.0) + streaks(an, r, 130.0, 5.0) * 1.2 + streaks(an, r, 340.0, 9.0) * 0.7;
    // Parois du tunnel : nappes de gaz étirées par la vitesse, striées de filaments
    vec2 c = vec2(cos(an * TAU), sin(an * TAU));
    float y = log(r + 0.06);
    float soft = textureLod(uNoise, vec3(c * 0.42, y * 0.13 - uRush.z * 0.050), 0.0).r;
    float fine = textureLod(uNoise, vec3(c * 1.9 + 0.3, y * 0.17 - uRush.z * 0.075), 0.0).r;
    float hair = textureLod(uNoise, vec3(c * 5.3 + 0.7, y * 0.20 - uRush.z * 0.100), 0.0).a;
    float gas = smoothstep(0.40, 0.86, soft * 0.62 + fine * 0.38) * (0.30 + 1.1 * hair * hair);
    vec3 deep = uTint * uTint;
    t += (mix(deep, uTint, fine) * gas * 1.05 + mix(uTint, vec3(1.0), 0.35) * gas * gas * gas * 1.4) * smoothstep(0.02, 0.60, r);
    vec3 shift = mix(vec3(0.82, 0.98, 1.30), vec3(1.18, 0.94, 0.80), smoothstep(0.1, 1.0, r));
    col += t * shift * uRush.y * smoothstep(0.015, 0.22, r) * 1.15;
  }
  col += uRush.w * (vec3(1.0) * 0.0048 / (r * r + 0.0009) + mix(uTint, vec3(1.0), 0.35) * exp(-r * 7.0) * 1.1 + uTint * exp(-r * 2.4) * 0.35);
  o = vec4(min(col, vec3(60.0)), 1.0);
}`;

export const tripProgram = () => makeProgram('voyage', VS_FULL, TRIP_FS);

/** Allure de l'image à cet instant. t : depuis le départ, out : depuis la sortie du tunnel (secondes) */
export function tripLook({ t, out, back }) {
  const p = Math.min(1, t / DIVE);
  const e = Math.min(1, out / EMERGE);
  const rest = 1 - e;
  const tunnel = smooth(0.15, 0.9, p) * (1 - smooth(0.05, 0.62, e));
  return {
    zoomA: back ? 1 + 0.8 * p * p : Math.exp(-2.7 * p * p * p),
    zoomB: back ? 1 - 0.74 * rest ** 3.2 : 1 + 1.15 * rest ** 3.2,
    showA: 1 - smooth(0.55, 1, p),
    showB: out > 0 ? smooth(0, 0.62, e) : 0,
    blur: 0.72 * p ** 2.2 * rest ** 2.6,
    tunnel,
    speed: (back ? -1 : 1) * (0.5 + 4.2 * tunnel),
    flash: 0.55 * smooth(0.55, 1, p) * (1 - smooth(0, 0.45, e)),
    grade: smooth(0, 0.7, e),
    light: 1,
    page: back ? smooth(0.28, 0.8, e) : 1 - smooth(0.2, 0.72, p) // opacité de la page d'accueil
  };
}

/** À cette vitesse, l'image est trop étirée pour que sa finesse se voie : on la calcule en petit */
export const isFast = (look) => look.blur > 0.035 || look.tunnel > 0.02;

export function drawTrip(P, { a, b, out, noise, focus, aspect, tint, run }, look) {
  target(out);
  use(P);
  tex(0, 'uA', a.tex);
  tex(1, 'uB', b.tex);
  tex(2, 'uNoise', noise.tex, 0x806f); // TEXTURE_3D
  u2('uFocus', ...focus);
  u1('uAspect', aspect);
  u4('uLook', look.zoomA, look.zoomB, look.showA, look.showB);
  u4('uRush', look.blur, look.tunnel, run, look.flash);
  ui('uTaps', Math.round(4 + 18 * Math.min(1, look.blur / 0.4)));
  u3('uTint', ...tint);
  drawQuad();
}
