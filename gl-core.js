/**
 * Boîte à outils WebGL 2, partagée par toutes les scènes (accueil, secteurs, voyage).
 *
 * Un seul contexte pour tout le site : `gl` et `HDR` sont des liaisons vivantes,
 * mises à jour par setContext() au démarrage et après une perte de contexte.
 */

export let gl = null;
export let HDR = 0; // format des images intermédiaires (lumière non bornée)
export let maxPoint = 64;

let quad = null;
let current = null;
const screen = { w: 0, h: 0 };

export const HEAD = `#version 300 es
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

/* Hachage entier (PCG) : identique sur toutes les cartes graphiques, contrairement à fract(sin()) */
export const HASH = `
uvec3 pcg3(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 hash3(ivec3 p) { return vec3(pcg3(uvec3(p + 32768))) / 4294967295.0; }
`;

const checked = new Set(); // formats d'image déjà vérifiés

/** Adopte un contexte tout neuf (ou null). Lève une erreur si la machine n'a pas de quoi suivre. */
export function setContext(context) {
  gl = context;
  checked.clear();
  current = null;
  quad = null;
  if (!gl) return;
  if (gl.getExtension('EXT_color_buffer_float')) HDR = gl.R11F_G11F_B10F;
  else if (gl.getExtension('EXT_color_buffer_half_float')) HDR = gl.RGBA16F;
  else throw new Error('textures flottantes indisponibles');
  maxPoint = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1];
  quad = gl.createVertexArray();
  gl.bindVertexArray(quad);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
}

export function setScreen(w, h) {
  screen.w = w;
  screen.h = h;
}

/* --------------------------------------------------------------------------
   Programmes
   -------------------------------------------------------------------------- */
/**
 * later : programme long à compiler. On ne l'attend pas pour montrer la scène, ses tâches portent
 * « needs » et patientent (voir programReady).
 */
export function makeProgram(name, vs, fs, later = false) {
  const prog = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    gl.attachShader(prog, s);
  }
  gl.linkProgram(prog);
  return { prog, name, at: new Map(), ok: false, later, born: performance.now(), calm: 0 };
}

/**
 * Agrandissement doux d'une ébauche : B-spline cubique, en quatre lectures. En attendant les
 * détails, la scène a l'air d'attendre la mise au point, sans marches d'escalier.
 */
export const SOFT = `
vec4 soft(sampler2D t, vec2 uv) {
  vec2 size = vec2(textureSize(t, 0)), p = uv * size - 0.5, f = fract(p), g = 1.0 - f;
  p = floor(p);
  vec2 w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0, w3 = f * f * f / 6.0;
  vec2 a = g * g * g / 6.0 + w1, b = 1.0 - a;
  vec2 u = (p - 0.5 + w1 / a) / size, v = (p + 1.5 + w3 / b) / size;
  return (texture(t, u) * a.x + texture(t, vec2(v.x, u.y)) * b.x) * a.y
       + (texture(t, vec2(u.x, v.y)) * a.x + texture(t, v) * b.x) * b.y;
}
`;

/** Variante d'ébauche d'un shader : ses détails, entre #ifndef ROUGH et #endif, sont retirés */
export const roughly = (fs) => fs.replace('\n', '\n#define ROUGH\n');

function checkProgram(p) {
  if (gl.getProgramParameter(p.prog, gl.LINK_STATUS)) return;
  const logs = gl.getAttachedShaders(p.prog).map((s) => gl.getShaderInfoLog(s)).filter(Boolean);
  throw new Error(`shader « ${p.name} » : ${logs.join('\n') || gl.getProgramInfoLog(p.prog)}`);
}

/**
 * Vérifie les programmes dès qu'ils sont prêts. Sans compilation parallèle, la vérification attend
 * le pilote : un seul programme par image, pour ne pas figer la page.
 */
export function programsReady(programs) {
  const parallel = gl.getExtension('KHR_parallel_shader_compile');
  const left = Object.values(programs).filter((p) => !p.ok && !(parallel && p.later));
  for (const p of left) {
    if (parallel && !gl.getProgramParameter(p.prog, parallel.COMPLETION_STATUS_KHR)) return false;
    checkProgram(p);
    p.ok = true;
    if (!parallel) return left.length === 1;
  }
  return true;
}

/**
 * Un programme « later » peut-il servir sans à-coup ? Une fois compilé, la carte graphique le
 * traduit encore de son côté : on lui laisse autant de temps que la compilation en a pris.
 */
export function programReady(p, now) {
  if (!p.ok) {
    if (!programsReady([{ ...p, later: false }])) return false;
    p.ok = true;
    p.calm = now + (now - p.born);
  }
  return now >= p.calm;
}

export function use(p) {
  current = p;
  gl.useProgram(p.prog);
}

export function loc(name) {
  if (!current.at.has(name)) current.at.set(name, gl.getUniformLocation(current.prog, name));
  return current.at.get(name);
}

export const u1 = (n, x) => gl.uniform1f(loc(n), x);
export const u2 = (n, x, y) => gl.uniform2f(loc(n), x, y);
export const u3 = (n, x, y, z) => gl.uniform3f(loc(n), x, y, z);
export const u4 = (n, x, y, z, w) => gl.uniform4f(loc(n), x, y, z, w);
export const ui = (n, x) => gl.uniform1i(loc(n), x);

export function tex(unit, name, t, target = gl.TEXTURE_2D) {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(target, t);
  gl.uniform1i(loc(name), unit);
}

/* --------------------------------------------------------------------------
   Images de travail. Plusieurs formats : autant de sorties dans le même shader, à réserver aux
   petits shaders (voir pairTiles dans sector-gl.js).
   -------------------------------------------------------------------------- */
export function makeTarget(w, h, ...formats) {
  w = Math.max(2, Math.round(w));
  h = Math.max(2, Math.round(h));
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  const all = formats.map((format, i) => {
    const t = gl.createTexture();
    const filter = format === gl.RGBA32UI ? gl.NEAREST : gl.LINEAR;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0);
    return t;
  });
  if (all.length > 1) gl.drawBuffers(all.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
  // Vérification lente (elle attend la carte graphique) : une fois par format suffit
  const kind = formats.join();
  if (!checked.has(kind)) {
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('cible de rendu incomplète');
    checked.add(kind);
  }
  return { tex: all[0], extra: all[1], all, fbo, w, h };
}

export function free(t) {
  if (!t) return;
  t.all.forEach((x) => gl.deleteTexture(x));
  gl.deleteFramebuffer(t.fbo);
}

export function target(t) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.fbo : null);
  gl.viewport(0, 0, t ? t.w : screen.w, t ? t.h : screen.h);
}

/** Copie une image dans une autre, à la taille près */
export function copy(from, to) {
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from.fbo);
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to.fbo);
  gl.blitFramebuffer(0, 0, from.w, from.h, 0, 0, to.w, to.h, gl.COLOR_BUFFER_BIT, gl.LINEAR);
}

export function drawQuad() {
  gl.bindVertexArray(quad);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

/** Tampon de sommets : layout = nombre de réels de chaque attribut, dans l'ordre. */
export function makeVertices(data, layout) {
  const buf = gl.createBuffer();
  const vao = gl.createVertexArray();
  const stride = layout.reduce((s, n) => s + n, 0);
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, data instanceof Float32Array ? data : new Float32Array(data), gl.STATIC_DRAW);
  let at = 0;
  layout.forEach((n, i) => {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, n, gl.FLOAT, false, stride * 4, at * 4);
    at += n;
  });
  gl.bindVertexArray(null);
  return { vao, buf, n: data.length / stride };
}

export function freeVertices(v) {
  if (!v) return;
  gl.deleteVertexArray(v.vao);
  gl.deleteBuffer(v.buf);
}

/* --------------------------------------------------------------------------
   Calcul par tuiles : une image chère devient une file de petites tâches
   -------------------------------------------------------------------------- */
export function tiles(t, tw, th, cost, draw) {
  const jobs = [];
  for (let y = 0; y < t.h; y += th) {
    for (let x = 0; x < t.w; x += tw) {
      jobs.push({
        cost,
        run() {
          target(t);
          gl.enable(gl.SCISSOR_TEST);
          gl.scissor(x, y, tw, th);
          draw(x, y);
          gl.disable(gl.SCISSOR_TEST);
        }
      });
    }
  }
  return jobs;
}

/** Générateur à graine fixe : le même ciel à chaque visite */
export function randomFrom(seed) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

export const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
