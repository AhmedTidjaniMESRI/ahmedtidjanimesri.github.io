/**
 * Shaders de la galaxie (GLSL ES 3.00), utilisés par galaxy-gl.js.
 *
 * Deux familles :
 *  - les cuissons (DEEP, GALAXY, BULGE, NEB, BEND), chères mais calculées une seule fois ou par
 *    petites tuiles étalées dans le temps ;
 *  - les passes de chaque image (COMP, STAR, PLASMA), légères. La finition est dans gl-post.js.
 *
 * Unités : 1 = la hauteur de l'écran, origine au centre de la photo, qui est le cœur de la galaxie.
 * Dans le disque, 1 = le rayon de la galaxie.
 */

import { HEAD, HASH, SOFT } from './gl-core.js';

/* Géométrie : la galaxie est un disque incliné, vu en perspective */
const GEO = `
uniform float uAspect;
uniform vec3 uCore;  // centre (uv) et rayon de la photo (hauteurs d'écran)
uniform vec4 uTilt;  // cos, sin de l'orientation ; cos, sin de l'inclinaison
uniform float uGR;   // rayon de la galaxie, en hauteurs d'écran
uniform vec4 uBox;   // zone couverte par l'image de la galaxie (centre, taille), bords cachés compris
const float DIST = 2.6;
vec3 axX() { return vec3(uTilt.x, uTilt.y, 0.0); }
vec3 axY() { return vec3(-uTilt.y * uTilt.z, uTilt.x * uTilt.z, uTilt.w); }
vec3 axZ() { return vec3(uTilt.y * uTilt.w, -uTilt.x * uTilt.w, uTilt.z); }
vec2 toS(vec2 uv) { return (uv - uCore.xy) * vec2(uAspect, 1.0); }
vec2 toUv(vec2 s) { return uCore.xy + s / vec2(uAspect, 1.0); }
vec2 toBox(vec2 s) { return (s - uBox.xy) / uBox.zw + 0.5; }
// Point du disque, à l'altitude Z, vu à travers le pixel s
vec2 onDisc(vec2 s, float Z) {
  vec3 n = axZ();
  float t = (Z * uGR + DIST * n.z) / max(dot(s, n.xy) + DIST * n.z, 0.12);
  vec3 p = vec3(s * t, DIST * (t - 1.0));
  return vec2(dot(p, axX()), dot(p, axY())) / uGR;
}
vec3 inSpace(vec3 q) { return (q.x * axX() + q.y * axY() + q.z * axZ()) * uGR; }
vec2 rot(vec2 p, float a) { float c = cos(a), s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }
`;

/* --------------------------------------------------------------------------
   Cuisson 1 : ciel profond (lueur du fond, galaxies lointaines) ; étoiles dans l'alpha
   -------------------------------------------------------------------------- */
export const DEEP_FS = `${HEAD}${GEO}${HASH}
in vec2 vUv;
out vec4 o;
uniform sampler3D uNoise;
uniform vec2 uRes;
uniform float uPR;
float stars(vec2 px, float cell, float keep, float gain, int seed) {
  vec2 g = px / cell;
  ivec2 i = ivec2(floor(g));
  vec3 h = hash3(ivec3(i, seed));
  if (h.z > keep) return 0.0;
  vec3 k = hash3(ivec3(i, seed + 91));
  vec2 d = (fract(g) - (0.2 + 0.6 * h.xy)) * cell;
  float mag = pow(k.x, 7.0);
  float s = mix(0.55, 1.05, mag) * max(uPR, 0.8);
  float e = dot(d, d);
  return gain * (0.10 + mag) * (exp(-e / (2.0 * s * s)) + 0.02 * mag / (1.0 + e / (s * s)));
}
// Galaxies lointaines : quelques pixels chacune, comme dans un champ profond
vec3 farGalaxies(vec2 px, float cell, float keep, float size, int seed) {
  vec2 g = px / cell;
  ivec2 i = ivec2(floor(g));
  vec3 h = hash3(ivec3(i, seed));
  if (h.z > keep) return vec3(0.0);
  vec3 k = hash3(ivec3(i, seed + 7));
  vec3 m = hash3(ivec3(i, seed + 13));
  vec2 d = rot((fract(g) - (0.3 + 0.4 * h.xy)) * cell, k.x * PI);
  float R = size * (0.45 + 1.1 * pow(k.y, 3.0)) * uPR;
  d.y /= mix(0.22, 1.0, k.z);
  float r = length(d) / R;
  if (r > 5.0) return vec3(0.0);
  float arms = 1.0 + 0.55 * cos(2.0 * atan(d.y, d.x) - 4.5 * log(r + 0.2)) * smoothstep(0.3, 1.0, r) * step(0.5, m.x);
  float I = 0.55 * exp(-r * 1.9) * arms + 0.9 * exp(-r * r * 9.0);
  vec3 tint = mix(vec3(1.0, 0.58, 0.32), vec3(0.62, 0.76, 1.0), smoothstep(0.35, 0.9, m.y));
  return tint * I * (0.05 + 0.20 * m.z * m.z);
}
void main() {
  vec2 s = toS(vUv);
  vec2 px = vUv * uRes;
  float a = textureLod(uNoise, vec3(s * 0.33 + 0.2, 0.15), 0.0).r;
  float b = textureLod(uNoise, vec3(s * 0.71 + a * 0.35, 0.55), 0.0).r;
  float c = textureLod(uNoise, vec3(s * 1.9 + b * 0.25, 0.80), 0.0).g;
  float mist = smoothstep(0.38, 0.92, a * 0.6 + b * 0.5);
  vec3 col = vec3(0.0020, 0.0036, 0.0092);
  float veins = textureLod(uNoise, vec3(s * 4.3 + c * 0.22, 0.37), 0.0).g;
  col += mist * mix(vec3(0.0045, 0.0165, 0.0400), vec3(0.0210, 0.0090, 0.0360), smoothstep(0.38, 0.66, b)) * (0.25 + 0.9 * c + 2.0 * c * veins) * 1.40;
  col += farGalaxies(px, 92.0 * uPR, 0.30, 3.2, 41) + farGalaxies(px + 37.0, 210.0 * uPR, 0.42, 7.5, 57);
  float dens = 0.45 + mist;
  float st = stars(px, 6.0 * uPR, 0.22 * dens, 0.13, 3)
           + stars(px, 17.0 * uPR, 0.32 * dens, 0.36, 11)
           + stars(px, 61.0 * uPR, 0.28, 1.3, 29);
  o = vec4(col, st);
}`;

/* --------------------------------------------------------------------------
   Cuisson 2, continue : la galaxie. Le rayon de chaque pixel traverse le disque en volume ;
   les étoiles éclairent, la poussière absorbe (le bleu plus que le rouge).
   Sortie : lumière, et transparence de la poussière dans l'alpha.
   -------------------------------------------------------------------------- */
const DISC = `
uniform sampler3D uNoise;
const float WIND = 2.75;    // enroulement des bras (1 / tangente de l'angle d'ouverture)
const float SINP = 0.342;
vec4 N(vec3 p, float lod) { return textureLod(uNoise, p, lod); }
// Distance signée au bras le plus proche (> 0 : bord intérieur, côté poussière), et bras secondaires
vec3 armDist(vec2 q, float R, float wob) {
  float psi = atan(q.y, q.x) - WIND * log(R / 0.1) + wob;
  float k = PI * R * SINP;
  return vec3((fract(psi / PI + 0.5) - 0.5) * k, (fract(psi / PI) - 0.5) * k, psi);
}
float wobble(vec2 q, float R) {
  vec3 b = N(vec3(q * 0.62 + 0.3, 0.21), 0.0).rgb - 0.5;
  return (b.r * 1.9 + b.b * 0.9) * smoothstep(0.06, 0.45, R);
}
float armLight(vec3 d, float R) {
  float wo = 0.030 + 0.070 * R, wi = 0.015 + 0.016 * R;
  float a = exp(-pow(d.x / (d.x < 0.0 ? wo : wi), 2.0));
  float b = exp(-pow(d.y / (d.y < 0.0 ? wo * 0.75 : wi), 2.0)) * 0.42 * smoothstep(0.26, 0.55, R);
  return max(a, b) * smoothstep(0.09, 0.24, R);
}
`;

export const GALAXY_FS = `${HEAD}${GEO}${HASH}${DISC}
in vec2 vUv;
out vec4 o;
uniform vec2 uRes;
uniform float uPhase; // rotation de cet état
uniform int uSteps;
uniform int uSamples;
const float ZM = 0.12;
const float KD = 74.0;

void layer(vec2 q, float Z, float pix, out vec3 em, out float dust) {
  em = vec3(0.0);
  dust = 0.0;
  float R = length(q) + 1e-4;
  if (R > 1.25) return;
  float wob = wobble(q, R);
  float edge = 1.0 - smoothstep(0.74, 1.14, R + wob * 0.10);
  if (edge <= 0.0) return;

  // Gaz à cinq échelles. La rotation différentielle l'a étiré : les grandes structures,
  // plus anciennes, sont plus enroulées que les petites.
  float s0 = 1.0 / (R + 0.13);
  vec4 a = N(vec3(rot(q, 0.92 * s0) * 1.45, Z * 1.7 + 0.10), log2(pix * 1.45));
  vec4 b = N(vec3(rot(q, 0.66 * s0) * 3.60 + 0.37, Z * 4.5 + 0.35), log2(pix * 3.6));
  vec4 c = N(vec3(rot(q, 0.58 * s0) * 8.70 + 0.71, Z * 10.0 + 0.62), log2(pix * 8.7));
  vec4 d = N(vec3(rot(q, 0.48 * s0) * 21.0 + 0.13, Z * 24.0 + 0.87), log2(pix * 21.0) - 0.4);
  vec4 f = N(vec3(rot(q, 0.42 * s0) * 47.0 + 0.53, Z * 50.0 + 0.29), log2(pix * 47.0) - 0.6);
  float soft = a.r * 0.40 + b.r * 0.28 + c.r * 0.19 + d.r * 0.13;
  float fil = a.g * 0.18 + b.g * 0.25 + c.g * 0.26 + d.g * 0.20 + f.g * 0.13;

  vec3 ad = armDist(q, R, wob + (a.r - 0.5) * 0.55 + (b.r - 0.5) * 0.22);
  float arm = armLight(ad, R);
  float clump = smoothstep(0.30, 0.72, a.r * 0.55 + b.r * 0.45);
  float knit = smoothstep(0.16, 0.60, c.g * 0.42 + d.g * 0.34 + f.g * 0.24);
  float fine = 0.24 + 1.7 * smoothstep(0.34, 0.74, c.r * 0.48 + d.r * 0.32 + f.r * 0.20);
  fine *= (0.40 + 0.8 * d.a + 0.5 * f.a) * (0.38 + 2.1 * knit);

  // Vieilles étoiles : disque épais et doré. Jeunes étoiles : disque mince, bleu, dans les bras.
  float oz = 1.0 / cosh(Z / 0.040);
  oz = oz * oz / 0.080;
  float yz = exp(-Z * Z / (0.0072 * 0.0072)) / 0.01276;
  vec3 old = mix(vec3(1.0, 0.64, 0.33), vec3(0.80, 0.74, 0.78), smoothstep(0.10, 0.55, R));
  em = old * (0.92 * exp(-R / 0.120) + 0.050 * exp(-R / 0.42)) * (0.35 + 1.25 * soft) * (0.72 + 0.75 * fil) * oz;
  vec3 yc = mix(vec3(0.56, 0.74, 1.0), vec3(0.20, 0.46, 1.0), smoothstep(0.12, 0.70, R));
  float y = arm * (0.52 + 1.45 * clump) * fine * exp(-R / 0.92)
          + (0.030 + 0.110 * clump * fine) * exp(-R / 0.58);
  em += yc * y * yz * 1.15;
  // Hydrogène ionisé : de longs filaments roses le long des bras
  float ha = arm * smoothstep(0.40, 0.86, b.g * 0.35 + c.g * 0.40 + f.g * 0.25) * smoothstep(0.62, 0.36, a.b);
  em += vec3(1.0, 0.18, 0.36) * ha * yz * 0.85 * exp(-R / 0.95);
  em *= edge;

  // Poussière : bande étroite au bord intérieur des bras, éperons, et toile de filaments
  float lane = exp(-pow((ad.x - 0.016 - 0.020 * R) / (0.0085 + 0.012 * R), 2.0));
  float lane2 = exp(-pow((ad.y - 0.016) / 0.014, 2.0)) * 0.45 * smoothstep(0.26, 0.5, R);
  float near = exp(-pow(ad.x / (0.060 + 0.090 * R), 2.0));
  float web = smoothstep(0.27, 0.62, fil);
  float in0 = smoothstep(0.035, 0.12, R);
  dust = (lane + lane2) * (0.20 + 1.9 * smoothstep(0.16, 0.58, fil)) * smoothstep(0.08, 0.20, R)
       + web * web * (0.30 + 1.25 * near + 0.70 * smoothstep(0.42, 0.20, R)) + 0.035;
  float zc = Z - (b.r - 0.5) * 0.022;
  dust *= exp(-zc * zc / (0.0085 * 0.0085)) * exp(-R / 0.72) * in0 * edge;
}

// Régions roses (hydrogène ionisé) et amas bleus : des points précis, ancrés dans le disque
vec3 knots(vec2 q, float R) {
  vec3 sum = vec3(0.0);
  for (int l = 0; l < 2; l++) {
    float F = l == 0 ? 24.0 : 62.0;
    vec2 g = q * F;
    ivec2 i = ivec2(floor(g));
    for (int k = 0; k < 9; k++) {
      ivec2 c = i + ivec2(k % 3, k / 3) - 1;
      vec3 h = hash3(ivec3(c, 3 + l));
      vec2 p = (vec2(c) + 0.1 + 0.8 * h.xy) / F;
      float Rp = length(p);
      if (Rp < 0.13 || Rp > 0.98) continue;
      vec3 ad = armDist(p, Rp, wobble(p, Rp) + (N(vec3(rot(p, 0.92 / (Rp + 0.13)) * 1.45, 0.10), 0.0).r - 0.5) * 0.55);
      float m = armLight(ad, Rp);
      if (h.z > m * (l == 0 ? 0.62 : 0.55) + 0.012) continue;
      vec3 t = hash3(ivec3(c, 23 + l));
      vec2 d = q - p;
      if (l == 0) {
        float rad = 0.0024 + 0.0105 * t.x * t.x * t.x;
        float n = N(vec3(d * 30.0 + t.xy, t.z), 0.0).r;
        float e = length(d) / rad * (0.55 + 0.9 * n);
        vec3 hue = mix(vec3(1.0, 0.16, 0.30), vec3(1.0, 0.36, 0.52), t.y);
        sum += (hue * pow(1.0 + e * e, -1.7) * 1.5 + vec3(1.0, 0.82, 0.88) * exp(-e * e * 5.0) * 1.3) * (0.35 + 0.9 * t.y);
      } else {
        float rad = 0.0011 + 0.0016 * t.x * t.x;
        float e = length(d) / rad;
        sum += mix(vec3(0.55, 0.74, 1.0), vec3(1.0, 0.95, 0.88), t.y * t.y) * pow(1.0 + e * e, -2.0) * (0.25 + 2.6 * pow(t.z, 5.0));
      }
    }
  }
  return sum * exp(-R / 0.85);
}

void main() {
  vec3 L = vec3(0.0);
  float A = 0.0;
  for (int n = 0; n < uSamples; n++) {
    vec2 off = uSamples == 1 ? vec2(0.0) : (n == 0 ? vec2(-0.25, -0.15) : vec2(0.25, 0.15));
    vec2 s = uBox.xy + (vUv + off / uRes - 0.5) * uBox.zw;
    vec2 q0 = onDisc(s, 0.0);
    // Taille d'un pixel dans le disque, en texels du bruit
    float px = uBox.w / uRes.y;
    vec2 q1 = onDisc(s + vec2(0.0, px), 0.0);
    float pix = max(length(q1 - q0), 0.6 * px / uGR) * float(textureSize(uNoise, 0).x) * 0.72;
    vec3 T = vec3(1.0);
    float slant = 1.0 / max(uTilt.z, 0.3);
    bool half_ = false;
    for (int i = 0; i < uSteps; i++) {
      float u = (float(i) + 0.5) / float(uSteps) * 2.0 - 1.0;
      float Z = sign(u) * pow(abs(u), 2.0) * ZM;
      float dz = max(4.0 * abs(u) * ZM / float(uSteps), ZM / float(uSteps * uSteps));
      if (!half_ && u > 0.0) {
        half_ = true;
        L += T * knots(rot(q0, uPhase), length(q0)) * 0.85;
      }
      vec3 em;
      float dust;
      layer(rot(onDisc(s, Z), uPhase), Z, pix, em, dust);
      vec3 ex = exp(-dust * dz * KD * slant * vec3(0.70, 1.0, 1.45));
      L += T * em * dz * 0.5 * (1.0 + ex);
      T *= ex;
    }
    A += T.g;
  }
  o = vec4(L, A) / float(uSamples);
}`;

/* --------------------------------------------------------------------------
   Cuisson 3 : le bulbe, sphéroïde de vieilles étoiles. Alpha : part située devant la poussière.
   -------------------------------------------------------------------------- */
export const BULGE_FS = `${HEAD}${GEO}
in vec2 vUv;
out vec4 o;
void main() {
  vec2 s = toS(vUv);
  vec2 e = vec2(dot(s, uTilt.xy), dot(s, vec2(-uTilt.y, uTilt.x)) / 0.83) / uGR;
  float m = length(e);
  float I = 0.80 * exp(-7.2 * (pow(m / 0.17, 0.60) - 1.0));
  vec3 c = mix(vec3(1.0, 0.70, 0.38), vec3(1.0, 0.54, 0.25), smoothstep(0.12, 0.36, m)) * I;
  o = vec4(c, 0.24 + 0.22 * tanh(onDisc(s, 0.0).y / 0.13));
}`;

/* --------------------------------------------------------------------------
   Cuisson 4 : les falaises cosmiques, au premier plan. Des montagnes de poussière rongées par la
   lumière du disque : une peau brillante là où elle frappe, des ombres portées derrière chaque
   relief, une brume bleue qui s'évapore des crêtes, et du gaz autour des quatre étoiles du menu.
   Unité : la demi-hauteur d'écran ; origine : le trou noir.
   -------------------------------------------------------------------------- */
export const NEB_M = 0.03; // marge autour de l'écran, pour la parallaxe
export const NEB_FS = `${HEAD}${GEO}${HASH}
in vec2 vUv;
out vec4 o;
uniform sampler3D uNoise;
uniform vec3 uNav[4];    // position (repère écran) et force
uniform vec3 uNavCol[4];
uniform vec2 uLow;       // creux dans la muraille : elle passe sous la légende de l'étoile la plus basse
uniform int uSteps;
uniform int uShade;
const vec3 EYE = vec3(0.0, 0.0, -2.3);
const vec3 LAMP = vec3(0.0, 0.0, 0.08);
const vec3 EXT = vec3(0.80, 1.0, 1.22);
vec4 N(vec3 p, float lod) { return textureLod(uNoise, p, lod); }
float gB, gL, gR, gW;    // bas, gauche et droite de l'écran, échelle des reliefs
float gP;                // puissance de la lampe : écran en hauteur, la photo est loin de la muraille
float cone(vec3 p, vec3 a, vec3 b, float ra, float rb) {
  vec3 ba = b - a, pa = p - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h) - mix(ra, rb, h);
}
float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * k * 0.25;
}
// Point donné par sa place à l'écran (x : 0 à gauche, 1 à droite) et sa profondeur
vec3 at(float x, float y, float z) { return vec3(mix(gL, gR, x), y, z) * vec3(vec2(1.0 + z / 2.3), 1.0); }
// Hauteur que la roche ne dépasse pas près de la légende la plus basse : ondulée, elle ne coupe rien net
float roof(float x) { return uLow.y - 0.050 - 0.034 * sin(x * 11.0 + 1.0) - 0.016 * sin(x * 27.0); }
// Hauteur de la muraille à l'écran : plus haute vers les bords, une vallée sous la galaxie
float skyline(float x) {
  float L = smoothstep(gL + 1.25 * gW, gL - 0.10, x), R = smoothstep(gR - 1.05 * gW, gR + 0.10, x);
  float h = gB + 0.19 + 0.15 * L + 0.27 * R * R + 0.055 * sin(x * 2.3 + 0.9) + 0.030 * sin(x * 6.1);
  float d = x - uLow.x;
  return mix(h, min(h, roof(x)), exp(-d * d / 0.055));
}
// Forme générale : une muraille en avancées et en creux, une crête lointaine derrière elle, un
// premier plan sombre, et des piliers tournés vers la lumière
float shape(vec3 p) {
  float k = 1.0 / (1.0 + p.z / 2.3), x = p.x * k, w = gW;
  float front = 0.30 + 0.12 * sin(x * 3.1 + 0.4) + 0.07 * sin(x * 7.3 + 2.0);
  float wall = mix(gB + 0.035 + 0.045 * sin(x * 4.3 + 1.0), skyline(x), smoothstep(front - 0.10, front + 0.10, p.z)) - 0.20 * smoothstep(0.62, 0.95, p.z);
  if (p.z > 0.98) {
    float back = skyline(x + 0.4) + 0.045 + 0.055 * sin(x * 3.7 + 4.0) + 0.040 * sin(x * 9.3 + 1.0) + 0.026 * sin(x * 22.0);
    wall = max(wall, mix(gB - 0.2, back, smoothstep(0.98, 1.20, p.z)));
  }
  float d = (p.y * k - wall) * 0.80 / k;
  d = smin(d, cone(p, at(1.010, gB - 0.10, -0.02), at(0.935, gB + 0.62, 0.06), 0.27 * w, 0.055 * w), 0.14);
  d = smin(d, cone(p, at(0.872, gB - 0.05, 0.30), at(0.846, gB + 0.36, 0.30), 0.13 * w, 0.034 * w), 0.10);
  d = smin(d, cone(p, at(0.700, gB - 0.05, 0.20), at(0.682, gB + 0.27, 0.22), 0.11 * w, 0.030 * w), 0.10);
  d = smin(d, cone(p, at(0.488, gB - 0.05, 0.34), at(0.512, gB + 0.30, 0.32), 0.12 * w, 0.030 * w), 0.10);
  d = smin(d, cone(p, at(0.262, gB - 0.05, 0.22), at(0.296, gB + 0.31, 0.24), 0.13 * w, 0.032 * w), 0.10);
  d = smin(d, cone(p, at(-0.010, gB - 0.10, -0.02), at(0.062, gB + 0.55, 0.06), 0.25 * w, 0.050 * w), 0.14);
  float dx = x - uLow.x; // aucun pilier ne monte non plus devant cette légende
  return -smin(-d, (roof(x) + 5.0 * dx * dx - p.y * k) * 1.6, 0.08);
}
// Relief : la lumière étire la matière, les creux se forment entre des nervures.
// bulk : les grandes formes, qui suffisent pour les ombres ; dust y ajoute les détails près de la surface
vec3 bW;
vec4 bC;
float bulk(vec3 p, float lod) {
  float d = shape(p);
  if (d > 0.22) return d - 0.11;
  vec3 away = normalize(p - LAMP);
  vec3 q = p - away * dot(p, away) * 0.58;
  vec4 a = N(q * 0.80 + 0.13, lod);
  bW = q + (a.rgb - 0.5) * 0.15;
  vec4 b = N(bW * 2.05 + 0.41, lod + 1.0);
  bC = N(bW * 5.3 + b.r * 0.24, lod + 2.2);
  return d + (a.r - 0.5) * 0.19 + (0.52 - b.r) * 0.115 + (0.44 - b.g) * 0.085 + (0.48 - bC.g) * 0.062;
}
float dust(vec3 p, float lod, out float fine) {
  float d = bulk(p, lod);
  fine = 0.0;
  if (d > 0.085) return d;
#ifdef ROUGH
  fine = bC.g;
  return d;
#endif
  vec4 e = N(bW * 13.0 + bC.r * 0.30, lod + 3.4);
  vec4 g = N(bW * 30.0 + e.r * 0.30, lod + 4.5);
  fine = bC.g * 0.42 + e.g * 0.35 + g.g * 0.23;
  return d + (0.48 - e.g) * 0.033 + (0.48 - g.g) * 0.016;
}
float thick(float d) { return smoothstep(0.016, -0.060, d); }
// Lumière du disque qui parvient en p
float lit(vec3 p, float jit) {
  vec3 l = LAMP - p;
  float far = length(l), s = 0.0, t = 0.012 + 0.006 * jit;
  l /= far;
  for (int i = 0; i < uShade; i++) {
    float d = bulk(p + l * t, 1.3);
    float st = clamp(d * 0.8, 0.015, 0.14);
    s += thick(d) * st;
    t += st;
    if (t > far || s > 0.24 || d > 0.20) break;
  }
  return exp(-s * 21.0);
}
// Part d'une peau mince (centre c, épaisseur w) traversée entre deux points du rayon
float erf(float x) { float y = x * x; return sign(x) * sqrt(1.0 - exp(-y * (1.2732 + 0.147 * y) / (1.0 + 0.147 * y))); }
float shell(float a, float b, float c, float w) {
  a = (a - c) / w;
  b = (b - c) / w;
  return abs(b - a) < 0.02 ? exp(-a * a) : 0.8862 * (erf(b) - erf(a)) / (b - a);
}
void main() {
  vec2 s = toS(vUv * (1.0 + 2.0 * NEB_M) - NEB_M) * 2.0;
  gB = -2.0 * uCore.y;
  gL = -2.0 * uCore.x * uAspect;
  gR = 2.0 * (1.0 - uCore.x) * uAspect;
  gW = clamp((gR - gL) / 3.55, 0.42, 1.15);
  gP = 0.34 * (1.0 + 1.3 * smoothstep(1.30, 1.65, -gB));
  vec3 dir = normalize(vec3(s, 0.0) - EYE), L = vec3(0.0), T = vec3(1.0);
  float jit = hash3(ivec3(gl_FragCoord.xy, 5)).x, t = 1.75 / dir.z, end = 3.75 / dir.z, was = 1.0, from = t;
  float stride = s.y > gB + 0.95 ? 0.11 : 0.042; // rien que du gaz plus haut : on y va à grands pas
  for (int i = 0; i < uSteps; i++) {
    vec3 p = EYE + dir * t;
    float fine, sd = dust(p, 0.0, fine);
#ifndef ROUGH
    if (was > 0.02 && sd < 0.004) {
      // Entrée dans un relief après un grand pas : on retrouve l'endroit exact de la surface
      for (int k = 0; k < 3; k++) {
        float m = mix(from, t, clamp((was - 0.005) / (was - sd), 0.1, 0.9));
        float g, sm = dust(EYE + dir * m, 0.0, g);
        if (sm > 0.005) { from = m; was = sm; }
        else { t = m; sd = sm; fine = g; }
      }
      p = EYE + dir * t;
    }
#endif
    float dt = min(clamp(abs(sd - 0.005) * 0.36, 0.0034, stride), end - t), near = 0.0;
    for (int k = 0; k < 4; k++) {
      vec3 dn = vec3(uNav[k].xy * 2.0, 0.10) - p;
      near += exp(-dot(dn, dn) / 0.050) * uNav[k].z;
    }
    if (near > 0.01) dt = min(dt, 0.026);
    if (dt <= 0.0) break;
    vec3 l = LAMP - p;
    float far2 = dot(l, l), power = gP / (0.30 + far2);
    vec3 ld = l / sqrt(far2);

    // Halo de couleur autour des étoiles du menu
    vec3 tint = vec3(0.0), glow = vec3(0.0);
    for (int k = 0; k < 4; k++) {
      vec3 dn = vec3(uNav[k].xy * 2.0, 0.10) - p;
      float n2 = dot(dn, dn);
      tint += uNavCol[k] * uNav[k].z * 0.016 / (0.024 + n2);
      glow += mix(uNavCol[k], vec3(0.45, 0.62, 0.95), 0.25) * uNav[k].z * 0.016 / (0.012 + n2) * smoothstep(0.36, 0.08, n2);
    }

    if (min(sd, was) < 0.045) {
      // L'éclairage se mesure là où le rayon traverse la peau, pas au bout du pas
      float seg = t - from, x = was > sd ? clamp((0.005 - sd) / (was - sd), 0.0, 1.0) : 0.0;
      vec3 pl = p - dir * seg * x;
      float sl = mix(sd, was, x), k = lit(pl, jit), f2;
      float face = clamp((dust(pl + ld * 0.014, 0.4, f2) - sl) / 0.014, 0.0, 1.0);
      // Front d'ionisation : une peau mince et brillante. Vue par la tranche, elle s'accumule
      // La lumière meurt en descendant dans le nuage
      float kp = 1.0 / (1.0 + pl.z / 2.3), low = max(skyline(pl.x * kp) - pl.y * kp, 0.0);
      k *= 0.05 + 0.95 * exp(-low / 0.105) * (1.0 - 0.75 * smoothstep(0.26, 0.10, pl.z)) * (1.0 - 0.62 * smoothstep(0.85, 1.10, pl.z));
      float hot = face * k * power * seg;
      float skin = shell(was, sd, 0.003, 0.0075) * hot * (0.30 + 1.4 * fine);
      float mist = shell(was, sd, 0.022, 0.017) * hot;
      L += T * (mix(vec3(1.00, 0.30, 0.075), vec3(1.00, 0.60, 0.30), smoothstep(0.34, 0.80, fine)) * skin * 105.0 + vec3(0.16, 0.50, 0.95) * mist * 12.0);
      float a = 1.0 - exp(-thick(sd) * dt * 60.0);
      float vein = smoothstep(0.32, 0.70, fine);
      vec3 dye = mix(vec3(0.15, 0.036, 0.024), vec3(0.95, 0.36, 0.11), vein);
      vec3 c = dye * k * power * (0.10 + 1.25 * face);
      // Ciel bleuté dans les ombres, lueur des étoiles du menu
      float open = exp(-max(-sd, 0.0) / 0.05);
      c += (0.30 + 0.9 * vein) * open * (vec3(0.0060, 0.0085, 0.0220) * (1.0 + 1.6 * smoothstep(0.85, 1.10, p.z)) + tint * 0.060);
      vec3 ab = 1.0 - pow(vec3(max(1.0 - a, 1e-4)), EXT);
      L += T * ab * c;
      T *= 1.0 - ab;
      if (T.g < 0.012) break;
    }

    // Brume : elle s'évapore des crêtes, étirée par la lumière ; et gaz coloré des étoiles du menu
    float steam = exp(-max(sd, 0.0) / 0.075) * step(0.0, sd);
    if (steam > 0.04 || near > 0.02) {
      vec3 pg = p + dir * dt * jit, aw = normalize(pg - LAMP);
      vec3 g = pg - aw * dot(pg, aw) * 0.62;
      vec4 a = N(g * 0.85 + 0.27, 0.0);
      vec4 b = N(g * 2.6 + (a.rgb - 0.5) * 0.50, 0.0);
      vec4 h = N(g * 7.3 + b.rgb * 0.40, 0.6);
      float fil = b.g * 0.42 + h.g * 0.58;
      float m1 = steam * smoothstep(0.30, 0.72, a.r * 0.5 + b.r * 0.5) * (0.15 + 1.9 * fil * fil);
      float m2 = near * pow(smoothstep(0.24, 0.72, fil), 1.6) * smoothstep(0.34, 0.62, b.r * 0.6 + a.r * 0.4);
      vec3 cg = mix(vec3(0.05, 0.20, 0.62), vec3(0.16, 0.50, 0.80), smoothstep(0.38, 0.66, b.r));
      L += T * (cg * m1 * 0.88 / (0.30 + far2) + glow * m2 * 1.5) * dt;
      T *= exp(-(m1 * 0.7 + m2 * 0.8) * dt * EXT);
    }
    was = sd;
    from = t;
    t += dt;
  }
  o = vec4(L * 1.35, T.g);
}`;

/* --------------------------------------------------------------------------
   À chaque image : assemblage. Lentille gravitationnelle autour de la photo, galaxie qui
   tourne (deux états fondus, chacun replacé dans son plan) et penche avec la souris, bulbe.
   -------------------------------------------------------------------------- */
export const COMP_FS = `${HEAD}${GEO}${SOFT}
in vec2 vUv;
out vec4 o;
uniform sampler2D uDeep;
uniform sampler2D uGalA;
uniform sampler2D uGalB;
uniform sampler2D uBulge;
uniform sampler2D uNeb;
uniform sampler2D uNebRough; // son ébauche, montrée en attendant les détails
uniform vec2 uCam;
uniform vec4 uHover; // étoile du menu survolée : position, force ; détails de la nébuleuse
uniform vec3 uFade;  // fondu A→B, rotation restante de A et de B
uniform vec4 uLean;  // orientation du moment, un peu différente de celle de la cuisson
uniform float uTime;
uniform vec2 uRes;
uniform vec3 uLight; // lumière générale, étoiles, disque de plasma
float h12(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
// Transparence de la poussière par couleur : a^0,75, a, a^1,5 (racines carrées, plus rapides que pow)
vec3 veil(float a) {
  float h = sqrt(max(a, 0.0));
  return vec3(h * sqrt(h), a, a * h);
}
vec4 galaxy(sampler2D t, vec2 q, float a) {
  vec3 p = inSpace(vec3(rot(q, a), 0.0));
  vec2 e = toBox(p.xy * DIST / (DIST + p.z));
  vec2 b = min(e, 1.0 - e);
  return mix(vec4(0.0, 0.0, 0.0, 1.0), texture(t, e), smoothstep(0.0, 0.03, min(b.x, b.y)));
}
// Point du plan de la galaxie vu à travers le pixel s, dans l'orientation du moment
vec2 inPlane(vec2 s) {
  vec3 n = vec3(uLean.y * uLean.w, -uLean.x * uLean.w, uLean.z);
  float t = DIST * n.z / max(dot(s, n.xy) + DIST * n.z, 0.12);
  vec3 p = vec3(s * t, DIST * (t - 1.0));
  return vec2(dot(p.xy, uLean.xy), dot(p, vec3(-uLean.y * uLean.z, uLean.x * uLean.z, uLean.w))) / uGR;
}
void main() {
  vec2 s = toS(vUv);
  float r = length(s) / uCore.z;
  // La masse centrale courbe la lumière qui passe près d'elle
  vec2 sl = s * (1.0 - 0.30 / max(r * r, 0.6));
  vec4 deep = texture(uDeep, toUv(sl));
  vec3 col = deep.rgb;
  if (deep.a > 0.002) {
    float hs = h12(floor(toUv(sl) * uRes / 7.0));
    float tw = 0.78 + 0.34 * sin(uTime * (1.2 + 3.0 * hs) + hs * 40.0);
    col += mix(vec3(1.0, 0.78, 0.60), vec3(0.66, 0.80, 1.0), hs) * deep.a * tw * uLight.y * smoothstep(1.0, 1.5, r);
  }

  vec4 b = texture(uBulge, toUv(sl));
  vec2 q = inPlane(sl);
  if (dot(q, q) < 1.3) {
    vec4 g = mix(galaxy(uGalA, q, uFade.y), galaxy(uGalB, q, uFade.z), uFade.x);
    vec3 T = veil(g.a);
    // Bulbe : la poussière passe devant du côté proche de nous
    col = col * T + b.rgb * (T * (1.0 - b.a) + b.a) + g.rgb;
  } else col += b.rgb;

  // Nébuleuse au premier plan ; son gaz s'illumine autour de l'étoile survolée
  vec2 at = (toUv(s - uCam * 1.5) + NEB_M) / (1.0 + 2.0 * NEB_M);
  vec4 n = texture(uNeb, at);
  if (uHover.w < 1.0) n = mix(soft(uNebRough, at), n, uHover.w);
  vec2 hd = s - uHover.xy;
  float hv = uHover.z * exp(-dot(hd, hd) / 0.022);
  col = col * veil(n.a) + n.rgb * (1.0 + 1.9 * hv);
  o = vec4(min(col * uLight.x, vec3(60.0)), 1.0);
}`;

/* --------------------------------------------------------------------------
   Le trou noir, dont l'ombre est la photo. Unité : le rayon de Schwarzschild.
   BEND, cuit une fois : l'équation de la lumière, u'' = 1,5 u² - u avec u = 1 / r. Pour un rayon qui
   passe à la distance b (en x), sa valeur de u quand il a tourné d'un angle a (en y), puis un
   demi-tour plus loin : c'est là, et seulement là, qu'il peut percer le disque.
   -------------------------------------------------------------------------- */
export const DISC_IN = '2.90'; // bord intérieur du disque
const HOLE = `
const float SHADOW = 2.598;  // rayon apparent de l'ombre
const float REACH = 30.0;
// Plus de précision autour de l'ombre, où tout change très vite
float toCol(float b) {
  return b < SHADOW ? 0.25 * (1.0 - sqrt(1.0 - b / SHADOW)) : 0.25 + 0.75 * sqrt((b - SHADOW) / (REACH - SHADOW));
}
float toB(float x) {
  float k = x < 0.25 ? 1.0 - x / 0.25 : (x - 0.25) / 0.75;
  return x < 0.25 ? SHADOW * (1.0 - k * k) : SHADOW + (REACH - SHADOW) * k * k;
}
`;
export const BEND_FS = `${HEAD}${HOLE}
in vec2 vUv;
out vec4 o;
vec2 slope(vec2 y) { return vec2(y.y, y.x * (1.5 * y.x - 1.0)); }
void main() {
  vec2 y = vec2(0.0, 1.0 / max(toB(vUv.x), 0.02));
  vec2 u = vec2(-0.3);
  for (int k = 0; k < 2; k++) {
    float h = (k == 0 ? vUv.y * PI : PI) / 64.0;
    for (int i = 0; i < 64 && y.x < 1.0; i++) {
      vec2 a = slope(y), b = slope(y + a * h * 0.5), c = slope(y + b * h * 0.5), d = slope(y + c * h);
      y += (a + 2.0 * b + 2.0 * c + d) * h / 6.0;
    }
    u[k] = clamp(y.x, -0.5, 1.0);
    if (y.x < 0.0) break; // reparti vers l'infini
  }
  o = vec4(u, 0.0, 1.0);
}`;

/* À chaque image : le disque de plasma. Il est mince et plat ; c'est la courbure de la lumière qui
   relève son bord arrière au-dessus de l'ombre et dessine le fin anneau autour d'elle. */
export const PLASMA_FS = `${HEAD}${GEO}${HOLE}
in vec2 vUv;
out vec4 o;
uniform sampler2D uBend;
uniform sampler3D uNoise;
uniform vec4 uPlane;  // cos, sin de l'orientation ; cos, sin de l'inclinaison du disque
uniform float uSwirl; // temps
uniform vec2 uRes;
uniform vec2 uGlow;   // lumière, bord extérieur du disque
const float RIN = ${DISC_IN};
// Nappe étirée par la rotation : grandes masses, stries, puis filaments très fins
vec3 sheet(vec2 c, float x, float turn, float seed, float lod) {
  c = rot(c, turn);
  vec4 a = textureLod(uNoise, vec3(c * 0.19 + seed, x * 0.80 + seed), lod);
  vec4 b = textureLod(uNoise, vec3(c * 0.27 + 0.3, x * 2.60 + a.r * 0.22 + seed), lod);
  vec4 d = textureLod(uNoise, vec3(c * 0.50 + 0.7, x * 6.20 + b.r * 0.16 + a.r * 0.10), lod + 1.2);
  return vec3(a.r * 0.55 + b.r * 0.45, b.g, d.g);
}
// Lumière et opacité du disque au point de direction c et de distance 1 / u
vec4 plasma(vec2 c, float u, float lod) {
  float r = 1.0 / max(u, 1e-3);
  float far = smoothstep(uGlow.y, RIN * 1.25, r);
  float edge = smoothstep(RIN, RIN * 1.10, r) * smoothstep(0.0, 0.42, far);
  if (u <= 0.0 || edge <= 0.0) return vec4(0.0);
  float x = log(r / RIN), slow = pow(RIN / r, 1.5), spin = 0.62 * slow;
  // Deux écoulements décalés, en fondu : la nappe tourne sans jamais trop s'enrouler
  const float TURN = 15.0;
  float s1 = fract(uSwirl / TURN), s2 = fract(uSwirl / TURN + 0.5), k = abs(2.0 * s1 - 1.0);
  vec3 n = mix(sheet(c, x, spin * (s1 - 0.5) * TURN, 0.0, lod), sheet(c, x, spin * (s2 - 0.5) * TURN, 0.37, lod), k);
  float lift = 1.0 / sqrt(k * k + (1.0 - k) * (1.0 - k));
  n = 0.5 + (n - vec3(0.5, 0.40, 0.40)) * mix(1.0, lift, 0.8);
  // Onde spirale à deux bras, plus lente que la matière
  vec2 w = rot(c, 0.10 * uSwirl - 2.1 * x);
  float wave = 0.5 + 0.5 * (w.x * w.x - w.y * w.y);
  float body = smoothstep(0.24, 0.72, n.x + 0.13 * (wave - 0.5) + 0.10 * (far - 0.5));
  float wisp = smoothstep(0.34, 0.94, n.y), thread = smoothstep(0.32, 0.95, n.z);
  // Le côté qui vient vers nous est plus vif et plus blanc (effet Doppler, adouci)
  float beam = 1.0 / (1.0 - 0.62 * sqrt(0.5 / (r - 1.0)) * c.x * uPlane.w);
  float heat = pow(RIN / r, 1.9) * beam * beam * beam;
  // Nœuds de plasma en orbite, avec leur traînée : on les voit passer aussi dans l'image courbée
  float knot = 0.0;
  for (int i = 0; i < 3; i++) {
    float f = float(i), rk = RIN * (1.22 + 0.34 * f), dx = (r - rk) / (0.17 + 0.07 * f);
    if (abs(dx) > 2.5) continue;
    vec2 q = rot(c, 0.62 * pow(RIN / rk, 1.5) * uSwirl + 2.3 * f);
    float da = atan(q.y, q.x);
    knot += exp(-dx * dx - (da > 0.0 ? da * da * 90.0 : -da * 2.6)) * (0.8 + 0.4 * sin(uSwirl * 0.9 + f * 2.0));
  }
  float I = heat * edge * (0.05 + 0.50 * body * body + (1.15 * wisp + 0.95 * thread * (0.35 + wisp)) * body + 1.5 * knot);
  float t = heat * (0.30 + 0.45 * body + 0.8 * wisp + 0.5 * thread + 1.2 * knot);
  vec3 dye = mix(vec3(0.62, 0.075, 0.018), vec3(1.0, 0.27, 0.055), smoothstep(0.02, 0.16, t));
  dye = mix(dye, vec3(1.0, 0.52, 0.20), smoothstep(0.12, 0.55, t));
  dye = mix(dye, vec3(1.0, 0.80, 0.56), smoothstep(0.45, 1.5, t));
  dye = mix(dye, vec3(0.92, 0.95, 1.08), smoothstep(1.4, 4.2, t));
  I *= 3.0;
  return vec4(dye * I / (1.0 + 0.085 * I), edge * clamp(0.22 + 0.70 * body + 0.3 * wisp, 0.0, 0.97));
}
void main() {
  vec2 s = toS(vUv);
  float d = length(s), r = d / uCore.z, b = r * SHADOW;
  vec2 e = s / max(d, 1e-5);
  // Le rayon reste dans un plan ; ce plan coupe celui du disque sur une droite, de direction p
  vec3 n = vec3(uPlane.y * uPlane.w, -uPlane.x * uPlane.w, uPlane.z);
  vec2 k = normalize(vec2(dot(n.xy, e), n.z));
  vec3 p = vec3(e * k.y, -k.x);
  vec2 c = vec2(dot(p.xy, uPlane.xy), dot(p, vec3(-uPlane.y * uPlane.z, uPlane.x * uPlane.z, uPlane.w)));
  vec2 u = textureLod(uBend, vec2(toCol(min(b, REACH)), acos(clamp(k.x, -1.0, 1.0)) / PI), 0.0).rg;
  // Image directe, puis celle du dessous du disque, vue par la lumière qui a fait le tour
  float w = (r - 1.0) * uCore.z * uRes.y;
  // Plus l'image est comprimée par la lentille, moins on lui donne de détails
  vec2 lod = clamp(log2(fwidth(u) / max(u, 0.05) * 330.0), 0.0, 6.0);
  vec4 A = plasma(c, u.x, lod.x), B = plasma(-c, u.y, lod.y) * smoothstep(0.5, 5.0, w);
  vec3 col = A.rgb + (1.0 - A.a) * B.rgb;
  float a = 1.0 - (1.0 - A.a) * (1.0 - B.a);
  // Près du trou noir, le gaz est tombé : le fond s'assombrit et le disque se détache
  float clear = 0.975 * exp(-pow(max(r - 1.0, 0.0) / 1.30, 4.0));
  // Dernières orbites de la lumière : une ligne très fine au bord de l'ombre
  float side = 0.60 + 0.40 * dot(e, uPlane.xy);
  col += (1.0 - A.a) * vec3(1.0, 0.86, 0.66) * (4.2 * exp(-w * w / 2.6) + 0.5 * exp(-max(w, 0.0) / (0.010 * uRes.y))) * side * smoothstep(-2.0, 0.0, w);
  a = 1.0 - (1.0 - a) * (1.0 - clear) * smoothstep(-1.5, 0.5, w);
  o = vec4(min(col * uGlow.x, vec3(60.0)), mix(1.0 - smoothstep(-1.5, 0.5, w), a, min(uGlow.x, 1.0)));
}`;

/* --------------------------------------------------------------------------
   À chaque image : étoiles du disque et étoiles proches (points précis, aigrettes à la James-Webb)
   -------------------------------------------------------------------------- */
export const STAR_VS = `${HEAD}${GEO}
layout(location = 0) in vec4 aPos;  // disque : x, y, z, 0 — proche : u, v, profondeur, 1
layout(location = 1) in vec4 aCol;  // couleur, éclat
layout(location = 2) in vec2 aMisc; // phase, taille
uniform sampler2D uGalA;
uniform sampler2D uNeb;
uniform sampler2D uNebRough;
uniform vec4 uLean;
uniform float uNebK;
uniform float uRotNow;
uniform float uRotA;
uniform float uTime;
uniform vec2 uRes;
uniform vec2 uCam;
uniform vec3 uLight;
uniform float uMaxPt;
out vec3 vCol;
flat out float vSize;
flat out float vSpike;
void main() {
  vec2 s;
  float T = 1.0;
  if (aPos.w < 0.5) {
    vec3 q = vec3(rot(aPos.xy, -uRotNow), aPos.z);
    vec3 p = (q.x * vec3(uLean.xy, 0.0) + q.y * vec3(-uLean.y * uLean.z, uLean.x * uLean.z, uLean.w)
            + q.z * vec3(uLean.y * uLean.w, -uLean.x * uLean.w, uLean.z)) * uGR;
    s = p.xy * DIST / (DIST + p.z);
  } else {
    s = toS(aPos.xy) + uCam * aPos.z;
  }
  float r2 = dot(s, s) / (uCore.z * uCore.z);
  if (aPos.w < 0.5) {
    // L'étoile n'apparaît que là où la galaxie brille, et la poussière la voile si elle est derrière
    vec3 p = inSpace(vec3(rot(aPos.xy, -uRotA), aPos.z));
    vec4 g = textureLod(uGalA, toBox(p.xy * DIST / (DIST + p.z)), 0.0);
    T = (aPos.z > 0.0 ? g.a : 1.0) * (0.10 + smoothstep(0.015, 0.22, dot(g.rgb, vec3(0.3, 0.45, 0.25))));
    vec2 at = (toUv(s - uCam * 1.5) + NEB_M) / (1.0 + 2.0 * NEB_M);
    T *= mix(textureLod(uNebRough, at, 0.0).a, textureLod(uNeb, at, 0.0).a, uNebK);
  }
  vec2 uv = toUv(s);
  float tw = 0.84 + 0.16 * sin(uTime * (0.6 + 2.4 * fract(aMisc.x * 7.3)) + aMisc.x * 6.283);
  vSize = min(aMisc.y * uRes.y, uMaxPt);
  vSpike = aPos.w;
  vCol = aCol.rgb * aCol.a * tw * T * uLight.y * (r2 < 1.05 ? 0.0 : 1.0);
  gl_PointSize = vSize;
  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}`;

export const STAR_FS = `${HEAD}
in vec3 vCol;
flat in float vSize;
flat in float vSpike;
out vec4 o;
void main() {
  vec2 d = (gl_PointCoord - 0.5) * vSize;
  float r = length(d);
  float edge = smoothstep(0.5, 0.36, r / vSize);
  float I;
  if (vSpike < 0.5) {
    I = exp(-r * r / 1.5);
  } else {
    // Six aigrettes à 60°, plus une paire horizontale courte : la signature d'un miroir hexagonal
    float R = vSize * 0.5;
    I = 1.0 * exp(-r * r / 3.4) + 0.10 / (1.0 + r * r / 9.0);
    for (int k = 0; k < 3; k++) {
      float a = 1.5707963 + float(k) * 1.0471976;
      vec2 u = vec2(cos(a), sin(a));
      float al = abs(dot(d, u)), ac = abs(dot(d, vec2(-u.y, u.x)));
      I += 0.42 * exp(-ac * ac / 0.9) * exp(-al / (R * 0.20)) + 0.10 * exp(-ac / 1.8) * exp(-al / (R * 0.10));
    }
    I += 0.22 * exp(-d.y * d.y / 0.8) * exp(-abs(d.x) / (R * 0.10));
  }
  o = vec4(vCol * I * edge, 1.0);
}`;
