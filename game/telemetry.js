// Registro de cada partida: disparos, reconocimiento, impactos, eliminaciones, reportes y rendimiento.
// Se guarda como JSON en data/partidas/ al terminar. No incluye caras, cuerpos ni fotos: solo números del juego.
import fs from 'node:fs';
import path from 'node:path';

export const TELEMETRY_VERSION = 1;

const num = (x, d = 3) => (typeof x === 'number' && Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : null);
const str = (x, n = 40) => (typeof x === 'string' ? x.slice(0, n) : null);

/** Limpia la info de un disparo que manda el celular (no confiamos en lo que llega). */
export function cleanShotInfo(info = {}) {
  const cand = (c) => (c && typeof c === 'object' ? { id: Number(c.id) || null, body: num(c.body), face: num(c.face) } : null);
  return {
    decision: str(info.decision, 16),   // hit | noid | notarget | shielded | dead | noplayers | loading | error
    by: str(info.by, 10),               // cara | cuerpo | voto | null
    reason: str(info.reason, 60),
    zone: info.zone === 'head' ? 'head' : info.zone === 'body' ? 'body' : null,
    victim: Number(info.victim) || null,
    best: cand(info.best),
    second: cand(info.second),
    faceSeen: !!info.faceSeen,
    bodyMode: str(info.bodyMode, 10),   // cuerpo | torso
    candidates: Number(info.candidates) || 0,
    idMs: num(info.idMs, 0),
  };
}

export function cleanPerf(p = {}) {
  return {
    fps: num(p.fps, 1), detectMs: num(p.detectMs, 0), idMs: num(p.idMs, 0), faceRate: num(p.faceRate, 2),
    device: str(p.device, 80), video: str(p.video, 12),
  };
}

export class MatchRecord {
  constructor({ id, room = null, config, players }) {
    this.data = {
      version: TELEMETRY_VERSION,
      id,
      room,
      startedAt: new Date().toISOString(),
      endedAt: null,
      durationSec: null,
      endReason: null,
      winner: null,
      config: { ...config },
      players: players.map((p) => ({ id: p.id, name: p.name, color: p.color, device: p.device ?? null })),
      shots: [],
      hits: [],
      kills: [],
      eliminations: [],
      reports: [],
      perf: [],
      disconnects: [],
      results: null,
    };
    this.t0 = Date.now();
  }

  t() { return Math.round((Date.now() - this.t0) / 100) / 10; } // segundos desde el inicio, 1 decimal

  shot(playerId, shotId, info) { this.data.shots.push({ t: this.t(), player: playerId, shotId: Number(shotId) || null, ...cleanShotInfo(info) }); }
  hit(e) { this.data.hits.push({ t: this.t(), ...e }); }
  kill(e) { this.data.kills.push({ t: this.t(), ...e }); }
  elimination(e) { this.data.eliminations.push({ t: this.t(), ...e }); }
  perf(playerId, p) { this.data.perf.push({ t: this.t(), player: playerId, ...cleanPerf(p) }); }
  disconnect(playerId, kind) { this.data.disconnects.push({ t: this.t(), player: playerId, kind }); }
  addPlayer(p) { if (!this.data.players.some((x) => x.id === p.id)) this.data.players.push({ id: p.id, name: p.name, color: p.color, device: p.device ?? null }); }
  setDevice(playerId, device) { const p = this.data.players.find((x) => x.id === playerId); if (p && device) p.device = str(device, 80); }

  /** "No fui yo": se enlaza con el último impacto de ese tirador a esa víctima (últimos 15 s). */
  report(victimId, shooterId) {
    const now = this.t();
    const hit = [...this.data.hits].reverse().find((h) => h.applied && h.victim === victimId && h.shooter === shooterId && now - h.t <= 15);
    if (hit) hit.disputed = true;
    this.data.reports.push({ t: now, victim: victimId, shooter: shooterId, hitT: hit?.t ?? null, by: hit?.by ?? null, score: hit?.score ?? null });
    return !!hit;
  }

  end({ reason, winner, results }) {
    this.data.endedAt = new Date().toISOString();
    this.data.durationSec = Math.round((Date.now() - this.t0) / 1000);
    this.data.endReason = reason;
    this.data.winner = winner;
    this.data.results = results;
    return this.data;
  }

  save(dir) {
    fs.mkdirSync(dir, { recursive: true });
    const stamp = this.data.startedAt.replace(/[:.]/g, '-').slice(0, 19);
    const file = path.join(dir, `${stamp}_sala-${this.data.room ?? 'x'}_partida-${this.data.id}.json`);
    fs.writeFileSync(file, JSON.stringify(this.data, null, 1));
    return file;
  }
}

export function loadMatches(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return null; } })
    .filter((m) => m && m.version === TELEMETRY_VERSION);
}
