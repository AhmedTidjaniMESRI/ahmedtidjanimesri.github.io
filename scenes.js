/**
 * Décor du site : le moteur WebGL quand la machine le permet, sinon les fonds 2D d'origine.
 * script.js ne connaît que ce fichier ; les fonds 2D ne sont chargés que s'ils servent.
 */

import { HOME, startEngine, travel, travelling, prefetch } from './gl-engine.js';
import { warmSound, playWarpSound, playExitSound } from './warp-sound.js';

export { HOME, prefetch as prepareScene, warmSound };

let webgl = false;
let flat = null; // fonds 2D : galaxie, paysages des secteurs et voyage
let place = HOME;

/** Lance le décor, en commençant par le lieu demandé dans l'adresse */
export function initScenes(first = HOME) {
  place = first;
  try {
    webgl = startEngine(first, startFlat);
  } catch (err) {
    console.warn('[fond] rendu WebGL impossible, repli 2D :', err.message);
    // La toile a pu recevoir un contexte WebGL : on la remplace pour que le 2D puisse la prendre
    const used = document.getElementById('galaxy-canvas');
    used?.replaceWith(used.cloneNode(false));
  }
  if (!webgl) startFlat();
}

async function startFlat() {
  webgl = false;
  const [galaxy, scapes, warp] = await Promise.all([import('./galaxy.js?v=2'), import('./sector-scapes.js'), import('./hyperspace.js?v=2')]);
  galaxy.initGalaxyWallpaper();
  scapes.initSectorScapes();
  warp.initHyperspaceEngine();
  flat = { ...galaxy, ...scapes, ...warp };
  showFlat();
}

function showFlat() {
  if (place === HOME) {
    flat.resumeGalaxy();
    flat.hideSectorScape();
  } else {
    flat.pauseGalaxy();
    flat.showSectorScape(place);
  }
}

/** Couleur « #rrggbb » en lumière linéaire, pour les shaders */
function toLight(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [16, 8, 0].map((k) => (((n >> k) & 255) / 255) ** 2.2);
}

/**
 * Voyage vers un secteur, ou vers l'accueil (HOME).
 * x, y : étoile visée, en pixels ; color : sa couleur ;
 * onArrival : le contenu peut apparaître ; onComplete : le voyage est fini ;
 * onZoom(échelle, opacité) : à chaque image, pour que la page suive la caméra (WebGL seulement).
 */
export function goTo(id, { x, y, color = '#ffd9a0', onArrival, onZoom, onComplete }) {
  place = id;
  if (webgl) {
    if (id === HOME) playExitSound();
    else playWarpSound();
    travel({ to: id, x, y, tint: toLight(color), onArrival, onZoom, onComplete });
  } else if (!flat) {
    onArrival?.();
    onComplete?.();
  } else if (id === HOME) {
    showFlat();
    onArrival?.();
    flat.executeExitWarp(onComplete);
  } else {
    flat.executeWarpJump(x, y, color, () => {
      showFlat();
      onArrival?.();
    }, onComplete);
  }
}

export const isTravelling = () => (webgl ? travelling() : Boolean(flat?.isWarping()));
