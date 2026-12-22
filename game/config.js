// Reglas configurables de la partida (las edita el anfitrión desde la sala).

// [mínimo, máximo] de cada valor. lives 0 = infinitas; timeLimitMin 0 = sin límite de tiempo.
export const CONFIG_LIMITS = {
  lives: [0, 20],
  timeLimitMin: [0, 60],
  maxHp: [10, 500],
  damageBody: [1, 500],
  damageHead: [1, 500],
  respawnSec: [1, 60],
  shieldSec: [0, 15],
  magSize: [1, 100],
  reloadSec: [0.3, 10],
  // Avanzado: umbrales de reconocimiento (se aplican en los celulares al empezar la partida).
  appAccept: [0.4, 0.95],
  appMargin: [0, 0.3],
  faceAccept: [0.3, 0.8],
};

const BASE = {
  maxHp: 100, damageBody: 25, damageHead: 50, respawnSec: 5, shieldSec: 2, magSize: 12, reloadSec: 1.5,
};

export const PRESETS = {
  clasico: { label: 'Clásico', description: '3 vidas, gana el último en pie', ...BASE, lives: 3, timeLimitMin: 0 },
  rapido: { label: 'Rápido', description: '5 minutos, vidas infinitas, gana quien más elimine', ...BASE, lives: 0, timeLimitMin: 5, respawnSec: 4 },
  unTiro: { label: 'Un tiro', description: '1 vida y cualquier tiro elimina', ...BASE, lives: 1, timeLimitMin: 0, maxHp: 25, damageBody: 25, damageHead: 25, magSize: 6 },
  supervivencia: { label: 'Supervivencia', description: '1 vida con mucha salud', ...BASE, lives: 1, timeLimitMin: 0, maxHp: 300 },
};

export const RECOGNITION_DEFAULTS = { appAccept: 0.70, appMargin: 0.10, faceAccept: 0.55 };

export const DEFAULT_CONFIG = { preset: 'clasico', ...stripPreset(PRESETS.clasico), ...RECOGNITION_DEFAULTS };

function stripPreset(p) {
  const { label, description, ...rest } = p;
  return rest;
}

const clamp = (v, [lo, hi]) => Math.min(hi, Math.max(lo, v));

/** Valida lo que manda el anfitrión. Si trae `preset`, parte de ese modo y encima aplica los valores sueltos. */
export function cleanConfig(input, current) {
  const out = { ...current };
  if (input && typeof input.preset === 'string' && PRESETS[input.preset] && input.preset !== current.preset) {
    Object.assign(out, stripPreset(PRESETS[input.preset]), { preset: input.preset });
    return out; // al elegir un modo se cargan sus valores tal cual
  }
  let changed = false;
  for (const [key, range] of Object.entries(CONFIG_LIMITS)) {
    const v = Number(input?.[key]);
    if (input?.[key] === undefined || !Number.isFinite(v)) continue;
    const clean = clamp(key === 'reloadSec' || key.startsWith('app') || key === 'faceAccept' ? Math.round(v * 100) / 100 : Math.round(v), range);
    if (clean !== out[key]) { out[key] = clean; changed = true; }
  }
  if (changed && !Object.keys(CONFIG_LIMITS).every((k) => k in RECOGNITION_DEFAULTS || out[k] === PRESETS[out.preset]?.[k])) {
    out.preset = 'personalizado';
  }
  return out;
}

export function describeConfig(c) {
  const lives = c.lives ? `${c.lives} vida${c.lives > 1 ? 's' : ''}` : 'vidas infinitas';
  const time = c.timeLimitMin ? `${c.timeLimitMin} min` : 'sin límite de tiempo';
  return `${lives} · ${time} · ${c.maxHp} HP · cuerpo ${c.damageBody} / cabeza ${c.damageHead}`;
}
