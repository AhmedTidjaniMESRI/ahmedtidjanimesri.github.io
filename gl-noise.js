/**
 * Texture de bruit 3D : la matière première de tous les nuages, filaments et plasmas du site.
 * Calculée une seule fois par la carte graphique, puis partagée par toutes les scènes.
 */

import { gl, HEAD, HASH, VS_FULL, makeProgram, use, u1, drawQuad } from './gl-core.js';

/* --------------------------------------------------------------------------
   Bruit 3D périodique, calculé une tranche à la fois.
   r = volutes douces, g = filaments (crêtes), b = bourgeonnements, a = grain fin
   -------------------------------------------------------------------------- */
const NOISE_FS = `${HEAD}${HASH}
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

export const noiseProgram = () => makeProgram('noise', VS_FULL, NOISE_FS);

/** Prépare la texture (n³) et la liste des tâches qui la remplissent */
export function makeNoise(P, n) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_3D, t);
  gl.texStorage3D(gl.TEXTURE_3D, 6, gl.RGBA8, n, n, n);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R].forEach((w) => gl.texParameteri(gl.TEXTURE_3D, w, gl.REPEAT));
  const fbo = gl.createFramebuffer();
  const noise = { tex: t, n, ready: false };
  noise.jobs = Array.from({ length: n }, (_, z) => ({
    cost: 0.4,
    run() {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, t, 0, z);
      gl.viewport(0, 0, n, n);
      use(P);
      u1('uZ', (z + 0.5) / n);
      drawQuad();
      if (z < n - 1) return;
      gl.deleteFramebuffer(fbo);
      gl.bindTexture(gl.TEXTURE_3D, t);
      gl.generateMipmap(gl.TEXTURE_3D);
      noise.ready = true;
    }
  }));
  return noise;
}
