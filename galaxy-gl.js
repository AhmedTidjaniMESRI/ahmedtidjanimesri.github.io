/**
 * Fond galactique en WebGL 2 (version 3).
 *
 * Pipeline, à chaque image :
 *  1. Galaxie : son disque (bras en spirale déformés par du bruit, poussière, régions HII,
 *     bulbe) est cuit une seule fois dans une texture haute résolution. Chaque image, le rayon
 *     de la caméra rencontre le plan du disque : la galaxie est inclinée, tourne lentement, et sa
 *     poussière absorbe la lumière des étoiles situées derrière elle.
 *  2. Scène HDR (pleine résolution) : ciel profond avec brume, étoiles lointaines (PSF de Moffat,
 *     piquants de diffraction sur les plus brillantes, scintillement, parallaxe souris),
 *     étoiles de la galaxie, bloom multi-niveaux et météores.
 *  3. Tonemapping ACES, sRGB, aberration chromatique (paliers hauts), vignettage et grain.
 *
 * La qualité suit le palier de perf.js. Repli sur galaxy.js (2D) si WebGL 2 manque, si le rendu
 * est logiciel, ou si l'image sort noire.
 */

import { getQuality, isSuspended, onPerfChange, reportFrame } from './perf.js';

/* --------------------------------------------------------------------------
   Réglages
   -------------------------------------------------------------------------- */
const GAL_D = 2.7; // distance de la galaxie (unités monde)
const GAL_S = 0.85; // rayon de la galaxie (unités monde)
const TILT = (50 * Math.PI) / 180; // inclinaison du disque (vue en ellipse)
const TAN = Math.tan((40 * Math.PI) / 360); // demi-champ vertical de 20°
const ROT_SPEED = 0.02; // rad/s : rotation lente de la galaxie
const SKY_MAX = 26000; // étoiles lointaines (maximum)
const GAL_MAX = 4500; // étoiles de la galaxie (maximum)
const HAZE_SIZE = 512; // résolution de la brume de fond

// Réglages par palier de perf.js. bake = résolution de la texture galactique.
const TIERS = {
  high: { neb: 0.6, bake: 1024, sky: 26000, gal: 4500, bloom: 5, ca: 1, bloomK: 0.45 },
  medium: { neb: 0.5, bake: 1024, sky: 18000, gal: 3000, bloom: 4, ca: 0, bloomK: 0.45 },
  low: { neb: 0.4, bake: 512, sky: 11000, gal: 1800, bloom: 3, ca: 0, bloomK: 0.4 },
  minimal: { neb: 0.4, bake: 512, sky: 11000, gal: 1800, bloom: 3, ca: 0, bloomK: 0.4 }
};

const GL_OPTS = { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false };

/* --------------------------------------------------------------------------
   Shaders (GLSL ES 3.00)
   -------------------------------------------------------------------------- */
const FS_HEAD = `#version 300 es
precision highp float;
precision highp sampler2D;
`;

const VS_FULL = `#version 300 es
layout(location = 0) in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

// Bruit de valeur 2D, utilisé uniquement pour les cuissons (une fois au démarrage)
const NOISE_GLSL = `
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float fbm(vec2 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 6; i++) {
    s += a * vnoise(p);
    p = mat2(1.6, 1.2, -1.2, 1.6) * p + vec2(17.1, 9.3);
    a *= 0.5;
  }
  return s / 0.984375;
}
`;

// Galaxie vue de face, cuite une fois.
// r = étoiles vieilles (chaudes, bulbe + disque), g = poussière (absorption),
// b = jeunes étoiles bleues dans les bras, a = régions HII roses.
const BAKE_FS = FS_HEAD + NOISE_GLSL + `
uniform float uGain;
in vec2 vUv;
out vec4 o;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float fade = smoothstep(1.0, 0.72, r);
  vec2 w = vec2(fbm(p * 2.2 + vec2(3.1, 7.4)), fbm(p * 2.2 + vec2(8.3, 1.9))) - 0.5;
  vec2 pw = p + 0.2 * w;
  float rw = length(pw) + 0.03;
  float ph = 2.0 * (atan(pw.y + 1e-6, pw.x + 1e-6) - 3.4 * log(rw + 0.05));
  float arms = pow(0.5 + 0.5 * cos(ph), 3.0);
  float lane = pow(0.5 + 0.5 * cos(ph + 0.75), 3.0);
  float bulge = exp(-r / 0.075);
  float disc = exp(-r / 0.34);
  float fine = fbm(p * 11.0 + 5.0);
  float clump = fbm(p * 24.0 + 2.0);
  float knots = fbm(p * 42.0 + 9.0);
  float dustN = fbm(p * 15.0 - 4.0);
  float R = disc * (0.30 + 0.70 * arms);
  float B = 2.0 * arms * exp(-r / 0.55) * smoothstep(0.3, 0.7, fine) * (0.4 + 0.6 * clump) * (0.5 + 0.9 * knots);
  float P = 3.2 * arms * exp(-r / 0.5) * smoothstep(0.55, 0.85, clump) * smoothstep(0.3, 0.7, fine);
  float D = 3.0 * lane * exp(-r / 0.55) * smoothstep(0.35, 0.7, dustN) * (1.0 - bulge);
  o = vec4(R, D, B, P) * fade * uGain;
}`;

// Brume diffuse du fond du ciel, cuite une fois
const HAZE_FS = FS_HEAD + NOISE_GLSL + `
in vec2 vUv;
out vec4 o;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float n1 = fbm(p * 1.3 + vec2(2.0, 5.0));
  float n2 = fbm(p * 2.6 + vec2(9.0, 1.0) + 1.7 * n1);
  float cloud = smoothstep(0.45, 0.9, n2) * (0.35 + 0.65 * n1);
  vec3 c = mix(vec3(0.18, 0.34, 0.95), vec3(0.62, 0.22, 0.70), smoothstep(0.42, 0.9, n1));
  o = vec4(c * cloud, 1.0);
}`;

// Galaxie projetée : le rayon de la caméra rencontre le plan du disque, on lit la texture.
// Sortie : rgb = lumière émise, a = transmittance (ce que laisse passer la poussière).
const NEB_FS = FS_HEAD + `
uniform sampler2D uGal;
uniform mat3 uToGal;
uniform vec3 uGalC;
uniform float uGalS;
uniform float uTan;
uniform float uAspect;
uniform vec2 uCam;
uniform float uScale;
uniform float uInvGain;
in vec2 vUv;
out vec4 o;
void main() {
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 dirW = vec3(ndc.x * uTan * uAspect, ndc.y * uTan, -1.0);
  vec3 ro = uToGal * (vec3(uCam, 0.0) - uGalC) / uGalS;
  vec3 rd = uToGal * dirW / uGalS;
  o = vec4(0.0, 0.0, 0.0, 1.0);
  if (abs(rd.z) < 1e-6) return;
  float t = -ro.z / rd.z;
  if (t <= 0.0) return;
  vec2 p = ro.xy + rd.xy * t;
  if (max(abs(p.x), abs(p.y)) >= 1.0) return;
  vec4 g = texture(uGal, p * 0.5 + 0.5) * uInvGain;
  float tau = g.g * 1.5;
  float bulge = exp(-length(p) / 0.075);
  vec3 E = vec3(0.90, 0.92, 1.0) * g.r
    + vec3(0.42, 0.70, 1.0) * g.b * 1.6
    + vec3(1.0, 0.34, 0.60) * g.a
    + vec3(1.0, 0.78, 0.50) * bulge * 1.2;
  E *= 0.36 * exp(-0.9 * tau);
  o = vec4(E * uScale, exp(-tau));
}`;

// Fond : ciel profond, brume, transmittance de la galaxie, météores.
const BG_FS = FS_HEAD + `
uniform sampler2D uNeb;
uniform sampler2D uHaze;
uniform vec2 uRes;
uniform float uAspect;
uniform float uTime;
uniform float uScale;
out vec4 o;

float hash11(float n) {
  return fract(sin(n) * 43758.5453123);
}
vec3 meteor(vec2 p) {
  float period = 11.0;
  float k = floor(uTime / period);
  float f = uTime - k * period;
  float h1 = hash11(k * 13.1 + 1.0);
  float h2 = hash11(k * 7.7 + 2.0);
  float h3 = hash11(k * 3.3 + 3.0);
  if (h3 > 0.55) return vec3(0.0);
  float life = 1.3 + 0.8 * h2;
  if (f > life) return vec3(0.0);
  float u = f / life;
  vec2 start = vec2((h1 - 0.5) * uAspect * 1.1, 0.5 + 0.12 * h2);
  vec2 dir = normalize(vec2(0.82, -0.57));
  vec2 head = start + dir * (u * 1.9);
  vec2 tail = head - dir * (0.35 + 0.25 * h3);
  vec2 pa = p - tail;
  vec2 ba = head - tail;
  float hh = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  float d = length(pa - ba * hh);
  float streak = exp(-d * 260.0) * pow(hh, 1.5);
  float headGlow = exp(-length(p - head) * 180.0);
  float fade = smoothstep(0.0, 0.12, u) * (1.0 - smoothstep(0.55, 1.0, u));
  return vec3(0.75, 0.9, 1.0) * (streak * 0.9 + headGlow * 1.6) * fade;
}
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = (uv - 0.5) * vec2(uAspect, 1.0);
  vec4 n = texture(uNeb, uv);
  float rr = length(p);
  vec3 sky = mix(vec3(0.010, 0.014, 0.030), vec3(0.003, 0.004, 0.010), smoothstep(0.2, 1.2, rr));
  sky += vec3(0.004, 0.006, 0.012) * exp(-abs(p.y + 0.18 * p.x) * 4.0);
  vec3 haze = texture(uHaze, uv).rgb * 0.035;
  vec3 col = (sky + haze) * n.a * uScale + n.rgb + meteor(p) * uScale;
  o = vec4(col, 1.0);
}`;

// Étoiles lointaines : position dans le repère monde, lumière = PSF de Moffat + piquants
const STAR_SKY_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aCol;
layout(location = 2) in vec3 aPar;
uniform vec2 uCam;
uniform float uTan;
uniform float uAspect;
uniform float uTime;
uniform float uPR;
uniform float uMaxPt;
out vec3 vCol;
out float vI;
out float vSpike;
out float vPhase;
out float vSize;
out float vSpikeLen;
void main() {
  vec3 V = aPos - vec3(uCam, 0.0);
  gl_Position = vec4(V.x / (uTan * uAspect), V.y / uTan, V.z, -V.z);
  float tw = 1.0 + 0.10 * sin(uTime * (0.6 + 1.4 * aPar.y) + 40.0 * aPar.y);
  vI = aPar.x * tw;
  vCol = aCol;
  vSpike = aPar.z;
  vPhase = aPar.y;
  float spikeLen = 24.0 * aPar.z;
  float sz = 4.0 + 9.0 * sqrt(min(aPar.x, 8.0) / 8.0) + 2.0 * spikeLen;
  vSize = min(sz * uPR, uMaxPt);
  vSpikeLen = spikeLen * uPR;
  gl_PointSize = vSize;
}`;

// Étoiles de la galaxie : position dans le repère galactique, puis transformée
const STAR_GAL_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aCol;
layout(location = 2) in vec3 aPar;
uniform mat3 uToWorld;
uniform vec3 uGalC;
uniform float uGalS;
uniform vec2 uCam;
uniform float uTan;
uniform float uAspect;
uniform float uTime;
uniform float uPR;
uniform float uMaxPt;
out vec3 vCol;
out float vI;
out float vSpike;
out float vPhase;
out float vSize;
out float vSpikeLen;
void main() {
  vec3 W = uGalC + uGalS * (uToWorld * aPos);
  vec3 V = W - vec3(uCam, 0.0);
  gl_Position = vec4(V.x / (uTan * uAspect), V.y / uTan, V.z, -V.z);
  float tw = 1.0 + 0.10 * sin(uTime * (0.6 + 1.4 * aPar.y) + 40.0 * aPar.y);
  vI = aPar.x * tw;
  vCol = aCol;
  vSpike = aPar.z;
  vPhase = aPar.y;
  float spikeLen = 24.0 * aPar.z;
  float sz = 4.0 + 9.0 * sqrt(min(aPar.x, 8.0) / 8.0) + 2.0 * spikeLen;
  vSize = min(sz * uPR, uMaxPt);
  vSpikeLen = spikeLen * uPR;
  gl_PointSize = vSize;
}`;

const STAR_FS = FS_HEAD + `
uniform sampler2D uNeb;
uniform vec2 uRes;
uniform float uScale;
in vec3 vCol;
in float vI;
in float vSpike;
in float vPhase;
in float vSize;
in float vSpikeLen;
out vec4 o;
void main() {
  vec2 pc = gl_PointCoord * 2.0 - 1.0;
  vec2 px = pc * (vSize * 0.5);
  float ang = (vPhase - 0.5) * 0.35;
  float ca = cos(ang);
  float sa = sin(ang);
  vec2 q = vec2(ca * px.x - sa * px.y, sa * px.x + ca * px.y);
  float a = 0.42 + 0.30 * sqrt(vI);
  float psf = pow(1.0 + dot(px, px) / (a * a), -2.2);
  float L = max(vSpikeLen, 1.0);
  float spk = vSpike * 0.07 * (exp(-abs(q.y) / 0.35) * exp(-abs(q.x) / L) + exp(-abs(q.x) / 0.35) * exp(-abs(q.y) / L));
  float win = 1.0 - smoothstep(0.7, 1.0, max(abs(pc.x), abs(pc.y)));
  float I = (psf + spk) * win * vI;
  float T = texture(uNeb, gl_FragCoord.xy / uRes).a;
  o = vec4(vCol * I * T * uScale, 1.0);
}`;

// Bloom : descente (Karis sur le premier niveau) et remontée (tente)
const DOWN_FS = FS_HEAD + `
uniform sampler2D uSrc;
uniform vec2 uHalf;
uniform float uKaris;
in vec2 vUv;
out vec4 o;
float lum(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}
void main() {
  vec3 c0 = texture(uSrc, vUv).rgb;
  vec3 c1 = texture(uSrc, vUv + vec2(-uHalf.x, -uHalf.y)).rgb;
  vec3 c2 = texture(uSrc, vUv + vec2(uHalf.x, -uHalf.y)).rgb;
  vec3 c3 = texture(uSrc, vUv + vec2(-uHalf.x, uHalf.y)).rgb;
  vec3 c4 = texture(uSrc, vUv + vec2(uHalf.x, uHalf.y)).rgb;
  vec3 s;
  if (uKaris > 0.5) {
    float w0 = 4.0 / (1.0 + lum(c0));
    float w1 = 1.0 / (1.0 + lum(c1));
    float w2 = 1.0 / (1.0 + lum(c2));
    float w3 = 1.0 / (1.0 + lum(c3));
    float w4 = 1.0 / (1.0 + lum(c4));
    s = (c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3 + c4 * w4) / (w0 + w1 + w2 + w3 + w4);
  } else {
    s = (c0 * 4.0 + c1 + c2 + c3 + c4) / 8.0;
  }
  o = vec4(s, 1.0);
}`;

const UP_FS = FS_HEAD + `
uniform sampler2D uSrc;
uniform sampler2D uAdd;
uniform vec2 uTexel;
in vec2 vUv;
out vec4 o;
void main() {
  vec2 h = uTexel;
  vec3 s = texture(uSrc, vUv + vec2(-2.0 * h.x, 0.0)).rgb
    + 2.0 * texture(uSrc, vUv + vec2(-h.x, h.y)).rgb
    + texture(uSrc, vUv + vec2(0.0, 2.0 * h.y)).rgb
    + 2.0 * texture(uSrc, vUv + vec2(h.x, h.y)).rgb
    + texture(uSrc, vUv + vec2(2.0 * h.x, 0.0)).rgb
    + 2.0 * texture(uSrc, vUv + vec2(h.x, -h.y)).rgb
    + texture(uSrc, vUv + vec2(0.0, -2.0 * h.y)).rgb
    + 2.0 * texture(uSrc, vUv + vec2(-h.x, -h.y)).rgb;
  o = vec4(s / 12.0 + texture(uAdd, vUv).rgb, 1.0);
}`;

// Sortie : bloom ajouté, ACES, sRGB, aberration chromatique (optionnelle), vignettage, grain
const FINAL_FS = FS_HEAD + `
uniform sampler2D uHdr;
uniform sampler2D uBloom;
uniform float uScale;
uniform float uBloomK;
uniform float uExposure;
uniform int uCA;
uniform float uTime;
in vec2 vUv;
out vec4 o;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
vec3 toSRGB(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}
void main() {
  vec2 d = vUv - 0.5;
  vec3 hdr;
  if (uCA == 1) {
    float k = dot(d, d) * 0.010;
    hdr.r = texture(uHdr, vUv + d * k).r;
    hdr.g = texture(uHdr, vUv).g;
    hdr.b = texture(uHdr, vUv - d * k).b;
  } else {
    hdr = texture(uHdr, vUv).rgb;
  }
  vec3 bloom = texture(uBloom, vUv).rgb;
  vec3 col = (hdr + bloom * uBloomK) / uScale * uExposure;
  col = toSRGB(aces(col));
  float vig = 1.0 - smoothstep(0.25, 1.05, length(d * vec2(1.15, 1.0)) * 1.6);
  col *= mix(0.6, 1.0, vig);
  float g = hash12(gl_FragCoord.xy + fract(uTime * 3.7) * 97.0) - 0.5;
  col += g * 0.02;
  o = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

/* --------------------------------------------------------------------------
   Données CPU (une seule fois ou au redimensionnement)
   -------------------------------------------------------------------------- */
let canvas = null;
let gl = null;
let P = {}; // programmes compilés
let quadVAO = null;
let galTex = null; // galaxie cuite (vue de face)
let hazeTex = null; // brume de fond
let skyBuf = null;
let skyVAO = null;
let skyN = 0;
let skyAspect = 0;
let galBuf = null;
let galVAO = null;
let galN = 0;
let hdrFloat = false;
let outScale = 1; // 1 en HDR flottant, 0.25 en 8 bits (valeurs compressées)
let galGain = 1; // idem pour la texture galactique
let maxPt = 64;
let W = 2;
let H = 2;
let aspect = 1;
let pr = 1;
let tierCfg = TIERS.medium;
let galC = [0, 0, -GAL_D];
let neb = null; // cible de la galaxie projetée
let hdr = null; // cible HDR pleine résolution
let bDown = []; // chaîne de bloom : descente
let bUp = []; // chaîne de bloom : remontée
let frameMs = 1000 / 60 - 2;
let still = false;
let lastT = 0;
let lost = false;
let paused = false;
let hidden = false;
let rafId = 0;
let lastFrame = 0;
let resizeTimer = null;
let controller = null;
const mouse = { x: 0, y: 0 };
const mouseT = { x: 0, y: 0 };
const cam = { x: 0, y: 0 };
let scrollN = 0;

function colMajor(M) {
  return new Float32Array([M[0][0], M[1][0], M[2][0], M[0][1], M[1][1], M[2][1], M[0][2], M[1][2], M[2][2]]);
}

// R = Rz(phi) · Rx(TILT) : repère galactique -> monde. Son transposé fait le chemin inverse.
function galaxyRotation(phi) {
  const c = Math.cos(TILT);
  const s = Math.sin(TILT);
  const cp = Math.cos(phi);
  const sp = Math.sin(phi);
  const R = [
    [cp, -sp * c, sp * s],
    [sp, cp * c, -cp * s],
    [0, s, c]
  ];
  const Rt = [
    [R[0][0], R[1][0], R[2][0]],
    [R[0][1], R[1][1], R[2][1]],
    [R[0][2], R[1][2], R[2][2]]
  ];
  return { toWorld: colMajor(R), toGal: colMajor(Rt) };
}

// La galaxie est placée à droite de l'écran (derrière la photo) sur un écran large.
function galaxyCenter(asp) {
  const frac = asp >= 1.1 ? 0.62 : 0.5;
  const ndcX = (frac - 0.5) * 2;
  return [ndcX * TAN * asp * GAL_D, 0, -GAL_D];
}

function rng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

function gauss(rnd) {
  const u = Math.max(rnd(), 1e-9);
  const v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// Répartition des températures d'étoiles : surtout jaunes et blanches, quelques bleues et rouges
function pickTemp(rnd) {
  const u = rnd();
  if (u < 0.55) return 4500 + rnd() * 2000;
  if (u < 0.8) return 6500 + rnd() * 2500;
  if (u < 0.92) return 9000 + rnd() * 5000;
  return 2800 + rnd() * 1400;
}

// Température de couleur (approximation de Tanner Helland) -> RGB linéaire
function kelvinToLinear(k) {
  const t = k / 100;
  let r;
  let g;
  let b;
  if (t <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(t) - 161.1195681661;
    b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
    b = 255;
  }
  const cl = (v) => Math.min(255, Math.max(0, v)) / 255;
  return [cl(r) ** 2.2, cl(g) ** 2.2, cl(b) ** 2.2];
}

// Étoiles lointaines : luminosité en loi de puissance (beaucoup de faibles, très peu de brillantes),
// plus denses dans une bande diagonale (Voie lactée). Les plus brillantes ont des piquants.
function buildSky(asp) {
  const rnd = rng(7321);
  const out = new Float32Array(SKY_MAX * 9);
  const nb = [-Math.SQRT1_2, Math.SQRT1_2];
  let n = 0;
  let guard = 0;
  while (n < SKY_MAX && guard < SKY_MAX * 30) {
    guard++;
    let dx = (rnd() * 2 - 1) * 1.1 * TAN * asp;
    let dy = (rnd() * 2 - 1) * 1.1 * TAN;
    let dz = -1;
    const inv = 1 / Math.hypot(dx, dy, dz);
    dx *= inv;
    dy *= inv;
    dz *= inv;
    const dd = dx * nb[0] + dy * nb[1];
    if (rnd() > 0.2 + 0.8 * Math.exp(-(dd * dd) / (2 * 0.18 * 0.18))) continue;
    const I = Math.min(8, 0.03 * Math.pow(Math.max(rnd(), 1e-4), -0.6));
    const depth = 6 + 44 * Math.pow(rnd(), 1.4);
    const col = kelvinToLinear(pickTemp(rnd));
    const o = n * 9;
    out[o] = dx * depth;
    out[o + 1] = dy * depth;
    out[o + 2] = dz * depth;
    out[o + 3] = col[0];
    out[o + 4] = col[1];
    out[o + 5] = col[2];
    out[o + 6] = I;
    out[o + 7] = rnd();
    out[o + 8] = I > 1.2 ? Math.min(1, (I - 1.2) / 4) : 0;
    n++;
  }
  return { data: out.subarray(0, n * 9), n };
}

// Étoiles de la galaxie : dans les bras (jeunes, bleutées) et le bulbe (anciennes, chaudes)
function buildGal() {
  const rnd = rng(911);
  const out = new Float32Array(GAL_MAX * 9);
  for (let i = 0; i < GAL_MAX; i++) {
    let r;
    let th;
    let young;
    if (rnd() < 0.12) {
      r = Math.abs(gauss(rnd)) * 0.12;
      th = rnd() * 2 * Math.PI;
      young = false;
    } else {
      r = Math.pow(rnd(), 0.55) * 0.97 + 0.03;
      const inter = rnd() < 0.3;
      const arm = rnd() < 0.5 ? 0 : Math.PI;
      th = inter ? rnd() * 2 * Math.PI : 2.3 * Math.log(r + 0.12) + arm + gauss(rnd) * (0.16 + 0.22 * r);
      young = !inter;
    }
    const z = Math.max(-0.2, Math.min(0.2, gauss(rnd) * 0.03));
    const col = kelvinToLinear(young ? 9000 + rnd() * 6000 : pickTemp(rnd));
    const I = Math.min(4, 0.03 * Math.pow(Math.max(rnd(), 1e-4), -0.8));
    const o = i * 9;
    out[o] = r * Math.cos(th);
    out[o + 1] = r * Math.sin(th);
    out[o + 2] = z;
    out[o + 3] = col[0];
    out[o + 4] = col[1];
    out[o + 5] = col[2];
    out[o + 6] = I;
    out[o + 7] = rnd();
    out[o + 8] = 0;
  }
  return out;
}

/* --------------------------------------------------------------------------
   Compilation et ressources GPU
   -------------------------------------------------------------------------- */
function compile(type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error(log || 'compilation impossible');
  }
  return s;
}

function program(vs, fs) {
  const p = gl.createProgram();
  const a = compile(gl.VERTEX_SHADER, vs);
  const b = compile(gl.FRAGMENT_SHADER, fs);
  gl.attachShader(p, a);
  gl.attachShader(p, b);
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(p);
    throw new Error(log || 'édition de liens impossible');
  }
  gl.deleteShader(a);
  gl.deleteShader(b);
  return { prog: p, cache: {} };
}

function loc(p, name) {
  if (!(name in p.cache)) p.cache[name] = gl.getUniformLocation(p.prog, name);
  return p.cache[name];
}

function bindTex2D(unit, tex, p, name) {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.uniform1i(loc(p, name), unit);
}

// Cible de rendu : RGBA16F si les flottants sont disponibles, sinon RGBA8 (valeurs réduites)
function makeTarget(w, h) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  if (hdrFloat) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
  else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (!ok) throw new Error('cible de rendu incomplète');
  return { tex, fbo, w, h };
}

function freeTarget(t) {
  if (!t) return;
  gl.deleteTexture(t.tex);
  gl.deleteFramebuffer(t.fbo);
}

function createTargets() {
  neb = makeTarget(Math.max(16, Math.round(W * tierCfg.neb)), Math.max(16, Math.round(H * tierCfg.neb)));
  hdr = makeTarget(W, H);
  bDown = [];
  bUp = [];
  let w = W;
  let h = H;
  for (let i = 0; i < tierCfg.bloom; i++) {
    w = Math.max(2, w >> 1);
    h = Math.max(2, h >> 1);
    bDown.push(makeTarget(w, h));
  }
  for (let i = 0; i < tierCfg.bloom - 1; i++) bUp.push(makeTarget(bDown[i].w, bDown[i].h));
}

function freeTargets() {
  freeTarget(neb);
  freeTarget(hdr);
  bDown.forEach(freeTarget);
  bUp.forEach(freeTarget);
  neb = null;
  hdr = null;
  bDown = [];
  bUp = [];
}

function starVAO(buf) {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 36, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 36, 12);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 36, 24);
  gl.bindVertexArray(null);
  return vao;
}

function uploadSky(asp) {
  const { data, n } = buildSky(asp);
  skyN = n;
  skyAspect = asp;
  gl.bindBuffer(gl.ARRAY_BUFFER, skyBuf);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
}

// Cuisson d'une texture plein cadre, une seule fois : setup() règle les uniformes du programme
function bakeTexture(p, size, setup) {
  const target = makeTarget(size, size);
  gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
  gl.viewport(0, 0, size, size);
  gl.disable(gl.BLEND);
  gl.useProgram(p.prog);
  gl.bindVertexArray(quadVAO);
  setup();
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(target.fbo);
  return target.tex;
}

function buildGL() {
  // Après une perte de contexte, les anciennes ressources ne valent plus rien
  neb = null;
  hdr = null;
  bDown = [];
  bUp = [];
  gl = canvas.getContext('webgl2', GL_OPTS);
  if (!gl) throw new Error('WebGL 2 indisponible');
  hdrFloat = !!(gl.getExtension('EXT_color_buffer_float') && gl.getExtension('EXT_float_blend'));
  outScale = hdrFloat ? 1 : 0.25;
  galGain = hdrFloat ? 1 : 0.4;
  maxPt = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1];
  P = {
    bake: program(VS_FULL, BAKE_FS),
    haze: program(VS_FULL, HAZE_FS),
    neb: program(VS_FULL, NEB_FS),
    bg: program(VS_FULL, BG_FS),
    starSky: program(STAR_SKY_VS, STAR_FS),
    starGal: program(STAR_GAL_VS, STAR_FS),
    down: program(VS_FULL, DOWN_FS),
    up: program(VS_FULL, UP_FS),
    final: program(VS_FULL, FINAL_FS)
  };

  quadVAO = gl.createVertexArray();
  gl.bindVertexArray(quadVAO);
  const qb = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, qb);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  const bakeSize = (TIERS[getQuality().tier] || TIERS.medium).bake;
  galTex = bakeTexture(P.bake, bakeSize, () => gl.uniform1f(loc(P.bake, 'uGain'), galGain));
  hazeTex = bakeTexture(P.haze, HAZE_SIZE, () => {});

  const gal = buildGal();
  galN = GAL_MAX;
  galBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, galBuf);
  gl.bufferData(gl.ARRAY_BUFFER, gal, gl.STATIC_DRAW);
  galVAO = starVAO(galBuf);

  skyBuf = gl.createBuffer();
  skyVAO = starVAO(skyBuf);
  skyAspect = 0;
}

// Contrôle de sortie : si l'image est entièrement noire, on bascule en 2D plutôt que d'afficher du noir
function outputLooksValid() {
  const buf = new Uint8Array(16 * 4);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.readPixels(Math.floor(W * 0.62), Math.floor(H * 0.5), 4, 4, gl.RGBA, gl.UNSIGNED_BYTE, buf);
  let sum = 0;
  for (let i = 0; i < buf.length; i += 4) sum += buf[i] + buf[i + 1] + buf[i + 2];
  return sum > 0;
}

/* --------------------------------------------------------------------------
   Passes de rendu
   -------------------------------------------------------------------------- */
function renderGalaxy(rot) {
  const p = P.neb;
  gl.bindFramebuffer(gl.FRAMEBUFFER, neb.fbo);
  gl.viewport(0, 0, neb.w, neb.h);
  gl.disable(gl.BLEND);
  gl.useProgram(p.prog);
  gl.bindVertexArray(quadVAO);
  bindTex2D(0, galTex, p, 'uGal');
  gl.uniformMatrix3fv(loc(p, 'uToGal'), false, rot.toGal);
  gl.uniform3f(loc(p, 'uGalC'), galC[0], galC[1], galC[2]);
  gl.uniform1f(loc(p, 'uGalS'), GAL_S);
  gl.uniform1f(loc(p, 'uTan'), TAN);
  gl.uniform1f(loc(p, 'uAspect'), aspect);
  gl.uniform2f(loc(p, 'uCam'), cam.x, cam.y);
  gl.uniform1f(loc(p, 'uScale'), outScale);
  gl.uniform1f(loc(p, 'uInvGain'), 1 / galGain);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

function renderScene(t, rot) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, hdr.fbo);
  gl.viewport(0, 0, W, H);
  gl.disable(gl.BLEND);
  gl.bindVertexArray(quadVAO);

  let p = P.bg;
  gl.useProgram(p.prog);
  bindTex2D(0, neb.tex, p, 'uNeb');
  bindTex2D(1, hazeTex, p, 'uHaze');
  gl.uniform2f(loc(p, 'uRes'), W, H);
  gl.uniform1f(loc(p, 'uAspect'), aspect);
  gl.uniform1f(loc(p, 'uTime'), t);
  gl.uniform1f(loc(p, 'uScale'), outScale);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);

  p = P.starSky;
  gl.useProgram(p.prog);
  bindTex2D(0, neb.tex, p, 'uNeb');
  gl.uniform2f(loc(p, 'uRes'), W, H);
  gl.uniform2f(loc(p, 'uCam'), cam.x, cam.y);
  gl.uniform1f(loc(p, 'uTan'), TAN);
  gl.uniform1f(loc(p, 'uAspect'), aspect);
  gl.uniform1f(loc(p, 'uTime'), t);
  gl.uniform1f(loc(p, 'uPR'), pr);
  gl.uniform1f(loc(p, 'uMaxPt'), maxPt);
  gl.uniform1f(loc(p, 'uScale'), outScale);
  gl.bindVertexArray(skyVAO);
  gl.drawArrays(gl.POINTS, 0, Math.min(tierCfg.sky, skyN));

  p = P.starGal;
  gl.useProgram(p.prog);
  bindTex2D(0, neb.tex, p, 'uNeb');
  gl.uniform2f(loc(p, 'uRes'), W, H);
  gl.uniform2f(loc(p, 'uCam'), cam.x, cam.y);
  gl.uniform1f(loc(p, 'uTan'), TAN);
  gl.uniform1f(loc(p, 'uAspect'), aspect);
  gl.uniform1f(loc(p, 'uTime'), t);
  gl.uniform1f(loc(p, 'uPR'), pr);
  gl.uniform1f(loc(p, 'uMaxPt'), maxPt);
  gl.uniform1f(loc(p, 'uScale'), outScale);
  gl.uniformMatrix3fv(loc(p, 'uToWorld'), false, rot.toWorld);
  gl.uniform3f(loc(p, 'uGalC'), galC[0], galC[1], galC[2]);
  gl.uniform1f(loc(p, 'uGalS'), GAL_S);
  gl.bindVertexArray(galVAO);
  gl.drawArrays(gl.POINTS, 0, Math.min(tierCfg.gal, galN));

  gl.disable(gl.BLEND);
}

function renderBloom() {
  const n = bDown.length;
  const pd = P.down;
  for (let i = 0; i < n; i++) {
    const src = i === 0 ? hdr : bDown[i - 1];
    const dst = bDown[i];
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
    gl.viewport(0, 0, dst.w, dst.h);
    gl.useProgram(pd.prog);
    gl.bindVertexArray(quadVAO);
    bindTex2D(0, src.tex, pd, 'uSrc');
    gl.uniform2f(loc(pd, 'uHalf'), 0.5 / src.w, 0.5 / src.h);
    gl.uniform1f(loc(pd, 'uKaris'), i === 0 ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  const pu = P.up;
  for (let i = n - 2; i >= 0; i--) {
    const src = i === n - 2 ? bDown[n - 1] : bUp[i + 1];
    const dst = bUp[i];
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
    gl.viewport(0, 0, dst.w, dst.h);
    gl.useProgram(pu.prog);
    gl.bindVertexArray(quadVAO);
    bindTex2D(0, src.tex, pu, 'uSrc');
    bindTex2D(1, bDown[i].tex, pu, 'uAdd');
    gl.uniform2f(loc(pu, 'uTexel'), 1 / src.w, 1 / src.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

function renderFinal(t) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, W, H);
  gl.disable(gl.BLEND);
  const p = P.final;
  gl.useProgram(p.prog);
  gl.bindVertexArray(quadVAO);
  bindTex2D(0, hdr.tex, p, 'uHdr');
  bindTex2D(1, bUp[0].tex, p, 'uBloom');
  gl.uniform1f(loc(p, 'uScale'), outScale);
  gl.uniform1f(loc(p, 'uBloomK'), tierCfg.bloomK);
  gl.uniform1f(loc(p, 'uExposure'), 1.0);
  gl.uniform1i(loc(p, 'uCA'), tierCfg.ca);
  gl.uniform1f(loc(p, 'uTime'), t);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

function frame(t) {
  if (!gl || gl.isContextLost() || !galTex || !neb) return;
  lastT = t;
  const rot = galaxyRotation(0.6 + ROT_SPEED * t);
  renderGalaxy(rot);
  renderScene(t, rot);
  renderBloom();
  renderFinal(t);
}

/* --------------------------------------------------------------------------
   Taille, boucle, interactions
   -------------------------------------------------------------------------- */
function resize() {
  if (!canvas) return;
  const q = getQuality();
  const cssW = window.innerWidth;
  const cssH = window.innerHeight;
  pr = q.pixelRatio;
  W = Math.max(2, Math.floor(cssW * pr));
  H = Math.max(2, Math.floor(cssH * pr));
  canvas.width = W;
  canvas.height = H;
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  aspect = cssW / cssH;
  frameMs = q.frameMs;
  still = q.still;
  tierCfg = TIERS[q.tier] || TIERS.medium;
  galC = galaxyCenter(aspect);
  if (!gl || gl.isContextLost()) return;
  freeTargets();
  createTargets();
  if (Math.abs(aspect - skyAspect) > 0.01) uploadSky(aspect);
  frame(lastT);
}

function canRun() {
  return !lost && !paused && !hidden && !isSuspended();
}

function step() {
  mouse.x += (mouseT.x - mouse.x) * 0.04;
  mouse.y += (mouseT.y - mouse.y) * 0.04;
  cam.x = mouse.x * 0.1;
  cam.y = mouse.y * 0.07 - scrollN * 0.08;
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
  frame(time / 1000);
  reportFrame(time);
  // Mouvement réduit ou palier minimal : une image fixe suffit
  if (!still) rafId = requestAnimationFrame(loop);
}

function kick() {
  if (!rafId && canRun()) rafId = requestAnimationFrame(loop);
}

/**
 * Lance le fond WebGL 2 sur #galaxy-canvas.
 * Renvoie false si WebGL 2 ou les shaders ne sont pas disponibles (le fond 2D prend le relais).
 */
export function startShaderGalaxy() {
  canvas = document.getElementById('galaxy-canvas');
  if (!canvas) return false;

  // Sonde sur une toile séparée : WebGL 2 présent et pas de rendu logiciel (plus lent en shaders que le 2D)
  const probe = document.createElement('canvas').getContext('webgl2');
  if (!probe) return false;
  try {
    const info = probe.getExtension('WEBGL_debug_renderer_info');
    const renderer = info ? String(probe.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
    if (/swiftshader|llvmpipe|softpipe|basic render|software/i.test(renderer)) return false;
  } finally {
    probe.getExtension('WEBGL_lose_context')?.loseContext();
  }

  try {
    buildGL();
    resize();
    if (!outputLooksValid()) throw new Error('image vide');
  } catch (err) {
    console.warn('[fond] rendu WebGL impossible, repli 2D :', err.message);
    // La toile a peut-être reçu un contexte WebGL : on la remplace pour que le 2D puisse la prendre
    canvas.replaceWith(canvas.cloneNode(false));
    gl = null;
    return false;
  }

  hidden = document.hidden;
  window.addEventListener('mousemove', (e) => {
    mouseT.x = (e.clientX / window.innerWidth) * 2 - 1;
    mouseT.y = 1 - (e.clientY / window.innerHeight) * 2;
  });
  window.addEventListener(
    'scroll',
    () => {
      scrollN = Math.min(1.5, window.scrollY / Math.max(1, window.innerHeight));
    },
    { passive: true }
  );
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resize, 120);
  });
  document.addEventListener('visibilitychange', () => {
    hidden = document.hidden;
    kick();
  });

  // Perte du contexte graphique : on se met en veille puis on reconstruit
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

  kick();
  return true;
}

/** Met le fond WebGL en pause (secteur ouvert) ou le relance. */
export function setShaderPaused(value) {
  if (controller) controller.setPaused(value);
}
