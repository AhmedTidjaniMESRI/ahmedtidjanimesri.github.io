/**
 * Shaders des quatre secteurs (GLSL ES 3.00), utilisés par sector-gl.js.
 *
 * Unités à l'écran : 1 = la hauteur de l'écran, origine au centre.
 * Comme sur l'accueil, ce qui est cher est calculé une fois par tuiles ; chaque image
 * ne fait qu'éclairer, déplacer et assembler.
 */

import { HEAD, HASH, SOFT } from './gl-core.js';

/** Marge calculée autour de l'écran, pour que la caméra puisse bouger */
export const MARGIN = 0.05;

/** Hauteurs d'écran couvertes par l'image du sol, dans le secteur Communication */
export const ORBIT_BAND = [-0.12, 0.33];

const SCREEN = `
uniform float uAspect;
vec2 toS(vec2 uv) { return (uv - 0.5) * vec2(uAspect, 1.0); }
vec2 toUv(vec2 s) { return s / vec2(uAspect, 1.0) + 0.5; }
// Les images calculées débordent un peu de l'écran
vec2 inBake(vec2 uv) { return (uv + ${MARGIN}) / (1.0 + 2.0 * ${MARGIN}); }
vec2 outBake(vec2 uv) { return uv * (1.0 + 2.0 * ${MARGIN}) - ${MARGIN}; }
vec2 rot(vec2 p, float a) { float c = cos(a), s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }
float h12(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
`;

const NOISE = `
uniform sampler3D uNoise;
vec4 N(vec3 p, float lod) { return textureLod(uNoise, p, lod); }
`;

/* Deux couleurs rangées dans une seule sortie, en demi-précision (voir pairTiles dans sector-gl.js) */
const PAIR = `
out highp uvec4 oPair;
uniform vec2 uFrom;     // place de la tuile dans l'image complète
void save(vec4 a, vec4 b) { oPair = uvec4(packHalf2x16(a.xy), packHalf2x16(a.zw), packHalf2x16(b.xy), packHalf2x16(b.zw)); }
`;
export const SPLIT_FS = `${HEAD}
precision highp usampler2D;
layout(location = 0) out vec4 o;
layout(location = 1) out vec4 o1;
uniform usampler2D uPacked;
uniform vec2 uFrom;
void main() {
  uvec4 p = texelFetch(uPacked, ivec2(gl_FragCoord.xy - uFrom), 0);
  o = vec4(unpackHalf2x16(p.x), unpackHalf2x16(p.y));
  o1 = vec4(unpackHalf2x16(p.z), unpackHalf2x16(p.w));
}`;

const STARS = `
float stars(vec2 px, float cell, float keep, float gain, int seed, float pr) {
  vec2 g = px / cell;
  ivec2 i = ivec2(floor(g));
  vec3 h = hash3(ivec3(i, seed));
  if (h.z > keep) return 0.0;
  vec3 k = hash3(ivec3(i, seed + 91));
  vec2 d = (fract(g) - (0.2 + 0.6 * h.xy)) * cell;
  float mag = pow(k.x, 7.0);
  float s = mix(0.55, 1.05, mag) * max(pr, 0.8);
  float e = dot(d, d);
  return gain * (0.10 + mag) * (exp(-e / (2.0 * s * s)) + 0.02 * mag / (1.0 + e / (s * s)));
}
// Couleur et scintillement d'une étoile du fond, d'après sa place
vec3 starTint(vec2 px, float t) {
  float h = h12(floor(px / 7.0));
  float tw = 0.78 + 0.34 * sin(t * (1.2 + 3.0 * h) + h * 40.0);
  return mix(vec3(1.0, 0.78, 0.60), vec3(0.66, 0.80, 1.0), h) * tw;
}
`;

/* --------------------------------------------------------------------------
   Ciel étoilé d'un secteur : lueur teintée, étoiles dans l'alpha
   -------------------------------------------------------------------------- */
export const SKY_FS = `${HEAD}${SCREEN}${HASH}${NOISE}${STARS}
in vec2 vUv;
out vec4 o;
uniform vec2 uRes;
uniform float uPR;
uniform vec3 uTintA;
uniform vec3 uTintB;
uniform vec4 uWay;    // Voie lactée : direction, décalage, largeur, éclat
void main() {
  vec2 uv = outBake(vUv);
  vec2 s = toS(uv), px = vUv * uRes;
  float a = N(vec3(s * 0.33 + 0.2, 0.15), 0.0).r;
  float b = N(vec3(s * 0.71 + a * 0.35, 0.55), 0.0).r;
  float c = N(vec3(s * 1.9 + b * 0.25, 0.80), 0.0).g;
  float mist = smoothstep(0.38, 0.92, a * 0.6 + b * 0.5);
  vec3 col = vec3(0.0018, 0.0030, 0.0070) + mist * mix(uTintA, uTintB, smoothstep(0.38, 0.66, b)) * (0.5 + 1.1 * c);
  // Voie lactée : renflement clair, coupé par des nuages de poussière
  vec2 w = rot(s, -uWay.x) - vec2(0.0, uWay.y);
  w.y += (N(vec3(w.x * 0.45, 0.3, 0.7), 0.0).r - 0.5) * uWay.z * 1.1;
  float body = exp(-w.y * w.y / (uWay.z * uWay.z));
  float d1 = N(vec3(w * vec2(0.7, 1.6), 0.33), 0.0).r, d2 = N(vec3(w * vec2(2.2, 4.4) + d1 * 0.3, 0.71), 0.0).r;
  float dust = smoothstep(0.40, 0.66, d1 * 0.6 + d2 * 0.4 + 0.12 * exp(-w.y * w.y / (uWay.z * uWay.z * 0.06)));
  float light = body * (0.55 + 0.9 * N(vec3(w * 1.3 + 0.4, 0.12), 0.0).r) * (1.0 - 0.72 * dust);
  col += uWay.w * light * mix(vec3(0.46, 0.60, 1.0), vec3(0.95, 0.80, 0.78), body * 0.6) * 0.030;
  float dens = 0.55 + mist + 2.6 * light * uWay.w;
  float st = stars(px, 5.0 * uPR, 0.16 * dens, 0.10, 3, uPR)
           + stars(px, 13.0 * uPR, 0.24 * dens, 0.26, 11, uPR)
           + stars(px, 41.0 * uPR, 0.26, 0.9, 23, uPR)
           + stars(px, 127.0 * uPR, 0.30, 3.2, 29, uPR);
  o = vec4(col, st);
}`;

/* ==========================================================================
   COMMUNICATION : la planète vue de l'orbite, de nuit
   Le sol et les aurores sont recalculés en continu, par tuiles, un état d'avance.
   L'assemblage glisse d'un état à l'autre : le sol est reprojeté, il défile sans à-coups.
   ========================================================================== */
const ORBIT = `
const float ALT = 0.058;    // altitude de la caméra, en rayons de la planète
const float TANF = 0.43;    // demi-champ vertical
const float A0 = 0.0150;    // pied des aurores (95 km)
const float A1 = 0.0560;    // sommet (350 km)
const float TILT = -0.050;
const vec2 PITCH = vec2(0.98835, 0.15218);
const vec2 BAND = vec2(${ORBIT_BAND.map((v) => v.toFixed(3)).join(', ')}); // hauteurs d'écran couvertes par l'image du sol
const float DRIFT = 0.0032; // vitesse de défilement, en radians par seconde
// Planète à l'origine, caméra au-dessus ; regard vers l'horizon
vec3 rayDir(vec2 s) {
  s = rot(s, TILT);
  vec3 d = vec3(s * 2.0 * TANF, 1.0);
  return normalize(vec3(d.x, d.y * PITCH.x - d.z * PITCH.y, d.y * PITCH.y + d.z * PITCH.x));
}
vec2 onScreen(vec3 v) {
  vec3 d = vec3(v.x, v.y * PITCH.x + v.z * PITCH.y, v.z * PITCH.x - v.y * PITCH.y);
  return rot(d.xy / (d.z * 2.0 * TANF), -TILT);
}
`;

/* Aurores : trois nappes plissées, posées debout sur la haute atmosphère. Le pas s'affine à leur approche. */
export const AURORA_FS = `${HEAD}${SCREEN}${NOISE}${ORBIT}
in vec2 vUv;
out vec4 o;
uniform float uTime;
uniform int uSteps;
uniform float uFoot; // taille d'un pixel de cette image, à distance 1
const float WIDE = 0.0019;
const vec3 LAY = vec3(0.66, 0.16, -0.30);
const vec3 OFF = vec3(0.084, 0.205, 0.292);
// Écart signé à la nappe k (nul dessus) et place le long de la nappe.
// near1 : 1 tout près ; au loin les plus petits plis, trop fins pour l'image, s'effacent
vec2 sheet(vec2 g, int i, float near1) {
  float k = float(i), t = uTime;
  g = rot(g, -LAY[i]);
  float x = g.x + 0.020 * sin(g.y * 37.0 + t * 0.11 + k * 2.1) + 0.007 * near1 * sin(g.y * 91.0 - t * 0.17 + k);
  float f = 0.026 * sin(x * 11.0 + t * 0.050 + k * 1.7)
          + 0.014 * sin(x * 27.0 - t * 0.080 + k * 4.0)
          + (0.0062 * sin(x * 63.0 + t * 0.15 + k * 2.0)
          + 0.0020 * sin(x * 149.0 - t * 0.26)) * near1;
  return vec2(g.y - OFF[i] - f, x);
}
vec2 ground(vec3 p) { return p.xz / p.y; }
// soft : taille d'un pixel à cette distance ; au loin, le pied des nappes s'adoucit au lieu de créneler
vec3 hue(float h, float tall, float soft) {
  h = max(h, 0.0);
  vec3 c = vec3(0.10, 1.00, 0.42) * exp(-h / (0.0068 * tall));
  c += vec3(0.08, 0.46, 0.56) * exp(-h / (0.0125 * tall)) * 0.34;
  c += vec3(0.50, 0.11, 0.70) * exp(-pow((h - 0.0165 * tall) / (0.0105 * tall), 2.0)) * 0.17;
  c += vec3(1.00, 0.20, 0.50) * exp(-pow((h - 0.0012) / 0.0014, 2.0)) * 0.26;
  return c * smoothstep(0.0, 0.0026 + soft * 4.0, h) * (1.0 - smoothstep(0.55, 1.0, h / (A1 - A0)));
}
void main() {
  vec3 d = rayDir(toS(outBake(vUv)));
  float R = 1.0 + ALT, b = R * d.y;
  vec3 O = vec3(0.0, R, 0.0);
  float top = b * b - R * R + (1.0 + A1) * (1.0 + A1);
  vec3 L = vec3(0.0);
  float glow = 0.0;
  if (top > 0.0 && b < 0.0) {
    float q = sqrt(top), t = max(-b - q, 0.0), t1 = -b + q;
    float low = b * b - R * R + (1.0 + A0) * (1.0 + A0);
    float hit = b * b - R * R + 1.0;
    float in0 = low > 0.0 ? -b - sqrt(low) : t1, in1 = low > 0.0 ? -b + sqrt(low) : t1;
    if (hit > 0.0) t1 = in0;
    float near = 0.02;
    t += 0.0024 * h12(gl_FragCoord.xy); // départ décalé d'un pixel à l'autre : pas de rayures
    for (int i = 0; i < uSteps; i++) {
      float dt = clamp(near * 0.36, 0.0011 + 0.002 * t, 0.024);
      if (t < in0) dt = min(dt, in0 - t + 0.00001);
      else if (t < in1) { t = in1 + 0.0024 * h12(gl_FragCoord.yx); near = 0.0; continue; }  // sous le pied des aurores : rien à voir
      dt = min(dt, t1 - t);
      if (dt <= 0.0) break;
      t += dt;
      vec3 p = O + d * t;
      float h = length(p) - 1.0 - A0;
      vec2 g = ground(p);
      float near1 = 1.0 - smoothstep(0.34, 0.60, t);
      float soft = t * uFoot, wide = WIDE + soft * 1.6, w2 = wide * wide;
      near = 1.0;
      for (int k = 0; k < 3; k++) {
        vec2 f = sheet(g, k, near1);
        float a = abs(f.x);
        near = min(near, a);
        if (a > wide * 9.0) continue;
        float K = float(k);
        // Rayons verticaux : la nappe est faite de fins faisceaux qui courent le long des plis
        float lod = log2(max(t * uFoot * 128.0, 0.0001));
        float n1 = N(vec3(f.y * 3.7 + uTime * 0.0040, K * 0.37 + 0.1, uTime * 0.013), lod + 1.9).r;
        float n2 = N(vec3(f.y * 13.0 - uTime * 0.0120, K * 0.21 + 0.6, uTime * 0.027), lod + 3.7).r;
        float n3 = N(vec3(f.y * 41.0 + uTime * 0.0200, K * 0.11 + 0.3, uTime * 0.040), lod + 5.4).r;
        float n0 = N(vec3(f.y * 0.8 - uTime * 0.0050, K * 0.31, 0.4 + uTime * 0.004), 0.0).r;
        float rays = (0.22 + 1.45 * smoothstep(0.34, 0.70, n1)) * (0.45 + 1.1 * smoothstep(0.34, 0.68, n2)) * (0.62 + 0.76 * smoothstep(0.32, 0.68, n3));
        float zone = 0.20 + 1.15 * smoothstep(0.38, 0.60, n0);
        float tall = 0.50 + 0.95 * n1 + 0.30 * rays;
        float dens = (exp(-a * a / w2) + 0.075 * exp(-a * a / (w2 * 16.0))) * WIDE / wide;
        L += hue(h, tall, soft) * rays * zone * dens * dt * (K < 0.5 ? 1.0 : 0.62);
      }
      // Voile diffus entre les nappes
      L += vec3(0.05, 0.55, 0.28) * exp(-h / 0.0044) * smoothstep(0.0, 0.0030, h) * dt * 0.013;
    }
    if (hit > 0.0) {
      vec2 g = ground(O + d * (-b - sqrt(hit)));
      vec3 e = vec3(sheet(g, 0, 1.0).x, sheet(g, 1, 1.0).x, sheet(g, 2, 1.0).x);
      glow = dot(exp(-e * e / 0.0010), vec3(1.0, 0.7, 0.6)) + 0.12;
    }
  }
  L *= 170.0;
  o = vec4(L / (1.0 + 0.16 * dot(L, vec3(0.3, 0.6, 0.1))), glow);
}`;

/* Sol : terres, mers, nuages sous la lune, et villes semées à quatre échelles, reliées par des routes */
export const GROUND_FS = `${HEAD}${SCREEN}${HASH}${NOISE}${ORBIT}
in vec2 vUv;
out vec4 o;
uniform float uTime;
uniform float uFoot;
vec2 foot, along;
vec2 split(vec2 d) { return vec2(dot(d, along), dot(d, vec2(-along.y, along.x))); }
float spot(vec2 d, float r) {
  vec2 e = split(d), s = r * r + foot * foot;
  return r * r / sqrt(s.x * s.y) * exp(-0.5 * (e.x * e.x / s.x + e.y * e.y / s.y));
}
vec3 town(ivec2 i, int seed) { return hash3(ivec3(i, seed)); }
// Une lumière par case, d'autant plus probable que la région est peuplée
vec2 towns(vec2 g, float cell, float size, float keep, int seed) {
  ivec2 c = ivec2(floor(g / cell));
  vec2 L = vec2(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 i = c + ivec2(x, y);
    vec3 h = town(i, seed);
    float w = smoothstep(h.z, h.z + 0.12, keep);
    if (w <= 0.0) continue;
    vec3 k = town(i, seed + 57);
    float v = w * (0.12 + 2.2 * k.y * k.y * k.y) * spot((vec2(i) + h.xy) * cell - g, size * (0.45 + 1.3 * k.x * k.x));
    L += v * vec2(1.0, k.z);
  }
  return L;
}
// Routes : segments entre les villes voisines d'une même grille
float roads(vec2 g, float cell, float width, float keep, int seed) {
  ivec2 c = ivec2(floor(g / cell));
  float L = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 i = c + ivec2(x, y);
    vec3 h = town(i, seed);
    if (h.z > keep + 0.10) continue;
    vec2 a = (vec2(i) + h.xy) * cell;
    for (int k = 0; k < 2; k++) {
      ivec2 j = i + (k == 0 ? ivec2(1, h.x > 0.5 ? 1 : 0) : ivec2(h.y > 0.5 ? -1 : 0, 1));
      vec3 m = town(j, seed);
      if (m.z > keep + 0.10) continue;
      vec2 b = (vec2(j) + m.xy) * cell, ab = b - a;
      vec2 e = g - a - ab * clamp(dot(g - a, ab) / dot(ab, ab), 0.0, 1.0);
      vec2 n = split(normalize(vec2(-ab.y, ab.x)));
      float s2 = width * width + dot(n * n, foot * foot);
      L += width / sqrt(s2) * exp(-0.5 * dot(e, e) / s2);
    }
  }
  return L;
}
void main() {
  vec2 uv = outBake(vUv);
  uv.y = mix(BAND.x, BAND.y, vUv.y);
  vec3 d = rayDir(toS(uv));
  float R = 1.0 + ALT, b = R * d.y, h = b * b - R * R + 1.0;
  float t = -b - sqrt(max(h, 0.0));
  vec3 p = normalize(vec3(0.0, R, 0.0) + d * t);
  float mu = max(dot(p, -d), 0.02);
  vec2 g = vec2(asin(p.x), atan(p.z, p.y) + uTime * DRIFT + 2.0);
  along = normalize(vec2(d.x, d.z));
  foot = t * uFoot * vec2(1.0 / mu, 1.0) * 0.55;
  float lod = log2(sqrt(foot.x * foot.y) * 2.0 * 128.0);
  vec3 q = vec3(g, 0.37);

  // Terres et mers, côtes découpées
  float c0 = N(q * 1.15 + vec3(0.17, 0.05, 0.0), lod + 0.2).r;
  float c1 = N(q * 4.3 + 0.41, lod + 2.1).r;
  float c2 = N(q * 17.0 + 0.23, lod + 4.1).r;
  float land = c0 * 0.62 + c1 * 0.27 + c2 * 0.11;
  float coast = exp(-pow((land - 0.503) / 0.012, 2.0));
  land = smoothstep(0.496, 0.506, land);

  // Nuages : grands systèmes enroulés, bancs, moutonnement
  vec3 w = q * 2.1 + (N(q * 1.3 + 0.7, lod + 0.4).rgb - 0.5) * 0.50;
  float k1 = N(w, lod + 1.1).r, k2 = N(w * 3.7 + 0.2, lod + 3.0).r, k3 = N(w * 12.0 + 0.6, lod + 4.7).b, k4 = N(w * 37.0 + 0.1, lod + 6.3).b;
  float cover = k1 * 0.56 + k2 * 0.26 + k3 * 0.15 + k4 * 0.09;
  float cloud = smoothstep(0.47, 0.70, cover);
  vec3 off = vec3(0.010, 0.014, 0.0);
  float relief = (cover - N(w + off, lod + 1.1).r * 0.56 - N(w * 3.7 + 0.2 + off * 2.4, lod + 3.0).r * 0.26 - N(w * 12.0 + 0.6 + off * 5.0, lod + 4.7).b * 0.15 - k4 * 0.09) * 9.0;
  relief = clamp(1.0 + relief, 0.18, 2.6);

  // Villes
  float dens = N(q * 2.6 + 0.9, lod + 1.4).r * 0.7 + N(q * 8.0 + 0.1, lod + 3.0).r * 0.3;
  float pop = smoothstep(0.40, 0.66, dens) * land + coast * 0.25 * land;
  vec2 g2 = g + (N(q * 23.0, lod + 4.5).rg - 0.5) * 0.0060;
  vec2 g3 = rot(g2, 0.7), g4 = rot(g, 1.9);
  vec2 big = towns(g2, 0.0310, 0.00115, pop * 0.42, 3);
  float suburb = towns(g2, 0.0310, 0.0052, pop * 0.42, 3).x, halo = suburb * 0.055;
  vec2 mid = towns(g2, 0.0105, 0.00048, pop * 0.42, 17);
  vec2 few = towns(g3, 0.0043, 0.00023, pop * 0.44 + 0.02 * land + 0.40 * suburb, 31);
  vec2 dot4 = towns(g4, 0.00150, 0.00012, pop * pop * 0.45 + 0.70 * suburb, 47);
  float street = 0.35 + 1.5 * pow(N(q * 160.0, lod + 7.4).a, 2.0);
  float net = roads(g2, 0.0310, 0.00011, pop * 0.80, 3) * 0.15 + roads(g2, 0.0105, 0.00006, pop * 0.55, 17) * 0.11;
  vec2 lit = big * 2.6 * street + mid * 2.0 + few * 1.3 + dot4 * 0.9;
  // Couronne diffuse des grandes villes
  float city = lit.x + net + halo;
  float cold = clamp(lit.y / max(lit.x, 0.0001), 0.0, 1.0);
  vec3 gold = mix(vec3(1.0, 0.47, 0.13), vec3(1.0, 0.78, 0.52), cold) * city;

  vec3 moon = vec3(0.058, 0.076, 0.108);
  vec3 col = mix(vec3(0.0012, 0.0040, 0.0085), vec3(0.0046, 0.0060, 0.0062) * (0.7 + 0.9 * c2), land);
  col += gold * 1.05 * (1.0 - cloud * 0.93);
  col += moon * cloud * relief * 0.52 + gold * cloud * 0.025 + vec3(1.0, 0.55, 0.24) * cloud * pop * 0.006;
  o = vec4(col, 0.006 + 0.010 * land + cloud * relief * 0.19);
}`;

export const CONTACT_FS = `${HEAD}${SCREEN}${HASH}${NOISE}${STARS}${ORBIT}
in vec2 vUv;
out vec4 o;
uniform sampler2D uSky;
uniform sampler2D uAuroraA;
uniform sampler2D uAuroraB;
uniform sampler2D uGroundA;
uniform sampler2D uGroundB;
uniform vec2 uRes;
uniform float uTime;
uniform vec2 uCam;
uniform vec4 uMoment;    // âge des états du sol (A, B), poids de B : sol, aurores
const float SUN = 0.56;  // direction du lever de soleil, vers la droite

// Lumière du bord de la planète : air bleu, liseré vert, et le soleil qui arrive
vec3 limb(float a, float az) {
  a = max(a, 0.0);
  float near = exp(-abs(az - SUN) / 0.16), wide = exp(-abs(az - SUN) / 0.42);
  vec3 c = vec3(0.050, 0.150, 0.340) * exp(-a / 0.0050) * (0.18 + 1.5 * wide);
  c += vec3(0.05, 0.30, 0.17) * exp(-pow((a - 0.0148) / 0.0017, 2.0)) * 0.17;
  c += vec3(0.09, 0.02, 0.05) * exp(-pow((a - 0.034) / 0.011, 2.0)) * 0.10;
  c += vec3(1.00, 0.30, 0.045) * exp(-a / 0.0019) * (0.60 * wide * wide + 2.1 * near * near);
  c += vec3(1.00, 0.58, 0.22) * exp(-a / 0.0023) * 3.8 * pow(near, 5.0);
  c += vec3(0.20, 0.48, 1.00) * exp(-a / 0.0105) * 0.62 * near;
  return c;
}
// Le même coin de sol, retrouvé dans une image calculée à un autre moment
vec4 found(sampler2D img, vec3 p, float age) {
  float a = age * DRIFT, c = cos(a), s = sin(a);
  vec2 uv = toUv(onScreen(vec3(p.x, c * p.y - s * p.z, s * p.y + c * p.z) - vec3(0.0, 1.0 + ALT, 0.0)));
  uv = vec2((uv.x + ${MARGIN}) / (1.0 + 2.0 * ${MARGIN}), (uv.y - BAND.x) / (BAND.y - BAND.x));
  return texture(img, uv);
}
void main() {
  vec2 uv = vUv + uCam / vec2(uAspect, 1.0);
  vec3 d = rayDir(toS(uv));
  float R = 1.0 + ALT, b = R * d.y, h = b * b - R * R + 1.0;
  float az = atan(d.x, d.z);
  float miss = sqrt(max(R * R - b * b, 0.0)) - 1.0;       // altitude du point le plus bas du rayon
  float px = 2.0 * TANF / uRes.y * 0.35;                  // taille d'un pixel à l'horizon
  float edge = smoothstep(-px, px, miss);
  vec2 at = inBake(uv);
  vec4 au = mix(texture(uAuroraA, at), texture(uAuroraB, at), uMoment.w);
  vec3 col = vec3(0.0);
  if (edge > 0.0) {
    vec4 sky = texture(uSky, at);
    vec3 st = sky.a > 0.002 ? starTint(at * uRes, uTime) * sky.a : vec3(0.0);
    col = (sky.rgb + st) * smoothstep(0.001, 0.020, miss) + limb(miss, az);
  }
  if (edge < 1.0) {
    float t = -b - sqrt(max(h, 0.0));
    vec3 p = vec3(0.0, R, 0.0) + d * t;
    float mu = max(dot(p, -d), 0.0);
    vec4 g = mix(found(uGroundA, p, uMoment.x), found(uGroundB, p, uMoment.y), uMoment.z);
    vec3 green = vec3(0.028, 0.36, 0.19) * max(au.a - 0.05, 0.0);
    float dawn = exp(-abs(az - SUN) / 0.19) * smoothstep(0.17, 0.33, t);
    vec3 land = g.rgb + g.a * (green + vec3(1.0, 0.44, 0.18) * dawn * 1.5);
    // L'air s'épaissit vers l'horizon
    float haze = max(1.0 - exp(-0.050 / (mu + 0.012)), smoothstep(0.100, 0.035, mu));
    vec3 air = vec3(0.010, 0.032, 0.060) + green * 0.06 + limb(0.0, az) * 0.42;
    col = mix(mix(land, air, haze * haze), col, edge);
  }
  o = vec4(min(col + au.rgb, vec3(60.0)), 1.0);
}`;

/* ==========================================================================
   PROJETS : la pouponnière d'étoiles
   Volume parcouru une seule fois : piliers de poussière rongés par la lumière d'un jeune amas,
   gaz ionisé derrière, ombres portées dans le gaz. La profondeur est gardée pour la parallaxe.
   ========================================================================== */
const NURSERY = `
uniform vec3 uLamp;     // place de l'amas, qui éclaire tout
uniform float uWide;    // échelle des piliers, selon la largeur d'écran
const vec3 EYE = vec3(0.0, 0.0, -2.3);
`;
export const NURSERY_FS = `${HEAD}${SCREEN}${HASH}${NOISE}${PAIR}${NURSERY}
in vec2 vUv;
uniform int uSteps;
uniform int uShade;
float cone(vec3 p, vec3 a, vec3 b, float ra, float rb) {
  vec3 ba = b - a, pa = p - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h) - mix(ra, rb, h * h * (3.0 - 2.0 * h) * 0.55 + h * 0.45);
}
float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * k * 0.25;
}
vec3 at(float x, float y, float z) { return vec3(x * uAspect * 0.5, y, z); }
// Forme générale : distance signée, lisse
float shape(vec3 p) {
  float w = uWide;
  float d = cone(p, at(-1.02, -0.95, 0.02), at(-0.76, 0.24, -0.04), 0.23 * w, 0.040 * w);
  d = smin(d, cone(p, at(-0.88, -0.60, 0.05), at(-0.56, -0.06, 0.10), 0.11 * w, 0.022 * w), 0.09);
  d = smin(d, cone(p, at(1.00, -0.95, 0.10), at(0.82, 0.07, 0.06), 0.20 * w, 0.034 * w), 0.10);
  d = smin(d, cone(p, at(0.70, -0.80, 0.30), at(0.56, -0.20, 0.26), 0.12 * w, 0.026 * w), 0.10);
  d = smin(d, cone(p, at(-0.26, -0.95, 0.42), at(-0.20, -0.30, 0.38), 0.13 * w, 0.024 * w), 0.10);
  d = smin(d, p.y + 0.60 + 0.10 * sin(p.x * 2.3 + 1.0) + 0.06 * sin(p.x * 5.1 + p.z * 3.0), 0.20);
  return d;
}
// Relief : le vent de l'amas étire la matière, les creux se forment entre des nervures.
// bulk : les grandes formes, qui suffisent pour les ombres ; dust y ajoute les détails près de la surface
vec3 bW;
vec4 bC;
float bulk(vec3 p, float lod) {
  vec3 away = normalize(p - uLamp);
  float d = shape(p);
  if (d > 0.24) return d - 0.12;
  vec3 q = (p - away * dot(p, away) * 0.34) * vec3(1.0, 0.74, 1.0);   // fibres étirées par le vent
  // Chaque pilier garde son relief quand un écran plus ou moins large le déplace
  q.x -= 0.75 * (clamp(uAspect, 1.25, 2.6) * 0.5 - 0.889) * p.x / sqrt(p.x * p.x + 0.06);
  vec4 a = N(q * 1.10 + (uAspect < 1.1 ? 0.55 : 0.86), lod);
  bW = q + (a.rgb - 0.5) * 0.10;
  vec4 b = N(bW * 3.6 + 0.41, lod + 0.5);
  bC = N(bW * 9.5 + b.r * 0.24, lod + 1.6);
  return d + (a.r - 0.5) * 0.19 + (0.52 - b.r) * 0.078 + (0.44 - b.g) * 0.056 + (0.48 - bC.g) * 0.037;
}
float dust(vec3 p, float lod, out float fine) {
  float d = bulk(p, lod);
  fine = 0.0;
  if (d > 0.05) return d;
#ifdef ROUGH
  fine = bC.g;
  return d;
#endif
  vec4 e = N(bW * 23.0 + bC.r * 0.30, lod + 2.7);
  vec4 g = N(bW * 52.0 + e.r * 0.30, lod + 3.8);
  fine = bC.g * 0.42 + e.g * 0.35 + g.g * 0.23;
  return d + (0.48 - e.g) * 0.019 + (0.48 - g.g) * 0.0090;
}
float thick(float d) { return smoothstep(0.009, -0.032, d); }
// Lumière de l'amas qui parvient en p
float lit(vec3 p, float jit) {
  vec3 l = uLamp - p;
  float far = length(l);
  l /= far;
  float s = 0.0, t = 0.007 + 0.004 * jit;
  for (int i = 0; i < uShade; i++) {
    float d = bulk(p + l * t, 1.0);
    float st = clamp(d * 0.8, 0.0085, 0.12);
    s += thick(d) * st;
    t += st;
    if (t > far || s > 0.14 || d > 0.20) break;
  }
  return exp(-s * 40.0);
}
// Part d'une peau mince (centre c, épaisseur w) traversée entre deux points du rayon
float erf(float x) { float y = x * x; return sign(x) * sqrt(1.0 - exp(-y * (1.2732 + 0.147 * y) / (1.0 + 0.147 * y))); }
float shell(float a, float b, float c, float w) {
  a = (a - c) / w;
  b = (b - c) / w;
  return abs(b - a) < 0.02 ? exp(-a * a) : 0.8862 * (erf(b) - erf(a)) / (b - a);
}
void main() {
  vec2 s = toS(outBake(vUv));
  vec3 d = normalize(vec3(s, 0.0) - EYE);
  float j = h12(gl_FragCoord.xy + uFrom);
  float t = 1.55 / d.z, end = 3.7 / d.z;
  float T = 1.0, zSum = 0.0, zW = 0.0, was = 1.0, from = t;
  vec3 L = vec3(0.0);
  for (int i = 0; i < uSteps; i++) {
    vec3 p = EYE + d * t;
    float fine, sd = dust(p, 0.0, fine);
#ifndef ROUGH
    if (was > 0.010 && sd < 0.002) {
      // Entrée dans un relief après un grand pas : on retrouve l'endroit exact de la surface
      for (int k = 0; k < 3; k++) {
        float m = mix(from, t, clamp((was - 0.0025) / (was - sd), 0.1, 0.9));
        float g, sm = dust(EYE + d * m, 0.0, g);
        if (sm > 0.0025) { from = m; was = sm; }
        else { t = m; sd = sm; fine = g; }
      }
      p = EYE + d * t;
    }
#endif
    float dt = min(clamp(abs(sd - 0.0025) * 0.36, 0.0019, 0.060), end - t);
    if (dt <= 0.0) break;
    vec3 l = uLamp - p;
    float far2 = dot(l, l);
    vec3 ld = l / sqrt(far2);
    float power = 0.27 / (0.24 + far2);

    // Gaz ionisé : volutes bleues, plus chaudes près des piliers, creusées par leurs ombres
    vec3 pg = p + d * dt * j;
    vec3 g = pg * vec3(0.55, 0.55, 0.40) + 0.27;
    vec3 a0 = N(g, 0.0).rgb;
    vec4 b = N(g * 2.3 + (a0 - 0.5) * 0.55, 0.0);
    vec4 h = N(g * 6.1 + b.rgb * 0.40, 0.5);
    float gas = smoothstep(0.41, 0.78, a0.r * 0.52 + b.r * 0.32 + h.r * 0.16) * (0.08 + 2.9 * b.g * h.g) * smoothstep(-0.75, 0.25, pg.z);

    // L'éclairage se mesure là où le rayon traverse la peau, pas au bout du pas
    bool skinned = min(sd, was) < 0.026;
    float seg = t - from, x = was > sd ? clamp((0.0025 - sd) / (was - sd), 0.0, 1.0) : 0.0;
    vec3 pl = skinned ? p - d * seg * x : pg;
    float light = skinned || gas > 0.003 ? lit(pl, j) : 0.0;
    if (skinned) {
      float sl = mix(sd, was, x), k = light;
      float f2, face = clamp((dust(pl + ld * 0.0075, 0.3, f2) - sl) / 0.0075, 0.0, 1.0);
      // La lumière faiblit en descendant : le pied des piliers reste dans la pénombre
      k *= 0.16 + 0.84 * smoothstep(-0.66, -0.04, pl.y);
      // Front d'ionisation : une peau mince et brillante, sur la face tournée vers l'amas.
      // Vue par la tranche, elle s'accumule : les bords s'allument.
      float glow = face * k * power * seg;
      float skin = shell(was, sd, 0.0015, 0.0040) * glow * (0.28 + 1.4 * fine);
      float mist = shell(was, sd, 0.0115, 0.0090) * glow;
      L += T * (mix(vec3(1.00, 0.27, 0.070), vec3(1.00, 0.56, 0.28), smoothstep(0.34, 0.78, fine)) * skin * 235.0 + vec3(0.16, 0.58, 0.95) * mist * 26.0);
      float a = 1.0 - exp(-thick(sd) * dt * 115.0);
      float vein = smoothstep(0.32, 0.68, fine);
      vec3 tint = mix(vec3(0.17, 0.034, 0.024), vec3(0.98, 0.36, 0.11), vein) * mix(vec3(0.80, 0.52, 0.72), vec3(1.0), smoothstep(-0.45, 0.20, pl.y));
      vec3 c = tint * k * power * (0.10 + 1.15 * face);
      // Ombres : poussière brune, à peine bleuie par le gaz
      c += (0.20 + 1.1 * vein) * exp(-max(-sd, 0.0) / 0.026) * vec3(0.0125, 0.0092, 0.0125);
      L += T * a * c;
      zSum += T * a * p.z; zW += T * a;
      T *= 1.0 - a;
      if (T < 0.012) break;
    }
    if (gas > 0.003) {
      float k = 0.16 + 0.84 * light;
      vec3 cg = mix(vec3(0.022, 0.120, 0.46), vec3(0.060, 0.50, 0.66), smoothstep(0.38, 0.66, b.r));
      cg = mix(cg, vec3(0.80, 0.30, 0.20), 0.50 * exp(-max(sd, 0.0) / 0.06));
      float glow = 0.05 + 1.35 * power * power + 0.20 * power;
      L += T * cg * gas * k * glow * dt * 1.25;
      T *= exp(-gas * dt * 0.35);
    }
    was = sd;
    from = t;
    t += dt;
  }
  float z = zW > 0.02 ? mix(1.1, zSum / zW, min(zW * 1.4, 1.0)) : 1.1;
  save(vec4(L, z), vec4(T, 0.0, 0.0, 1.0));
}`;

export const PROJETS_FS = `${HEAD}${SCREEN}${HASH}${NOISE}${STARS}${SOFT}${NURSERY}
in vec2 vUv;
out vec4 o;
uniform sampler2D uSky;
uniform sampler2D uRough;
uniform sampler2D uRoughT;
uniform sampler2D uFineImg;
uniform sampler2D uFineT;
uniform vec2 uRes;
uniform float uTime;
uniform vec2 uCam;
uniform float uSharp;
vec4 image(vec2 uv) {
  vec4 a = texture(uFineImg, uv);
  return uSharp < 1.0 ? mix(texture(uRough, uv), a, uSharp) : a;
}
void main() {
  // Parallaxe : chaque point glisse selon sa profondeur
  vec2 uv = vUv, asp = vec2(uAspect, 1.0);
  float z = 1.1;
  vec2 at = inBake(uv);
  for (int i = 0; i < 3; i++) {
    z = image(at).a;
    at = inBake(uv + uCam * (0.30 + 0.70 * smoothstep(1.2, -0.2, z)) / asp);
  }
  vec4 c = texture(uFineImg, at);
  float T = texture(uFineT, at).r;
  if (uSharp < 1.0) {
    c = mix(soft(uRough, at), c, uSharp);
    T = mix(soft(uRoughT, at).r, T, uSharp);
  }
  // Le gaz s'écoule loin de l'amas : deux copies décalées, en fondu
  float gasy = smoothstep(0.35, 0.95, c.a);
  if (gasy > 0.01) {
    vec2 s = toS(uv), away = normalize(s - uLamp.xy * 0.62 + 0.0001);
    vec2 curl = N(vec3(s * 0.8, uTime * 0.004), 1.0).rg - 0.5;
    vec2 flow = (away * 0.6 + curl * 2.2) * 0.020 / asp;
    float p1 = fract(uTime * 0.035), p2 = fract(uTime * 0.035 + 0.5);
    vec4 a = image(at - flow * p1), b = image(at - flow * p2);
    vec4 m = mix(a, b, abs(p1 * 2.0 - 1.0));
    c.rgb = mix(c.rgb, m.rgb, gasy * smoothstep(0.2, 0.8, m.a));
  }
  vec4 sky = texture(uSky, inBake(uv + uCam * 0.22 / asp));
  vec3 col = c.rgb + (sky.rgb + starTint(inBake(uv + uCam * 0.22 / asp) * uRes, uTime) * sky.a) * T;
  o = vec4(min(col, vec3(60.0)), 1.0);
}`;

/* --------------------------------------------------------------------------
   Étincelles : étoiles proches aux fines aigrettes et poussières en suspension
   -------------------------------------------------------------------------- */
export const SPARK_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec4 aPos;   // x, y (écran), profondeur (0 loin, 1 tout près), taille
layout(location = 1) in vec4 aCol;   // couleur, genre (0 poussière, 1 étoile)
layout(location = 2) in vec4 aMove;  // dérive x, y, phase, vitesse du scintillement
uniform float uAspect, uTime, uSize;
uniform vec2 uCam;
out vec4 vCol;
out float vKind;
void main() {
  vec2 p = aPos.xy + aMove.xy * uTime - uCam * mix(0.25, 1.9, aPos.z);
  if (aCol.w < 0.5) {
    p += vec2(sin(uTime * 0.21 + aMove.z), cos(uTime * 0.17 + aMove.z * 1.7)) * 0.012;
    vec2 span = vec2(uAspect * 1.1, 1.1);
    p = mod(p + span * 0.5, span) - span * 0.5;
  }
  float tw = 0.80 + 0.20 * sin(uTime * aMove.w + aMove.z * 6.0);
  vCol = vec4(aCol.rgb * tw, 1.0);
  vKind = aCol.w;
  gl_Position = vec4(p / vec2(uAspect, 1.0) * 2.0, 0.0, 1.0);
  gl_PointSize = aPos.w * uSize;
}`;
export const SPARK_FS = `${HEAD}
in vec4 vCol;
in float vKind;
out vec4 o;
void main() {
  vec2 d = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(d, d);
  if (r2 > 1.0) discard;
  float edge = (1.0 - r2) * (1.0 - r2);
  float a;
  if (vKind > 0.5) {
    // Cœur, halo et six aigrettes, comme dans un télescope
    a = 0.0030 / (r2 + 0.0011) + 0.020 / (r2 * 6.0 + 0.10);
    for (int i = 0; i < 3; i++) {
      float t = 0.5236 + float(i) * 1.0472;
      vec2 u = vec2(cos(t), sin(t));
      float along = abs(dot(d, u)), side = dot(d, vec2(-u.y, u.x));
      a += 0.42 * exp(-side * side * 5200.0) * exp(-along * 6.5);
    }
  } else a = 0.10 * smoothstep(1.0, 0.55, r2);
  o = vec4(vCol.rgb * a * edge, 1.0);
}`;

/* ==========================================================================
   STACK : ce qui reste d'une étoile qui a explosé
   Le volume est calculé une fois, en deux couches (devant et derrière le pulsar), chacune avec
   sa profondeur moyenne : la lumière du pulsar peut ensuite les parcourir en trois dimensions.
   ========================================================================== */
const REMNANT = `
uniform vec2 uHeart;    // place du pulsar à l'écran
uniform vec2 uSpan;     // demi-axes de la coquille
const vec3 SPIN = vec3(0.4056, 0.7912, -0.4577);  // axe de rotation du pulsar
`;
export const REMNANT_FS = `${HEAD}${SCREEN}${HASH}${NOISE}${PAIR}${REMNANT}
in vec2 vUv;
uniform int uSteps;
void main() {
  vec2 s = toS(outBake(vUv)) - uHeart;
  float j = h12(gl_FragCoord.xy + uFrom);
  vec3 ax = vec3(uSpan, min(uSpan.x, uSpan.y) * 1.15);
  const float TILT = -0.16;
  vec2 e = rot(s, -TILT) / ax.xy;
  float in2 = 1.75 - dot(e, e);
  vec3 L[2] = vec3[2](vec3(0.0), vec3(0.0));
  vec2 zs[2] = vec2[2](vec2(0.0), vec2(0.0));
  if (in2 > 0.0) {
    float half1 = sqrt(in2) * ax.z, dt = 2.0 * half1 / float(uSteps);
    for (int i = 0; i < uSteps; i++) {
      float z = -half1 + dt * (float(i) + j);
      vec3 p = vec3(s, z);
      vec3 u = vec3(rot(s, -TILT), z) / ax;                    // coquille ramenée à une sphère
      float r = length(u);
      vec3 dir = u / max(r, 0.001);
      vec4 big = N(dir * 0.31 + 0.2, 0.0), mid = N(dir * 0.83 + 0.6, 0.0);
      r *= 1.0 + (big.r - 0.5) * 0.42 + (mid.r - 0.5) * 0.20;  // contour irrégulier
      if (r > 1.12) continue;
      vec3 w = p * 0.92 + (N(p * 0.55 + 0.4, 0.0).rgb - 0.5) * 0.34;
      w -= dir * r * 0.10;                                     // filaments étirés vers le centre
      vec4 a = N(w, 0.0), b = N(w * 2.35 + 0.31 + a.r * 0.18, 0.4), c = N(w * 5.7 + 0.77 + b.r * 0.22, 1.2), d = N(w * 14.0 + 0.13 + c.r * 0.25, 2.4);
      float shell = smoothstep(0.60, 0.90, r) * smoothstep(1.10, 0.97, r);
      float cage = smoothstep(0.22, 0.70, r) * smoothstep(1.08, 0.86, r);
      // Nappes vues par la tranche et filaments, là où deux nappes se croisent
      float gap = smoothstep(0.36, 0.62, N(p * 0.70 + 0.55, 0.0).r);           // de grands vides
      float veil = pow(smoothstep(0.58, 0.98, b.g), 3.0) * (0.20 + 1.5 * c.g);
      float wire = pow(smoothstep(0.52, 0.96, a.g), 2.0) * pow(smoothstep(0.55, 0.97, b.g), 2.0) * (0.15 + 3.0 * pow(c.g, 3.0));
      float hair = pow(smoothstep(0.58, 0.97, c.g), 2.6) * pow(smoothstep(0.50, 0.94, d.g), 2.0) * smoothstep(0.34, 0.70, a.g);
      float rim = exp(-pow((r - 1.0 + 0.05 * c.r) / 0.026, 2.0)) * (0.05 + 1.8 * veil + 0.35 * b.g * c.g);
      vec3 hot = mix(vec3(1.00, 0.20, 0.24), vec3(1.00, 0.46, 0.16), smoothstep(0.38, 0.62, mid.g));
      vec3 cold = mix(vec3(0.05, 0.62, 0.74), vec3(0.12, 0.90, 0.72), smoothstep(0.40, 0.62, big.b));
      vec3 tint = mix(cold, hot, smoothstep(0.84, 1.06, r + (a.r - 0.5) * 0.62));
      vec3 em = tint * gap * (shell * (veil * 0.50 + wire * 4.4 + hair * 2.4) + cage * (wire * 1.7 + hair * 0.62));
      em += mix(hot, vec3(1.0, 0.34, 0.46), 0.4) * rim * (0.3 + 0.7 * gap) * 0.85;
      // Lueur bleue du vent du pulsar, en longues traînées
      float soft = exp(-r * r * 4.6) * (0.14 + 1.9 * pow(a.g * b.g, 1.5));
      em += mix(vec3(0.07, 0.20, 0.85), vec3(0.12, 0.58, 1.0), exp(-r * 3.0)) * soft * 0.17;
      em += vec3(0.020, 0.050, 0.110) * smoothstep(1.05, 0.2, r) * 0.14;
      int k = z < 0.0 ? 0 : 1;
      L[k] += em * dt;
      float g = dot(em, vec3(0.33)) * dt;
      zs[k] += vec2(z * g, g);
    }
  }
  // Devant puis derrière : lumière, profondeur
  save(vec4(L[0], zs[0].x / max(zs[0].y, 0.00001)), vec4(L[1] * 0.85, zs[1].x / max(zs[1].y, 0.00001)));
}`;

export const STACK_FS = `${HEAD}${SCREEN}${HASH}${NOISE}${STARS}${SOFT}${REMNANT}
in vec2 vUv;
out vec4 o;
uniform sampler2D uSky;
uniform sampler2D uRough0;
uniform sampler2D uRough1;
uniform sampler2D uFine0;
uniform sampler2D uFine1;
uniform vec2 uRes;
uniform float uTime;
uniform vec2 uCam;
uniform float uSharp;
const float LIGHT = 0.34;   // vitesse de la lumière du pulsar, en hauteurs d'écran par seconde
vec3 frameX, frameY;
// Direction du faisceau à l'instant t : il tourne autour de l'axe, incliné comme un phare
vec3 beam(float t) {
  float a = t * 0.62;
  return normalize(SPIN * 0.42 + (frameX * cos(a) + frameY * sin(a)) * 0.91);
}
// La lumière met du temps à arriver : chaque filament s'allume selon sa distance
float sweep(vec3 p) {
  float r = length(p), late = uTime - r / LIGHT;
  float b = abs(dot(p / max(r, 0.02), beam(late)));
  float flash = pow(b, 26.0) * 2.4 + pow(b, 6.0) * 0.55;
  float x = fract(r * 0.95 - uTime * LIGHT * 0.95 * 0.55);
  float ring = exp(-pow((x - 0.5) / 0.055, 2.0)) * exp(-r * 1.1);
  return 0.72 + flash * exp(-r * 0.9) + ring * 1.15;
}
vec4 layer(sampler2D rough, sampler2D fine, vec2 at) {
  vec4 a = texture(fine, at);
  return uSharp < 1.0 ? mix(soft(rough, at), a, uSharp) : a;
}
void main() {
  frameX = normalize(cross(SPIN, vec3(0.0, 0.0, 1.0)));
  frameY = cross(SPIN, frameX);
  vec2 asp = vec2(uAspect, 1.0);
  vec2 s = toS(vUv) + uCam - uHeart;
  vec4 sky = texture(uSky, inBake(vUv + uCam * 0.30 / asp));
  vec3 col = sky.rgb + starTint(inBake(vUv + uCam * 0.30 / asp) * uRes, uTime) * sky.a;
  vec4 back = layer(uRough1, uFine1, inBake(vUv + uCam * 0.72 / asp));
  vec4 front = layer(uRough0, uFine0, inBake(vUv + uCam * 1.45 / asp));
  col = col * (1.0 - 0.35 * clamp(dot(front.rgb, vec3(0.5)), 0.0, 1.0)) + back.rgb * sweep(vec3(s, back.a));

  // Vent du pulsar : anneaux dans le plan de son équateur
  float r2 = dot(s, s);
  if (r2 < 0.16) {
    vec3 q = vec3(s, -dot(SPIN.xy, s) / SPIN.z);
    float r = length(q), a = atan(dot(q, frameY), dot(q, frameX));
    float n1 = N(vec3(cos(a) * 0.12, sin(a) * 0.12, r * 1.4 - uTime * 0.045), 0.0).r;
    float n2 = N(vec3(cos(a) * 0.34, sin(a) * 0.34, r * 3.2 - uTime * 0.110), 0.0).g;
    float boost = 1.0 + 0.62 * cos(a - 2.3);                    // côté qui vient vers nous
    float ring = exp(-pow((r - 0.074) / 0.0065, 2.0)) * 1.25;
    float torus = exp(-pow((r - 0.158 - 0.02 * (n1 - 0.5)) / 0.034, 2.0)) * (0.20 + 1.5 * n2 * n2) * 1.1;
    float wisp = smoothstep(0.05, 0.10, r) * exp(-r * 9.0) * pow(0.5 + 0.5 * sin(r * 128.0 - uTime * 1.5 + n1 * 7.0), 3.0) * 1.3;
    col += (vec3(0.50, 0.92, 1.0) * (ring + wisp) + vec3(0.20, 0.55, 1.0) * torus) * boost * 0.62 * smoothstep(0.16, 0.07, r2);
  }
  // Jets, le long de l'axe
  vec2 ax = normalize(SPIN.xy);
  float along = dot(s, ax), side = dot(s, vec2(-ax.y, ax.x)), far = abs(along);
  if (far < 0.62) {
    side += (sin(along * 11.0 - uTime * 0.45) * 0.10 + sin(along * 27.0 + uTime * 0.8) * 0.035) * far * far;
    float wide = 0.0032 + far * 0.050;
    float knots = N(vec3(along * 1.6 - sign(along) * uTime * 0.055, side * 2.4, 0.3), 0.0).r;
    float jet = exp(-side * side / (wide * wide)) * exp(-far * 7.5) * (0.25 + 2.0 * smoothstep(0.36, 0.70, knots)) * smoothstep(0.0, 0.03, far);
    col += vec3(0.42, 0.80, 1.0) * jet * (along > 0.0 ? 1.25 : 0.70) * 1.15;
  }
  // Le pulsar : un point, son halo, et l'éclat quand le faisceau passe sur nous
  float eye = pow(max(-beam(uTime).z, 0.0), 10.0);
  col += vec3(0.70, 0.93, 1.0) * (0.00016 / (r2 + 0.000016) * (0.55 + 1.6 * eye) + exp(-r2 / 0.0040) * (0.30 + 0.5 * eye) + exp(-r2 / 0.05) * 0.055);
  col += front.rgb * sweep(vec3(s, front.a));
  o = vec4(min(col, vec3(60.0)), 1.0);
}`;

/* ==========================================================================
   PARCOURS : le fleuve d'étoiles de la Voie lactée, et une géante à anneaux au bout du chemin
   ========================================================================== */
/* Le fleuve est un volume traversé d'avant en arrière : nuages d'étoiles et poussière s'y mêlent,
   chaque plan éclaire ou voile les suivants. Alpha : densité d'étoiles visibles à cet endroit. */
export const RIVER_FS = `${HEAD}${SCREEN}${NOISE}
in vec2 vUv;
out vec4 o;
uniform vec4 uWay;      // direction, décalage, largeur, place du cœur
uniform int uSteps;
const vec3 EXT = vec3(0.62, 1.0, 1.52);  // la poussière arrête surtout le bleu : ce qui la traverse rougit
// Nébuleuses où naissent des étoiles : place le long du fleuve, écart, rayon, part de bleu
const vec4 SITE[11] = vec4[11](
  vec4(-0.90, 0.45, 0.034, 0.1), vec4(-0.66, -0.75, 0.052, 0.3), vec4(-0.45, 0.80, 0.026, 0.0), vec4(-0.27, -0.42, 0.040, 0.2),
  vec4(-0.05, 0.62, 0.050, 0.0), vec4(0.09, -0.55, 0.030, 0.5), vec4(0.24, 0.20, 0.042, 0.1), vec4(0.41, -0.62, 0.055, 0.2),
  vec4(0.56, 0.55, 0.030, 0.6), vec4(0.74, -0.15, 0.046, 0.1), vec4(0.95, 0.35, 0.036, 0.3));
void main() {
  vec2 s = toS(outBake(vUv)), w = rot(s, -uWay.x) - vec2(0.0, uWay.y);
  w.y += (N(vec3(w.x * 0.42, 0.3, 0.7), 0.0).r - 0.5) * uWay.z * 0.9;
  float W = uWay.z, y = w.y / W, bx = (w.x - uWay.w) / 0.44, y2 = y * y;
  float bulge = exp(-bx * bx - y2 * 0.42), core = exp(-bx * bx * 5.0 - y2 * 1.9);
  float body = exp(-y2 * 1.05) * 0.60 + exp(-y2 * 0.20) * 0.17, halo = exp(-y2 * 0.42);
  vec3 L = vec3(0.0), T = vec3(1.0), mid = vec3(1.0);
  float dt = 1.0 / float(uSteps), jit = h12(gl_FragCoord.xy), seen = 0.0;
  vec3 hue = mix(vec3(0.42, 0.56, 1.00), vec3(1.00, 0.70, 0.42), clamp(bulge * 1.45 + 0.10, 0.0, 1.0));
  for (int i = 0; i < uSteps; i++) {
    float z = (float(i) + jit) * dt;
    vec3 p = vec3(w * (0.72 + 0.80 * z), 0.12 + z * 0.55);
    vec4 a = N(p * vec3(0.95, 1.55, 1.0), 0.0);
    vec4 b = N(p * vec3(2.3, 3.2, 2.3) + a.r * 0.10, 0.0);
    vec4 c = N(p * 6.3 + b.r * 0.06, 0.4);
    vec4 d = N(p * 16.0 + 0.3, 1.5);
    // Poussière : une grande faille au milieu, des langues qui s'en échappent, effilées en filaments
    float lane = y - 0.04 - (a.b - 0.5) * 0.9;
    float fil = b.g * 0.30 + c.g * 0.42 + d.g * 0.28;
    float f = a.r * 0.36 + b.r * 0.28 + c.r * 0.20 + d.r * 0.16 + (fil - 0.34) * 0.16;
    float dens = max(f - 0.555 + 0.125 * exp(-lane * lane * 3.4) + 0.012 * halo, 0.0) * (0.16 + 4.2 * fil * fil) * halo;
    // Nuages d'étoiles
    float cl = smoothstep(0.34, 0.68, N(p * vec3(0.75, 1.25, 0.8) + 0.45, 0.0).r * 0.7 + b.r * 0.3);
    float light = (body * (0.22 + 1.75 * cl) + bulge * (0.55 + 0.75 * cl) + core * 1.7) * smoothstep(-0.05, 0.40, z);
    L += T * hue * light * dt;
    L += T * vec3(1.0, 0.56, 0.32) * dens * (bulge * 0.8 + core + body * 0.25) * dt * 1.6;   // la poussière diffuse un peu de lumière
    seen += dot(T, vec3(0.34)) * light * dt;
    T *= exp(-dens * dt * 66.0 * EXT);
    if (z < 0.55) mid = T;
  }
  vec4 n1 = N(vec3(w * 4.6 + 0.2, 0.33), 0.0), n2 = N(vec3(w * 12.5 + n1.r * 0.08, 0.61), 0.6), n3 = N(vec3(w * 31.0, 0.17), 1.6);
  vec3 col = L * 0.80 * (0.74 + 0.52 * N(vec3(w * 58.0, 0.71), 1.2).a);
  float tex2 = 0.42 + 1.0 * n2.g * n2.g + 0.7 * n3.g * n2.g, veil2 = 1.0 - 0.62 * smoothstep(0.52, 0.80, n2.r * 0.45 + n1.r * 0.35 + n3.r * 0.20);
  for (int k = 0; k < 11; k++) {
    vec4 S = SITE[k];
    vec2 q = (w - vec2(S.x, S.y * W)) / S.z;
    float far = dot(q, q);
    if (far > 14.0) continue;
    q += (n1.rb - 0.5) * 1.5 + (n2.rb - 0.5) * 0.7;
    float r2 = dot(q, q);
    vec3 gas = vec3(1.00, 0.15, 0.27) * (exp(-r2 * 0.95) + 0.22 * exp(-sqrt(far) * 1.5)) * tex2 * 0.55 + vec3(1.00, 0.55, 0.58) * exp(-r2 * 4.0) * (0.5 + n2.g) * 0.80;
    gas += vec3(0.18, 0.42, 1.00) * S.w * exp(-dot(q - vec2(1.1, 0.6), q - vec2(1.1, 0.6)) * 0.55) * (0.3 + n2.g) * 0.55;
    col += gas * veil2 * mix(vec3(0.35), vec3(1.0), mid) * exp(-far * 0.10);
  }
  // Lueur du ciel profond
  float mist = N(vec3(s * 0.55 + 0.2, 0.4), 0.0).r * 0.6 + N(vec3(s * 1.4 + 0.6, 0.8), 0.0).r * 0.4;
  col += vec3(0.0020, 0.0020, 0.0058) + vec3(0.015, 0.008, 0.040) * smoothstep(0.42, 0.72, mist) * 0.6;
  o = vec4(col, 0.16 + 3.4 * seen);
}`;

/* Étoiles du fleuve, d'autant plus serrées que l'endroit est lumineux. Codées en racine carrée (8 bits). */
export const GRAINS_FS = `${HEAD}${SCREEN}${HASH}${STARS}
in vec2 vUv;
out vec4 o;
uniform sampler2D uRough;
uniform vec2 uRes;
uniform float uPR;
void main() {
  vec2 px = vUv * uRes;
  float dens = texture(uRough, vUv).a;
  // Poussière d'étoiles : au cœur du fleuve, elles sont trop serrées pour être séparées
  float st = 0.34 * max(dens - 0.3, 0.0) * pow(hash3(ivec3(px, 77)).x, 7.0);
  st += stars(px, 2.7 * uPR, 0.22 * dens, 0.26, 3, uPR) + stars(px, 4.6 * uPR, 0.24 * dens, 0.34, 7, uPR)
           + stars(px, 10.0 * uPR, 0.28 * dens, 0.40, 11, uPR) + stars(px, 29.0 * uPR, 0.24 + 0.10 * dens, 1.0, 23, uPR)
           + stars(px, 97.0 * uPR, 0.30, 3.2, 29, uPR);
  o = vec4(sqrt(min(st, 9.0) / 9.0), 0.0, 0.0, 1.0);
}`;

export const PARCOURS_FS = `${HEAD}${SCREEN}${HASH}${NOISE}${STARS}${SOFT}
in vec2 vUv;
out vec4 o;
uniform sampler2D uRough;
uniform sampler2D uFineImg;
uniform sampler2D uStars;
uniform vec2 uRes;
uniform float uTime;
uniform vec2 uCam;
uniform float uSharp;
uniform vec3 uPlanet;    // centre à l'écran, rayon
const vec3 SUN = vec3(-0.6963, 0.5063, -0.5087);
const vec3 POLE = vec3(-0.3076, 0.8923, -0.3303);  // axe de la planète, normale des anneaux
const float IN = 1.32, OUT = 2.38;
vec3 px3, pz3;
// Densité des anneaux : bandes, sillons et la grande division
float ring(float r, float soft) {
  float x = (r - IN) / (OUT - IN);
  if (x < 0.0 || x > 1.0) return 0.0;
  float a = N(vec3(r * 0.50, 0.21, 0.4), soft).r, b = N(vec3(r * 2.1, 0.63, 0.7), soft + 1.0).r, c = N(vec3(r * 7.3, 0.35, 0.1), soft + 2.0).r;
  float d = 0.12 + 1.05 * smoothstep(0.32, 0.68, a * 0.6 + b * 0.4) * (0.40 + 0.75 * b) + 0.85 * (c - 0.5) + 0.40 * (N(vec3(r * 23.0, 0.77, 0.9), soft + 3.0).r - 0.5);
  d *= smoothstep(0.0, 0.10, x) * smoothstep(1.0, 0.975, x);
  d *= 1.0 - 0.94 * exp(-pow((x - 0.655) / 0.022, 2.0));
  d *= 1.0 - 0.80 * exp(-pow((x - 0.885) / 0.006, 2.0));
  d *= mix(0.40, 1.0, smoothstep(0.10, 0.34, x));
  return clamp(d, 0.0, 1.0);
}
vec3 bands(vec3 n, float px) {
  // Repère qui tourne avec la planète
  float a = uTime * 0.012;
  vec3 q = vec3(dot(n, px3), dot(n, POLE), dot(n, pz3));
  q.xz = rot(q.xz, a);
  float lod = log2(max(px * 128.0 * 0.55, 0.001));
  float lat = q.y;
  vec3 w1 = N(vec3(q.xz * 0.55, lat * 1.9) + 0.3, lod).rgb - 0.5;
  // Les bandes se frottent : le vent change de sens avec la latitude
  float shear = sin(lat * 19.0) * 0.5;
  q.xz = rot(q.xz, shear * 0.10);
  vec3 w2 = N(vec3(q.xz * 1.5, lat * 5.5) + w1 * 0.16 + 0.1, lod + 1.5).rgb - 0.5;
  vec3 w3 = N(vec3(q.xz * 4.2, lat * 15.0) + w2 * 0.30 + 0.6, lod + 3.0).rgb - 0.5;
  float y = lat + w1.r * 0.050 + w2.r * 0.044 + w3.r * 0.020;
  float b1 = N(vec3(y * 0.86 + 0.07, 0.11, 0.37), 0.0).r, b2 = N(vec3(y * 2.7, 0.47, 0.83), 0.5).r, b3 = N(vec3(y * 8.5, 0.29, 0.51), 1.5).r;
  float t = smoothstep(0.32, 0.68, b1 * 0.44 + b2 * 0.36 + b3 * 0.20 + w3.r * 0.10 + w2.r * 0.06);
  vec3 c = mix(vec3(0.080, 0.036, 0.190), vec3(0.270, 0.140, 0.500), smoothstep(0.02, 0.36, t));
  c = mix(c, vec3(0.62, 0.36, 0.62), smoothstep(0.34, 0.64, t));
  c = mix(c, vec3(0.94, 0.66, 0.62), smoothstep(0.62, 0.98, t));
  c *= 0.92 + 0.42 * w2.r + 0.34 * w3.r + 0.10 * w3.g;
  c = mix(c, vec3(0.20, 0.13, 0.36), smoothstep(0.62, 0.98, abs(lat)) * 0.72);   // pôles plus sombres
  // Tempête ovale
  vec2 e = vec2(atan(q.z, q.x) + 1.9, lat + 0.36);
  e.x -= TAU * floor(e.x / TAU + 0.5);
  float st = length(e * vec2(1.0, 2.3)) + w3.r * 0.05;
  c = mix(c, vec3(0.86, 0.38, 0.40) * (0.90 + 0.16 * sin(st * 70.0 + w3.r * 9.0)), smoothstep(0.17, 0.11, st) * 0.80);
  c = mix(c, vec3(0.96, 0.76, 0.76), exp(-pow((st - 0.172) / 0.016, 2.0)) * 0.40);
  return c;
}
vec4 ball(vec2 q, float r, vec3 tint, float px) {
  float d = length(q);
  if (d > r + px) return vec4(0.0);
  vec3 n = vec3(q, -sqrt(max(r * r - d * d, 0.0))) / r;
  float crater = N(n * 0.9 + tint, 0.0).b * 0.6 + N(n * 2.7 + tint, 0.5).b * 0.4;
  return vec4(tint * (0.55 + 0.9 * crater) * max(dot(n, SUN), 0.0) * 1.1 + tint * 0.004, 1.0) * smoothstep(r + px, r - px, d);
}
void main() {
  px3 = normalize(cross(POLE, vec3(0.0, 0.0, 1.0)));
  pz3 = cross(px3, POLE);
  vec2 asp = vec2(uAspect, 1.0), at = inBake(vUv + uCam * 0.35 / asp);
  vec3 sky = texture(uFineImg, at).rgb;
  if (uSharp < 1.0) sky = mix(soft(uRough, at).rgb, sky, uSharp);
  float st = texture(uStars, at).r;
  vec3 col = sky + starTint(at * uRes, uTime) * st * st * 9.0;

  vec2 q = (toS(vUv) + uCam * 1.25 - uPlanet.xy) / uPlanet.z;
  float px = 1.0 / (uRes.y * uPlanet.z), d2 = dot(q, q);
  if (d2 < OUT * OUT * 1.02) {
    // Deux lunes : l'une devant les anneaux, l'autre au loin
    float m = uTime * 0.010;
    vec4 far = ball(q - vec2(-1.62 + 0.02 * sin(m), 1.18), 0.052, vec3(0.62, 0.58, 0.66), px);
    col = mix(col, far.rgb, far.a);
    // Anneaux : point du plan, ombre de la planète, lumière diffusée
    vec3 p = vec3(q, -dot(POLE.xy, q) / POLE.z);
    float r = length(p), dens = 0.0;
    vec3 ice = vec3(0.0);
    if (r > IN && r < OUT) {
      dens = ring(r, log2(max(px / abs(POLE.z) * 64.0, 0.5)));
      float b = dot(p, SUN), miss = sqrt(max(dot(p, p) - b * b, 0.0));
      float sun = b > 0.0 ? 1.0 : smoothstep(0.985, 1.035, miss);
      float grain = 0.88 + 0.24 * N(vec3(p.x * 7.0, r * 9.0, p.z * 7.0), 1.0).a;
      vec3 tint = mix(vec3(0.42, 0.28, 0.52), vec3(0.94, 0.76, 0.72), smoothstep(0.15, 0.95, dens));
      tint = mix(tint, vec3(0.62, 0.50, 0.86), 0.45 * smoothstep(1.75, 2.35, r));
      ice = tint * (sun * (0.30 + 0.62 * dens) + 0.006) * grain;
    }
    bool front = p.z < 0.0;
    if (!front) col = mix(col, ice, dens * 0.92);
    if (d2 < 1.0 + 12.0 * px) {
      float d = sqrt(d2), z = -sqrt(max(1.0 - d2, 0.0));
      vec3 n = vec3(q, z);
      float mu = -z, l = dot(n, SUN);
      // Ombre des anneaux sur les nuages
      float k = -dot(n, POLE) / dot(SUN, POLE), shade = 1.0;
      if (k > 0.0) shade = 1.0 - 0.86 * ring(length(n + SUN * k), 1.5);
      float day = smoothstep(-0.10, 0.32, l) * (0.30 + 0.70 * max(l, 0.0));
      vec3 c = bands(n, px / max(mu, 0.12)) * (day * shade * 1.70 + 0.0050 + 0.014 * smoothstep(0.2, -0.5, l) * smoothstep(0.0, 0.7, abs(n.y)));
      // Air : liseré lumineux côté jour, rougeoiement au crépuscule
      float air = pow(1.0 - mu, 3.2);
      c = mix(c, vec3(0.62, 0.52, 1.0) * smoothstep(-0.25, 0.55, l) * 0.62, air * 0.72);
      c += vec3(1.0, 0.36, 0.26) * exp(-pow((l + 0.02) / 0.10, 2.0)) * 0.045;
      col = mix(col, c, smoothstep(1.0 + px, 1.0 - px, d));
    }
    // Halo de l'atmosphère, juste au-dessus du bord
    float rim = sqrt(d2) - 1.0;
    if (rim > 0.0) col += vec3(0.46, 0.36, 1.0) * exp(-rim / 0.018) * smoothstep(-0.35, 0.65, dot(normalize(q), normalize(SUN.xy))) * 0.34;
    if (front) col = mix(col, ice, dens * 0.92);
    vec4 near = ball(q - vec2(-1.28 + 0.03 * cos(m), -0.93), 0.034, vec3(0.80, 0.72, 0.70), px);
    col = mix(col, near.rgb, near.a);
  }
  o = vec4(min(col, vec3(60.0)), 1.0);
}`;
