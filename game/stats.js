// Junta todas las partidas guardadas y saca números + recomendaciones para mejorar el juego.
import { PRESETS } from './config.js';

const presetName = (k) => PRESETS[k]?.label ?? (k === 'personalizado' ? 'Personalizado' : k);

const avg = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
const ratio = (a, b) => (b ? a / b : null);
const round = (x, d = 2) => (x == null ? null : Math.round(x * 10 ** d) / 10 ** d);
const BODY_METHODS = new Set(['cuerpo', 'voto']);

function histogram(values, lo, hi, step) {
  const bins = [];
  for (let x = lo; x < hi - 1e-9; x += step) bins.push({ from: round(x), to: round(x + step), n: 0 });
  for (const v of values) {
    if (v == null) continue;
    const i = Math.min(bins.length - 1, Math.max(0, Math.floor((v - lo) / step)));
    bins[i].n++;
  }
  return bins;
}

export function aggregate(matches) {
  const shots = matches.flatMap((m) => m.shots.map((s) => ({ ...s, cfg: m.config })));
  const hits = matches.flatMap((m) => m.hits.map((h) => ({ ...h, cfg: m.config })));
  const reports = matches.flatMap((m) => m.reports);
  const perf = matches.flatMap((m) => m.perf.map((p) => ({ ...p, name: m.players.find((x) => x.id === p.player)?.name })));

  // ---------- Disparos y reconocimiento ----------
  const outcomes = {};
  for (const s of shots) outcomes[s.decision ?? '?'] = (outcomes[s.decision ?? '?'] || 0) + 1;
  const withTarget = shots.filter((s) => s.decision && s.decision !== 'notarget');
  const decidable = withTarget.filter((s) => !['shielded', 'dead', 'loading', 'noplayers', 'error'].includes(s.decision));
  const recognized = decidable.filter((s) => s.decision === 'hit');
  const byMethod = { cara: 0, cuerpo: 0, voto: 0 };
  for (const s of recognized) if (s.by in byMethod) byMethod[s.by]++;

  const appliedHits = hits.filter((h) => h.applied);
  const reportsBy = { cara: 0, cuerpo: 0, voto: 0, desconocido: 0 };
  for (const r of reports) reportsBy[r.by in reportsBy ? r.by : 'desconocido']++;
  const hitsByMethod = { cara: 0, cuerpo: 0, voto: 0 };
  for (const h of appliedHits) if (h.by in hitsByMethod) hitsByMethod[h.by]++;
  const falseRate = {
    cara: ratio(reportsBy.cara, hitsByMethod.cara),
    cuerpo: ratio(reportsBy.cuerpo + reportsBy.voto, hitsByMethod.cuerpo + hitsByMethod.voto),
    total: ratio(reports.length, appliedHits.length),
  };

  // ---------- Umbrales: ¿qué tan cerca quedaron los tiros rechazados? ----------
  const rejected = decidable.filter((s) => s.decision === 'noid');
  const bodyAccepted = recognized.filter((s) => BODY_METHODS.has(s.by)).map((s) => s.best?.body);
  const bodyRejected = rejected.map((s) => s.best?.body);
  const nearBody = rejected.filter((s) => s.best?.body != null && s.best.body < s.cfg.appAccept && s.best.body >= s.cfg.appAccept - 0.05
    && (s.second?.body == null || s.best.body - s.second.body >= s.cfg.appMargin));
  const faceRejected = rejected.filter((s) => s.best?.face != null);
  const nearFace = faceRejected.filter((s) => s.best.face > s.cfg.faceAccept && s.best.face <= s.cfg.faceAccept + 0.07);
  const faceSeenRate = ratio(withTarget.filter((s) => s.faceSeen).length, withTarget.length);

  // ---------- Rendimiento por celular ----------
  const devices = new Map();
  for (const p of perf) {
    const key = `${p.name ?? '?'} · ${p.device ?? 'desconocido'}`;
    if (!devices.has(key)) devices.set(key, []);
    devices.get(key).push(p);
  }
  const perfRows = [...devices.entries()].map(([device, list]) => ({
    device, samples: list.length,
    fps: round(avg(list.map((p) => p.fps).filter((x) => x != null)), 1),
    detectMs: round(avg(list.map((p) => p.detectMs).filter((x) => x != null)), 0),
    idMs: round(avg(list.map((p) => p.idMs).filter((x) => x != null)), 0),
    faceRate: round(avg(list.map((p) => p.faceRate).filter((x) => x != null))),
  }));

  // ---------- Balance ----------
  const durations = matches.map((m) => m.durationSec).filter(Boolean);
  const kills = matches.flatMap((m) => m.kills);
  const playerSeconds = matches.reduce((s, m) => s + (m.durationSec || 0) * m.players.length, 0);
  const byPreset = {};
  for (const m of matches) {
    const k = presetName(m.config.preset);
    byPreset[k] ??= { matches: 0, durations: [], kills: 0 };
    byPreset[k].matches++; byPreset[k].durations.push(m.durationSec || 0); byPreset[k].kills += m.kills.length;
  }
  const endReasons = {};
  for (const m of matches) endReasons[m.endReason ?? '?'] = (endReasons[m.endReason ?? '?'] || 0) + 1;
  const headRate = ratio(appliedHits.filter((h) => h.zone === 'head').length, appliedHits.length);

  // ---------- Jugadores (histórico por nombre) ----------
  const people = new Map();
  for (const m of matches) {
    for (const r of m.results ?? []) {
      const key = r.name.toLowerCase();
      const p = people.get(key) ?? { name: r.name, matches: 0, wins: 0, kills: 0, deaths: 0, shots: 0, hits: 0, heads: 0, reportsAgainst: 0 };
      p.matches++; if (r.winner) p.wins++;
      p.kills += r.kills; p.deaths += r.deaths; p.shots += r.shots; p.hits += r.hits; p.heads += r.hitsHead; p.reportsAgainst += r.reportsAgainst ?? 0;
      people.set(key, p);
    }
  }
  const leaderboard = [...people.values()]
    .map((p) => ({ ...p, kd: round(p.deaths ? p.kills / p.deaths : p.kills), accuracy: round(ratio(p.hits, p.shots)) }))
    .sort((a, b) => b.wins - a.wins || b.kills - a.kills);

  // ---------- Recomendaciones ----------
  const recs = [];
  const lastCfg = matches.at(-1)?.config;
  const bodyHits = hitsByMethod.cuerpo + hitsByMethod.voto;
  if (!matches.length) recs.push({ level: 'info', text: 'Todavía no hay partidas guardadas. Jueguen una y vuelvan aquí.' });
  if (lastCfg && bodyHits >= 5 && falseRate.cuerpo > 0.05) {
    recs.push({ level: 'alta', text: `El cuerpo se equivoca seguido: ${pct(falseRate.cuerpo)} de sus impactos fueron reportados con "No fui yo". Sube "Umbral cuerpo" de ${lastCfg.appAccept} a ${round(Math.min(0.95, lastCfg.appAccept + 0.05))}.` });
  } else if (lastCfg && rejected.length >= 10 && nearBody.length / rejected.length >= 0.2 && (falseRate.cuerpo ?? 0) < 0.02) {
    recs.push({ level: 'media', text: `${pct(nearBody.length / rejected.length)} de los tiros no reconocidos quedaron a menos de 0,05 del umbral del cuerpo y casi no hay reportes. Prueba bajar "Umbral cuerpo" de ${lastCfg.appAccept} a ${round(lastCfg.appAccept - 0.03)}.` });
  }
  if (lastCfg && hitsByMethod.cara >= 5 && falseRate.cara > 0.03) {
    recs.push({ level: 'alta', text: `La cara tuvo ${pct(falseRate.cara)} de impactos reportados. Baja "Umbral cara" de ${lastCfg.faceAccept} a ${round(lastCfg.faceAccept - 0.05)} (más estricto).` });
  } else if (lastCfg && faceRejected.length >= 10 && nearFace.length / faceRejected.length >= 0.3 && !reportsBy.cara) {
    recs.push({ level: 'media', text: `Muchas caras quedaron justo por encima del umbral (${nearFace.length} de ${faceRejected.length}) sin reportes. Prueba subir "Umbral cara" de ${lastCfg.faceAccept} a ${round(lastCfg.faceAccept + 0.03)}.` });
  }
  if (withTarget.length >= 20 && faceSeenRate != null && faceSeenRate < 0.2) {
    recs.push({ level: 'media', text: `La cara solo se vio en ${pct(faceSeenRate)} de los tiros: casi todo depende del cuerpo. Ayuda registrarse con buena luz y que el registro capte bien el torso.` });
  }
  if (decidable.length >= 20 && ratio(recognized.length, decidable.length) < 0.25) {
    recs.push({ level: 'alta', text: `Solo ${pct(ratio(recognized.length, decidable.length))} de los tiros a alguien terminaron reconocidos. El reconocimiento está frenando el juego: revisa los umbrales y la luz.` });
  }
  for (const d of perfRows) {
    if (d.idMs > 600) recs.push({ level: 'media', text: `${d.device}: la identificación tarda ${d.idMs} ms. En ese celular conviene activar varios hilos o un modelo de cuerpo más liviano.` });
    if (d.fps != null && d.fps < 10) recs.push({ level: 'media', text: `${d.device}: solo ${d.fps} fps de detección. La mira va a sentirse lenta.` });
  }
  for (const [preset, b] of Object.entries(byPreset)) {
    const a = avg(b.durations);
    if (b.matches >= 2 && a < 120) recs.push({ level: 'baja', text: `Las partidas "${preset}" duran ${Math.round(a)} s en promedio: muy cortas. Sube vidas o salud.` });
    if (b.matches >= 2 && a > 900) recs.push({ level: 'baja', text: `Las partidas "${preset}" duran ${Math.round(a / 60)} min en promedio: largas. Baja vidas o salud, o pon límite de tiempo.` });
  }
  if (appliedHits.length >= 20 && headRate < 0.05) recs.push({ level: 'baja', text: `Casi no hay tiros a la cabeza (${pct(headRate)}). Puedes subir el daño a la cabeza para premiar la puntería.` });
  if (!recs.length) recs.push({ level: 'info', text: 'Todo se ve bien con los datos actuales. Sigan jugando para tener más números.' });

  return {
    generatedAt: new Date().toISOString(),
    overview: {
      matches: matches.length,
      totalMinutes: round(durations.reduce((a, b) => a + b, 0) / 60, 1),
      avgDurationSec: round(avg(durations), 0),
      players: people.size,
      endReasons,
      byPreset: Object.fromEntries(Object.entries(byPreset).map(([k, b]) => [k, { matches: b.matches, avgDurationSec: round(avg(b.durations), 0), kills: b.kills }])),
    },
    shots: {
      total: shots.length, withTarget: withTarget.length, outcomes,
      recognizedRate: round(ratio(recognized.length, decidable.length)),
      byMethod, faceSeenRate: round(faceSeenRate),
      avgIdMs: round(avg(shots.map((s) => s.idMs).filter((x) => x != null)), 0),
    },
    reliability: { appliedHits: appliedHits.length, reports: reports.length, reportsBy, hitsByMethod, falseRate: Object.fromEntries(Object.entries(falseRate).map(([k, v]) => [k, round(v, 3)])) },
    thresholds: {
      current: lastCfg ? { appAccept: lastCfg.appAccept, appMargin: lastCfg.appMargin, faceAccept: lastCfg.faceAccept } : null,
      bodyAccepted: histogram(bodyAccepted, 0.3, 1.0, 0.05),
      bodyRejected: histogram(bodyRejected, 0.3, 1.0, 0.05),
      nearBody: nearBody.length, rejected: rejected.length,
      faceRejected: faceRejected.length, nearFace: nearFace.length,
    },
    balance: {
      kills: kills.length, secondsPerKill: round(kills.length ? playerSeconds / kills.length : null, 0),
      headRate: round(headRate), shotsPerKill: round(ratio(shots.length, kills.length), 1),
    },
    perf: perfRows,
    leaderboard,
    recommendations: recs,
  };
}

function pct(x) { return x == null ? '—' : `${Math.round(x * 100)}%`; }
