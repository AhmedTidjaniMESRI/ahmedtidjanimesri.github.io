/**
 * Sons du voyage, synthétisés avec Web Audio : aucun fichier audio à charger.
 */

let audioCtx = null;
let noiseBuffer = null;

/** Prépare la sortie audio (la créer prend du temps). À appeler dès que le bouton est pressé. */
export function warmSound() {
  try {
    getAudioContext();
  } catch (e) {}
}

function getAudioContext() {
  if (!audioCtx) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (AudioContextClass) {
      audioCtx = new AudioContextClass();
    }
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function playWarpSound() {
  try {
    const actx = getAudioContext();
    if (!actx) return;

    const now = actx.currentTime;

    // Master volume node (très doux pour éviter la fatigue auditive)
    const masterGain = actx.createGain();
    masterGain.gain.setValueAtTime(0.001, now);
    masterGain.gain.exponentialRampToValueAtTime(0.05, now + 0.25);
    masterGain.gain.exponentialRampToValueAtTime(0.001, now + 0.95);
    masterGain.connect(actx.destination);

    // 1. Sub-bass warp resonance sweep (Cosmic pulse subtil)
    const osc = actx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(45, now);
    osc.frequency.exponentialRampToValueAtTime(110, now + 0.45);
    osc.frequency.exponentialRampToValueAtTime(35, now + 0.9);

    const oscGain = actx.createGain();
    oscGain.gain.setValueAtTime(0.4, now);
    oscGain.gain.linearRampToValueAtTime(0.05, now + 0.9);

    osc.connect(oscGain);
    oscGain.connect(masterGain);
    osc.start(now);
    osc.stop(now + 0.95);

    // 2. Filtered cosmic noise whoosh (brise cosmique douce)
    // Buffer généré une seule fois puis réutilisé à chaque saut
    if (!noiseBuffer) {
      const bufferSize = Math.floor(actx.sampleRate * 0.8);
      noiseBuffer = actx.createBuffer(1, bufferSize, actx.sampleRate);
      const output = noiseBuffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        output[i] = Math.random() * 2 - 1;
      }
    }

    const whiteNoise = actx.createBufferSource();
    whiteNoise.buffer = noiseBuffer;

    const filter = actx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 2.0;
    filter.frequency.setValueAtTime(280, now);
    filter.frequency.exponentialRampToValueAtTime(1600, now + 0.35);
    filter.frequency.exponentialRampToValueAtTime(380, now + 0.8);

    const noiseGain = actx.createGain();
    noiseGain.gain.setValueAtTime(0.005, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.18, now + 0.3);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.8);

    whiteNoise.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(masterGain);

    whiteNoise.start(now);
    whiteNoise.stop(now + 0.95);
  } catch (err) {
    // Audio is optional and non-blocking
  }
}

export function playExitSound() {
  try {
    const actx = getAudioContext();
    if (!actx) return;

    const now = actx.currentTime;
    const masterGain = actx.createGain();
    masterGain.gain.setValueAtTime(0.001, now);
    masterGain.gain.exponentialRampToValueAtTime(0.12, now + 0.1);
    masterGain.gain.exponentialRampToValueAtTime(0.001, now + 0.5);
    masterGain.connect(actx.destination);

    const osc = actx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(60, now + 0.45);
    osc.connect(masterGain);

    osc.start(now);
    osc.stop(now + 0.5);
  } catch (e) {}
}
