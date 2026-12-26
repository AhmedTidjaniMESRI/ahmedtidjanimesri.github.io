/**
 * Shaders de la galaxie (GLSL ES 3.00), utilisés par galaxy-gl.js.
 *
 * Deux familles :
 *  - les cuissons (NOISE, DEEP, GALAXY, BULGE, NEB), chères mais calculées une seule fois ou par
 *    petites tuiles étalées dans le temps ;
 *  - les passes de chaque image (COMP, STAR, bloom, rayons, FINAL), légères.
 *
 * Unités : 1 = la hauteur de l'écran, origine au centre de la photo, qui est le cœur de la galaxie.
 * Dans le disque, 1 = le rayon de la galaxie.
 */

const HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler3D;
#define PI 3.14159265359
#define TAU 6.28318530718
`;

export const VS_FULL = `#version 300 es
layout(location = 0) in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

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

/* Hachage entier (PCG) : identique sur toutes les cartes graphiques, contrairement à fract(sin()) */
const HASH = `
uvec3 pcg3(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 hash3(ivec3 p) { return vec3(pcg3(uvec3(p + 32768))) / 4294967295.0; }
`;

/* --------------------------------------------------------------------------
   Cuisson 1 : bruit 3D périodique, une tranche à la fois.
   r = volutes douces, g = filaments (crêtes), b = bourgeonnements, a = grain fin
   -------------------------------------------------------------------------- */
export const NOISE_FS = `${HEAD}${HASH}
in vec2 vUv;
out vec4 o;
uniform float uZ;
float corner(ivec3 c, vec3 f, int per, int seed) {
  ivec3 q = ivec3(mod(vec3(c), float(per)));
  return dot(hash3(q + ivec3(0, seed * 131, seed * 17)) * 2.0 - 1.0, f);
}
float perlin(vec3 p, int per, int seed) {
  ivec3 i = ivec3(floor(p));
  vec3 f = fract(p);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float r = 0.0;
  for (int k = 0; k < 8; k++) {
    ivec3 c = ivec3(k & 1, (k >> 1) & 1, (k >> 2) & 1);
    vec3 w = mix(1.0 - u, u, vec3(c));
    r += w.x * w.y * w.z * corner(i + c, f - vec3(c), per, seed);
  }
  return r;
}
float worley(vec3 p, int per) {
  ivec3 i = ivec3(floor(p));
  vec3 f = fract(p);
  float m = 1.0;
  for (int k = 0; k < 27; k++) {
    ivec3 c = ivec3(k % 3, (k / 3) % 3, k / 9) - 1;
    ivec3 q = ivec3(mod(vec3(i + c), float(per)));
    vec3 d = vec3(c) + hash3(q + ivec3(0, 0, per * 7)) - f;
    m = min(m, dot(d, d));
  }
  return 1.0 - sqrt(m);
}
void main() {
  vec3 p = vec3(vUv, uZ);
  float soft = 0.0, ridge = 0.0, grain = 0.0, a = 1.0, n = 0.0, prev = 1.0;
  int f = 4;
  for (int i = 0; i < 4; i++) {
    soft += a * perlin(p * float(f), f, 1);
    // Multifractale à crêtes : les détails s'accrochent aux filaments déjà présents
    float r = 1.0 - min(abs(perlin(p * float(f), f, 5)) * 2.3, 1.0);
    r *= r;
    ridge += a * r * prev;
    prev = clamp(r * 1.6, 0.0, 1.0);
    n += a;
    a *= 0.52;
    f *= 2;
  }
  grain = perlin(p * 16.0, 16, 9) + 0.6 * perlin(p * 32.0, 32, 9);
  float bill = worley(p * 5.0, 5) * 0.6 + worley(p * 10.0, 10) * 0.27 + worley(p * 20.0, 20) * 0.13;
  o = vec4(clamp(soft / n * 1.35 + 0.5, 0.0, 1.0), clamp(ridge / n * 1.55, 0.0, 1.0),
           clamp(bill * 1.25 - 0.18, 0.0, 1.0), clamp(grain * 0.8 + 0.5, 0.0, 1.0));
}`;

/* --------------------------------------------------------------------------
   Cuisson 2 : ciel profond (lueur du fond, galaxies lointaines) ; étoiles dans l'alpha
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
  col += mist * mix(vec3(0.0040, 0.0125, 0.0300), vec3(0.0190, 0.0080, 0.0290), smoothstep(0.38, 0.66, b)) * (0.5 + 1.1 * c);
  col += farGalaxies(px, 92.0 * uPR, 0.30, 3.2, 41) + farGalaxies(px + 37.0, 210.0 * uPR, 0.42, 7.5, 57);
  float dens = 0.45 + mist;
  float st = stars(px, 7.0 * uPR, 0.17 * dens, 0.11, 3)
           + stars(px, 19.0 * uPR, 0.27 * dens, 0.32, 11)
           + stars(px, 67.0 * uPR, 0.24, 1.2, 29);
  o = vec4(col, st);
}`;

/* --------------------------------------------------------------------------
   Cuisson 3, continue : la galaxie. Le rayon de chaque pixel traverse le disque en volume ;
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
  float edge = 1.0 - smoothstep(0.62, 1.06, R + wob * 0.10);
  if (edge <= 0.0) return;

  // Gaz à quatre échelles. La rotation différentielle l'a étiré : les grandes structures,
  // plus anciennes, sont plus enroulées que les petites.
  float s0 = 1.0 / (R + 0.13);
  vec4 a = N(vec3(rot(q, 0.92 * s0) * 1.45, Z * 1.7 + 0.10), log2(pix * 1.45));
  vec4 b = N(vec3(rot(q, 0.66 * s0) * 3.60 + 0.37, Z * 4.5 + 0.35), log2(pix * 3.6));
  vec4 c = N(vec3(rot(q, 0.58 * s0) * 8.70 + 0.71, Z * 10.0 + 0.62), log2(pix * 8.7));
  vec4 d = N(vec3(rot(q, 0.48 * s0) * 21.0 + 0.13, Z * 24.0 + 0.87), log2(pix * 21.0) - 0.4);
  float soft = a.r * 0.40 + b.r * 0.28 + c.r * 0.19 + d.r * 0.13;
  float fil = a.g * 0.20 + b.g * 0.28 + c.g * 0.29 + d.g * 0.23;

  vec3 ad = armDist(q, R, wob + (a.r - 0.5) * 0.55 + (b.r - 0.5) * 0.22);
  float arm = armLight(ad, R);
  float clump = smoothstep(0.30, 0.72, a.r * 0.55 + b.r * 0.45);
  float fine = 0.22 + 1.7 * smoothstep(0.34, 0.74, c.r * 0.55 + d.r * 0.45);
  fine *= (0.45 + 1.1 * d.a) * (0.45 + 1.9 * smoothstep(0.18, 0.62, c.g * 0.5 + d.g * 0.5));

  // Vieilles étoiles : disque épais et doré. Jeunes étoiles : disque mince, bleu, dans les bras.
  float oz = 1.0 / cosh(Z / 0.040);
  oz = oz * oz / 0.080;
  float yz = exp(-Z * Z / (0.015 * 0.015)) / 0.0266;
  vec3 old = mix(vec3(1.0, 0.64, 0.33), vec3(0.80, 0.74, 0.78), smoothstep(0.10, 0.55, R));
  em = old * (0.92 * exp(-R / 0.120) + 0.050 * exp(-R / 0.42)) * (0.35 + 1.25 * soft) * (0.72 + 0.75 * fil) * oz;
  vec3 yc = mix(vec3(0.62, 0.76, 1.0), vec3(0.26, 0.52, 1.0), smoothstep(0.12, 0.62, R));
  float y = arm * (0.30 + 1.45 * clump) * fine * exp(-R / 0.62)
          + (0.030 + 0.085 * clump * fine) * exp(-R / 0.46);
  em += yc * y * yz * 1.15;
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
   Cuisson 4 : le bulbe, sphéroïde de vieilles étoiles. Alpha : part située devant la poussière.
   -------------------------------------------------------------------------- */
export const BULGE_FS = `${HEAD}${GEO}
in vec2 vUv;
out vec4 o;
void main() {
  vec2 s = toS(vUv);
  vec2 e = vec2(dot(s, uTilt.xy), dot(s, vec2(-uTilt.y, uTilt.x)) / 0.83) / uGR;
  float m = length(e);
  float I = 1.30 * exp(-7.2 * (pow(m / 0.17, 0.60) - 1.0));
  vec3 c = mix(vec3(1.0, 0.70, 0.38), vec3(1.0, 0.54, 0.25), smoothstep(0.12, 0.36, m)) * I;
  o = vec4(c, 0.24 + 0.22 * tanh(onDisc(s, 0.0).y / 0.13));
}`;

/* --------------------------------------------------------------------------
   Cuisson 5 : nébuleuse au premier plan. Des falaises de poussière au bas de l'image, dorées par
   la lumière du cœur, et quelques filaments de gaz éclairés par les quatre étoiles du menu.
   -------------------------------------------------------------------------- */
export const NEB_M = 0.03; // marge autour de l'écran, pour la parallaxe
export const NEB_FS = `${HEAD}${GEO}
in vec2 vUv;
out vec4 o;
uniform sampler3D uNoise;
uniform vec3 uNav[4];    // position (repère écran) et force
uniform vec3 uNavCol[4];
uniform int uSteps;
const vec3 EXT = vec3(0.76, 1.0, 1.26);
const float FAR = 0.72;
vec4 N(vec3 p, float lod) { return textureLod(uNoise, p, lod); }
float gBottom, gLeft, gRight;

// Hauteur moyenne des falaises : plus hautes sur les côtés, une vallée sous la galaxie
float crest(vec3 p) {
  float L = smoothstep(gLeft + 0.95, gLeft - 0.05, p.x);
  float Rr = smoothstep(gRight - 0.50, gRight + 0.04, p.x);
  return gBottom - 0.045 + 0.055 * L + 0.17 * Rr * Rr + 0.15 * (p.z - 0.36);
}
// Volutes étirées vers le cœur : sa lumière creuse des piliers, comme dans les vraies nébuleuses
vec3 streak(vec3 p) {
  float r = length(p.xy) + 1e-3;
  return vec3(p.xy / r * (0.46 + 0.78 * r), p.z);
}
// Hauteur au-dessus des falaises. Le cœur a soufflé la poussière autour de lui.
float above(vec3 p) { return p.y - crest(p) + 0.30 * smoothstep(0.42, 0.24, length(p.xy)); }
// Relief : positif dans la poussière, négatif dehors ; sa valeur approche la distance à la surface
float relief(vec3 p, out vec4 b, out vec4 c, out vec4 d) {
  vec3 q = streak(p);
  vec4 a = N(q * 1.5 + 0.31, 0.0);
  b = N(q * 3.7 + 0.57, 0.0);
  c = N(p * 4.3 + vec3(a.r, b.r, a.g) * 0.30, 0.0);
  d = N(p * 10.5 + vec3(b.r, c.r, b.g) * 0.35, 0.0);
  return (a.r - 0.5) * 0.30 + (b.r - 0.5) * 0.105 + (c.b - 0.5) * 0.074 + (c.r - 0.5) * 0.030
       + (d.b - 0.5) * 0.030 + (d.g - 0.35) * 0.012 - above(p);
}
// Même relief sans les plus petits détails, pour les ombres portées
float dustAt(vec3 p) {
  float h = above(p);
  if (h > 0.20) return 0.0;
  vec3 q = streak(p);
  vec4 a = N(q * 1.5 + 0.31, 0.0);
  vec4 b = N(q * 3.7 + 0.57, 0.0);
  vec4 c = N(p * 4.3 + vec3(a.r, b.r, a.g) * 0.30, 0.0);
  return smoothstep(0.0, 0.036, (a.r - 0.5) * 0.30 + (b.r - 0.5) * 0.105 + (c.b - 0.5) * 0.074 + (c.r - 0.5) * 0.030 - h);
}
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  vec2 s = toS(vUv * (1.0 + 2.0 * NEB_M) - NEB_M);
  gBottom = -uCore.y;
  gLeft = -uCore.x * uAspect;
  gRight = (1.0 - uCore.x) * uAspect;
  vec3 L = vec3(0.0), T = vec3(1.0);
  float fine = 0.26 / float(uSteps);
  float z = 0.02 * ign(gl_FragCoord.xy);
  for (int i = 0; i < uSteps; i++) {
    vec3 p = vec3(s * (0.86 + 0.40 * z), z);
    vec4 b, c, d;
    float e = relief(p, b, c, d);
    // Grands pas dans le vide, pas fins à la surface : c'est là que se joue la netteté
    float dz = clamp(-e * 0.32, fine, 0.020);

    float near = 0.0;
    vec3 glow = vec3(0.0), tint = vec3(0.0);
    for (int k = 0; k < 4; k++) {
      vec3 dn = vec3(uNav[k].xy, 0.34) - p;
      vec3 u = dn / vec3(0.105, 0.105, 0.13);
      near += exp(-dot(u, u)) * uNav[k].z;
      float n2 = dot(dn, dn);
      glow += mix(uNavCol[k], vec3(0.45, 0.62, 0.95), 0.25) * uNav[k].z * 0.0040 / (0.0030 + n2) * smoothstep(0.09, 0.02, n2);
      tint += uNavCol[k] * uNav[k].z * 0.0042 / (0.0060 + n2);
    }
    // x : poussière dense, y : gaz ténu accroché aux crêtes, z : filaments autour des étoiles du menu
    float fil = b.g * 0.30 + c.g * 0.42 + d.g * 0.28;
    vec3 m = vec3(smoothstep(0.0, 0.036, e) * (0.30 + 0.9 * c.g + 0.9 * d.g),
                  exp(-max(-e, 0.0) / 0.034) * smoothstep(0.24, 0.62, fil) * step(e, 0.012),
                  near * pow(smoothstep(0.26, 0.74, fil), 1.6) * smoothstep(0.34, 0.62, c.r));
    if (m.x + m.y + m.z > 0.003) {
      vec3 dc = vec3(0.0, 0.0, 0.60) - p;
      float d2 = dot(dc, dc);
      dc /= sqrt(d2);
      // Ombres portées : la poussière entre ce point et le cœur
      float od = 0.0, st = 0.008, at = 0.0;
      for (int k = 0; k < 6; k++) {
        od += dustAt(p + dc * (at + st * 0.6)) * st;
        at += st;
        st *= 1.75;
      }
      // Relief : une face tournée vers le cœur est éclairée, l'autre reste dans l'ombre
      vec4 b2, c2, d2n;
      float face = clamp((e - relief(p + dc * 0.011, b2, c2, d2n)) / 0.011, 0.0, 2.0);
      vec3 sh = (0.14 + 1.35 * face) * exp(-od * 78.0 * EXT) + 0.085 * exp(-od * 15.0 * EXT);
      // La lumière meurt en descendant dans le nuage
      float sink = 0.05 + 0.95 * exp(min(above(p) - 0.012, 0.0) / 0.046);
      vec3 sun = vec3(1.0, 0.80, 0.56) / (0.14 + d2);
      float open = exp(-max(e, 0.0) / 0.030);
      vec3 sky = vec3(0.020, 0.040, 0.085) * open;
      // Bords minces à contre-jour : la lumière les traverse et les ourle d'or
      float back = max(dot(dc, normalize(vec3(s * 0.40, 1.0))), 0.0);
      vec3 rim = vec3(1.0, 0.90, 0.74) * (exp(-od * 170.0) * smoothstep(0.030, 0.0, e) * (0.25 + 1.5 * back * back * back));
      vec3 dye = mix(vec3(0.98, 0.70, 0.54), vec3(0.84, 0.80, 0.76), smoothstep(0.36, 0.66, b.r * 0.6 + d.r * 0.4));
      vec3 S = m.x * dye * (sun * sink * (sh * 0.46 + rim * 4.2) + tint * open * 0.8 + sky) * 11.0
             + m.y * vec3(0.30, 0.60, 1.0) * sun * exp(-od * 60.0) * 0.85
             + m.z * (glow + sky * 0.5) * 4.6;
      vec3 sig = (m.x * 72.0 + m.y * 1.4 + m.z * 1.6) * EXT;
      vec3 k = exp(-sig * dz);
      L += T * S * (1.0 - k) / max(sig, vec3(1e-3));
      T *= k;
    }
    z += dz;
    if (T.g < 0.01 || z > FAR) break;
  }
  o = vec4(L, T.g);
}`;

/* --------------------------------------------------------------------------
   À chaque image : assemblage. Lentille gravitationnelle autour de la photo, galaxie qui
   tourne (deux états fondus, chacun replacé dans son plan), bulbe et anneau de lumière.
   -------------------------------------------------------------------------- */
export const COMP_FS = `${HEAD}${GEO}
in vec2 vUv;
out vec4 o;
uniform sampler2D uDeep;
uniform sampler2D uGalA;
uniform sampler2D uGalB;
uniform sampler2D uBulge;
uniform sampler2D uNeb;
uniform vec2 uCam;
uniform vec4 uHover; // étoile du menu survolée : position, force ; apparition de la nébuleuse
uniform vec3 uFade;  // fondu A→B, rotation restante de A et de B
uniform float uTime;
uniform vec2 uRes;
uniform vec3 uLight; // lumière générale, étoiles, anneau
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
  vec2 q = onDisc(sl, 0.0);
  if (dot(q, q) < 1.3) {
    vec4 g = mix(galaxy(uGalA, q, uFade.y), galaxy(uGalB, q, uFade.z), uFade.x);
    vec3 T = veil(g.a);
    // Bulbe : la poussière passe devant du côté proche de nous
    col = col * T + b.rgb * (T * (1.0 - b.a) + b.a) + g.rgb;
  } else col += b.rgb;

  // Nébuleuse au premier plan ; son gaz s'illumine autour de l'étoile survolée
  vec4 n = mix(vec4(0.0, 0.0, 0.0, 1.0), texture(uNeb, (toUv(s - uCam * 1.5) + NEB_M) / (1.0 + 2.0 * NEB_M)), uHover.w);
  vec2 hd = s - uHover.xy;
  float hv = uHover.z * exp(-dot(hd, hd) / 0.022);
  col = col * veil(n.a) + n.rgb * (1.0 + 1.9 * hv);
  col *= uLight.x;

  // Anneau de photons : fine ligne de lumière au bord de l'ombre centrale
  float w = (r - 1.0) * uCore.z * uRes.y;
  if (r < 2.4) {
    float side = 0.55 + 0.45 * dot(s, vec2(-0.857, 0.515)) / (r * uCore.z);
    col += vec3(1.0, 0.84, 0.62) * uLight.z * (5.0 * exp(-w * w / 3.0) + 0.7 * exp(-max(w, 0.0) / (0.030 * uRes.y))) * side;
    col *= smoothstep(-1.5, 0.5, w);
  }
  o = vec4(min(col, vec3(60.0)), 1.0);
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
    vec3 p = inSpace(vec3(rot(aPos.xy, -uRotNow), aPos.z));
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
    T *= mix(1.0, textureLod(uNeb, (toUv(s - uCam * 1.5) + NEB_M) / (1.0 + 2.0 * NEB_M), 0.0).a, uNebK);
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

/* --------------------------------------------------------------------------
   Lumière qui déborde : bloom multi-niveaux et rayons diffusés autour du cœur
   -------------------------------------------------------------------------- */
export const DOWN_FS = `${HEAD}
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

export const UP_FS = `${HEAD}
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

export const RAYS_FS = `${HEAD}${GEO}
in vec2 vUv;
out vec4 o;
uniform sampler2D uSrc;
uniform float uLen;
uniform float uFirst;
void main() {
  vec2 d = (uCore.xy - vUv) * uLen / 12.0;
  vec2 p = vUv;
  vec3 c = vec3(0.0);
  float w = 1.0, n = 0.0;
  for (int i = 0; i < 12; i++) {
    vec3 s = textureLod(uSrc, p, 0.0).rgb;
    if (uFirst > 0.5) {
      vec2 q = toS(p);
      s = min(s, vec3(4.0)) * exp(-dot(q, q) / 0.09);
    }
    c += s * w;
    n += w;
    w *= 0.93;
    p += d;
  }
  o = vec4(c / n, 1.0);
}`;

/* --------------------------------------------------------------------------
   Image finale : exposition, courbe filmique, vignettage, grain
   -------------------------------------------------------------------------- */
export const FINAL_FS = `${HEAD}${GEO}
in vec2 vUv;
out vec4 o;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform sampler2D uRays;
uniform vec3 uMix;  // exposition, bloom, rayons
uniform float uShade; // assombrissement derrière le texte (téléphones)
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
  vec3 c = texture(uScene, vUv).rgb;
  c = mix(c, texture(uBloom, vUv).rgb, uMix.y);
  c += texture(uRays, vUv).rgb * uMix.z;
  c = max(mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, 1.16), 0.0) * uMix.x;
  vec2 vg = (vUv - vec2(0.58, 0.5)) * vec2(1.0, 0.9);
  c *= 1.0 - 0.6 * smoothstep(0.16, 0.85, dot(vg, vg) * 1.9);
  c *= 1.0 - uShade * smoothstep(0.10, 0.26, uCore.y - vUv.y) * smoothstep(0.05, 0.24, vUv.y);
  c = aces(c);
  vec3 r1 = sqrt(c), r2 = sqrt(r1), r3 = sqrt(r2);
  c = max(0.662002687 * r1 + 0.684122060 * r2 - 0.323583601 * r3 - 0.0225411470 * c, 0.0);
  float g = h12(gl_FragCoord.xy + fract(uTime) * 311.0) - 0.5;
  c += g * (1.2 + 2.2 * (1.0 - c)) / 255.0;
  o = vec4(c, 1.0);
}`;
