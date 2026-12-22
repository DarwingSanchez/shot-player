// Sonidos sintetizados con WebAudio (sin archivos de audio).
let ctx = null;
let noiseBuf = null;

export function unlockAudio() {
  if (!ctx) {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 0.5, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === 'suspended') ctx.resume();
}

function noise({ dur, freq, vol, type = 'lowpass' }) {
  if (!ctx) return;
  const t = ctx.currentTime;
  const src = ctx.createBufferSource(); src.buffer = noiseBuf;
  const f = ctx.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(freq, t);
  f.frequency.exponentialRampToValueAtTime(Math.max(80, freq / 6), t + dur);
  const g = ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  src.connect(f).connect(g).connect(ctx.destination);
  src.start(t); src.stop(t + dur);
}

function tone({ freq, freqEnd = freq, dur, vol, type = 'sine', delay = 0 }) {
  if (!ctx) return;
  const t = ctx.currentTime + delay;
  const o = ctx.createOscillator(); o.type = type;
  o.frequency.setValueAtTime(freq, t); o.frequency.exponentialRampToValueAtTime(freqEnd, t + dur);
  const g = ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g).connect(ctx.destination);
  o.start(t); o.stop(t + dur);
}

export const sfx = {
  shot() { noise({ dur: 0.22, freq: 4000, vol: 0.9 }); tone({ freq: 160, freqEnd: 40, dur: 0.15, vol: 0.6, type: 'triangle' }); },
  distantShot() { noise({ dur: 0.18, freq: 900, vol: 0.18 }); },
  empty() { tone({ freq: 1800, dur: 0.03, vol: 0.2, type: 'square' }); },
  reload() { tone({ freq: 500, dur: 0.05, vol: 0.25, type: 'square' }); tone({ freq: 900, dur: 0.06, vol: 0.25, type: 'square', delay: 1.1 }); },
  hit() { tone({ freq: 1400, dur: 0.06, vol: 0.3 }); },
  headshot() { tone({ freq: 1900, dur: 0.05, vol: 0.35 }); tone({ freq: 2600, dur: 0.08, vol: 0.3, delay: 0.05 }); },
  kill() { tone({ freq: 880, dur: 0.1, vol: 0.3, type: 'square' }); tone({ freq: 1320, dur: 0.18, vol: 0.3, type: 'square', delay: 0.1 }); },
  hurt() { tone({ freq: 120, freqEnd: 60, dur: 0.25, vol: 0.7, type: 'sawtooth' }); },
  death() { tone({ freq: 400, freqEnd: 60, dur: 0.9, vol: 0.5, type: 'sawtooth' }); },
};

export function vibrate(pattern) { if (navigator.vibrate) navigator.vibrate(pattern); }
