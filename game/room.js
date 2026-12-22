// La sala: jugadores, anfitrión, reglas y ciclo de la partida (sala → cuenta regresiva → partida → resultados).
import path from 'node:path';
import { DEFAULT_CONFIG, PRESETS, CONFIG_LIMITS, cleanConfig, describeConfig } from './config.js';
import { MatchRecord } from './telemetry.js';

// Colores solo para pintar a cada jugador en la interfaz.
const COLORS = ['rojo', 'azul', 'verde', 'amarillo', 'morado', 'naranja', 'cian', 'rosado'];
// Huella de apariencia: tamaño máximo aceptado (debe coincidir con LIMITS en public/js/appearance.js).
const SIG_LIMITS = { face: { n: 8, len: 128 }, emb: { n: 12, len: 512 }, hist: { n: 12, len: 28 } };
const RECONNECT_GRACE_MS = 15000;
const COUNTDOWN_MS = 3000;
const PRESET_INFO = Object.fromEntries(Object.entries(PRESETS).map(([k, p]) => [k, { label: p.label, description: p.description }]));

export function createRoom({ code, log: baseLog, dataDir, dev = false, onDetach = () => {} }) {
  const log = (t) => baseLog(`[${code}] ${t}`);
  const sockets = new Set(); // conexiones que están en esta sala
  const allClients = () => sockets;
  let lastActivity = Date.now();
  let nextId = 1;
  let nextMatchId = 1;
  const players = new Map();
  let config = { ...DEFAULT_CONFIG };
  let phase = 'lobby'; // lobby | countdown | playing | ended
  let hostId = null;
  let match = null;     // { id, record, timers, startedAt, endsAt, countdownEndsAt, left: Map }
  let lastResults = null;
  // Tabla de la sesión (desde que arrancó el servidor), por nombre: como un torneo entre amigos.
  const session = { matches: 0, players: new Map(), last: null };

  // ---------- Envío ----------
  const send = (ws, msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };
  const broadcast = (msg) => { for (const p of players.values()) send(p.ws, msg); };
  const byToken = (token) => [...players.values()].find((p) => p.token === token);

  function publicPlayer(p) {
    return {
      id: p.id, name: p.name, color: p.color, online: p.online, host: p.id === hostId,
      inMatch: !!p.inMatch, hp: p.hp, lives: p.lives, alive: p.alive, eliminated: !!p.eliminated,
      shielded: Date.now() < (p.shieldUntil || 0), kills: p.stats?.kills ?? 0, deaths: p.stats?.deaths ?? 0,
    };
  }

  function stateMsg() {
    return {
      type: 'state', now: Date.now(), code, dev, phase, hostId, config, presets: PRESET_INFO, limits: CONFIG_LIMITS,
      session: sessionPublic(),
      match: match && { id: match.id, startedAt: match.startedAt ?? null, endsAt: match.endsAt ?? null, countdownEndsAt: match.countdownEndsAt ?? null },
      players: [...players.values()].map(publicPlayer),
      results: phase === 'ended' ? lastResults : null,
    };
  }
  function broadcastState() { const msg = stateMsg(); for (const ws of allClients()) send(ws, msg); }
  function broadcastSignatures() {
    broadcast({ type: 'signatures', list: [...players.values()].map((p) => ({ id: p.id, signature: p.signature })) });
  }

  function updateSession(rows, winner) {
    session.matches++;
    session.last = { winner: winner?.name ?? null, preset: PRESETS[config.preset]?.label ?? 'Personalizado' };
    for (const r of rows) {
      const key = r.name.toLowerCase();
      const s = session.players.get(key) ?? { name: r.name, color: r.color, played: 0, wins: 0, kills: 0, deaths: 0, shots: 0, hits: 0, heads: 0, streak: 0 };
      Object.assign(s, { name: r.name, color: r.color });
      s.played++; s.kills += r.kills; s.deaths += r.deaths; s.shots += r.shots; s.hits += r.hits; s.heads += r.hitsHead;
      if (r.winner) { s.wins++; s.streak++; } else s.streak = 0;
      session.players.set(key, s);
    }
  }

  function sessionPublic() {
    const standings = [...session.players.values()]
      .map((s) => ({ ...s, diff: s.kills - s.deaths, accuracy: s.shots ? Math.round((s.hits / s.shots) * 100) / 100 : 0 }))
      .sort((a, b) => b.wins - a.wins || b.diff - a.diff || b.kills - a.kills);
    return { matches: session.matches, last: session.last, standings };
  }

  function pickHost() {
    // El anfitrión conserva el rol mientras siga en la sala, aunque esté reconectándose (sus 15 s de espera).
    if (players.has(hostId)) return;
    const next = [...players.values()].filter((p) => p.online).sort((a, b) => a.id - b.id)[0] ?? [...players.values()][0];
    const changed = (next?.id ?? null) !== hostId;
    hostId = next?.id ?? null;
    if (changed && next) { broadcast({ type: 'info', text: `${next.name} ahora es el anfitrión 👑` }); log(`👑 ${next.name} es el anfitrión`); }
  }

  function nextColor() {
    const used = new Set([...players.values()].map((p) => p.color));
    return COLORS.find((c) => !used.has(c)) ?? COLORS[players.size % COLORS.length];
  }

  function cleanSignature(sig) {
    if (!sig || typeof sig !== 'object') return null;
    const out = {};
    for (const [key, { n, len }] of Object.entries(SIG_LIMITS)) {
      const list = Array.isArray(sig[key]) ? sig[key] : [];
      out[key] = list.slice(0, n)
        .filter((v) => Array.isArray(v) && v.length === len && v.every((x) => typeof x === 'number' && Number.isFinite(x)));
    }
    return out.emb.length || out.face.length ? out : null;
  }

  const newStats = () => ({ kills: 0, deaths: 0, shots: 0, shotsWithTarget: 0, hits: 0, hitsHead: 0,
    hitsBy: { cara: 0, cuerpo: 0, voto: 0 }, damageDealt: 0, damageTaken: 0, reportsAgainst: 0, reportsMade: 0 });

  function later(fn, ms) {
    if (!match) return;
    const m = match;
    const t = setTimeout(() => { m.timers.delete(t); if (match === m) fn(); }, ms);
    m.timers.add(t);
  }

  // ---------- Ciclo de la partida ----------
  function startMatch(by) {
    if (by.id !== hostId) return send(by.ws, { type: 'error', text: 'Solo el anfitrión puede empezar la partida' });
    if (phase !== 'lobby' && phase !== 'ended') return;
    const roster = [...players.values()].filter((p) => p.online && p.signature);
    if (roster.length < 2) return send(by.ws, { type: 'error', text: 'Se necesitan al menos 2 jugadores conectados' });

    match = { id: nextMatchId++, timers: new Set(), left: new Map() };
    const now = Date.now();
    for (const p of players.values()) {
      p.inMatch = roster.includes(p);
      Object.assign(p, { hp: config.maxHp, lives: config.lives || null, alive: true, eliminated: false,
        shieldUntil: now + COUNTDOWN_MS + config.shieldSec * 1000, stats: newStats() });
    }
    match.record = new MatchRecord({ id: match.id, room: code, config, players: roster });
    phase = 'countdown';
    lastResults = null;
    match.countdownEndsAt = now + COUNTDOWN_MS;
    log(`🏁 Partida #${match.id} (${config.preset}): ${describeConfig(config)} · ${roster.map((p) => p.name).join(', ')}`);
    later(() => {
      phase = 'playing';
      match.startedAt = Date.now();
      if (config.timeLimitMin) {
        match.endsAt = match.startedAt + config.timeLimitMin * 60000;
        later(() => finish('tiempo'), config.timeLimitMin * 60000);
      }
      broadcast({ type: 'matchStart' });
      broadcastState();
      later(broadcastState, config.shieldSec * 1000 + 50);
    }, COUNTDOWN_MS);
    broadcastState();
  }

  function contenders() {
    return [...players.values()].filter((p) => p.inMatch && !p.eliminated);
  }

  function checkEnd() {
    if (phase !== 'playing' && phase !== 'countdown') return;
    const alive = contenders();
    if (config.lives && alive.length <= 1) return finish('último en pie', alive[0] ?? null);
    if (alive.length < 2) return finish('sin rivales', alive[0] ?? null);
  }

  function snapshot(p) {
    const s = p.stats ?? newStats();
    return { id: p.id, name: p.name, color: p.color, ...s, hitsBy: { ...s.hitsBy },
      livesLeft: p.lives, eliminated: !!p.eliminated,
      accuracy: s.shots ? Math.round((s.hits / s.shots) * 100) / 100 : 0 };
  }

  function finish(reason, forcedWinner = null) {
    if (!match || (phase !== 'playing' && phase !== 'countdown')) return;
    for (const t of match.timers) clearTimeout(t);
    match.timers.clear();
    phase = 'ended';
    const rows = [
      ...[...players.values()].filter((p) => p.inMatch).map(snapshot),
      ...[...match.left.values()],
    ];
    let winner = forcedWinner ? rows.find((r) => r.id === forcedWinner.id) : null;
    if (!winner && reason !== 'servidor detenido') {
      const sorted = [...rows].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
      if (sorted[0] && (!sorted[1] || sorted[0].kills !== sorted[1].kills || sorted[0].deaths !== sorted[1].deaths)) winner = sorted[0];
    }
    for (const r of rows) r.winner = r === winner;
    updateSession(rows, winner);
    rows.sort((a, b) => Number(b.winner) - Number(a.winner) || b.kills - a.kills || a.deaths - b.deaths);

    const data = match.record.end({ reason, winner: winner ? { id: winner.id, name: winner.name } : null, results: rows });
    let file = null;
    try { file = match.record.save(dataDir); } catch (err) { log(`⚠️ No se pudo guardar la partida: ${err.message}`); }
    // Se guarda otra vez unos segundos después para incluir el último rendimiento que mandan los celulares.
    const rec = match.record;
    setTimeout(() => { try { rec.save(dataDir); } catch { /* ya quedó la primera versión */ } }, 3000);
    lastResults = { matchId: match.id, reason, winner: winner?.name ?? null, durationSec: data.durationSec, results: rows,
      saved: file ? path.basename(file) : null };
    for (const p of players.values()) p.alive = true;
    log(`🏆 Partida #${match.id} terminó (${reason}) · ganador: ${winner?.name ?? 'empate'} · ${data.durationSec}s · ${data.shots.length} disparos · ${data.reports.length} reportes`);
    if (file) log(`💾 Guardada en ${path.relative(process.cwd(), file)}`);
    broadcast({ type: 'matchEnd', ...lastResults });
    broadcastState();
  }

  function backToLobby(by) {
    if (by.id !== hostId || phase !== 'ended') return;
    phase = 'lobby';
    match = null;
    lastResults = null;
    for (const p of players.values()) { p.inMatch = false; p.eliminated = false; p.alive = true; p.hp = config.maxHp; p.lives = config.lives || null; }
    broadcastState();
  }

  function setConfig(by, input) {
    if (by.id !== hostId) return send(by.ws, { type: 'error', text: 'Solo el anfitrión cambia las reglas' });
    if (phase !== 'lobby' && phase !== 'ended') return;
    // Los umbrales de reconocimiento solo se cambian en modo dev.
    const clean = { ...(input ?? {}) };
    if (!dev) for (const k of ['appAccept', 'appMargin', 'faceAccept']) delete clean[k];
    config = cleanConfig(clean, config);
    broadcastState();
  }

  // ---------- Combate ----------
  function handleHit(shooter, { target, zone, by, score, shotId }) {
    if (phase !== 'playing' || !shooter.inMatch || !shooter.alive || shooter.eliminated) return;
    const victim = players.get(Number(target));
    if (!victim || victim === shooter || !victim.inMatch || !victim.alive || victim.eliminated || !victim.online) return;
    const method = ['cara', 'cuerpo', 'voto'].includes(by) ? by : null;
    const hitZone = zone === 'head' ? 'head' : 'body';
    const scoreNum = typeof score === 'number' && Number.isFinite(score) ? Math.round(score * 1000) / 1000 : null;
    if (Date.now() < victim.shieldUntil) {
      match.record.hit({ shooter: shooter.id, victim: victim.id, zone: hitZone, by: method, score: scoreNum, shotId, applied: false, blocked: 'escudo' });
      return;
    }
    const dmg = hitZone === 'head' ? config.damageHead : config.damageBody;
    const real = Math.min(dmg, victim.hp);
    victim.hp -= real;
    shooter.stats.hits++; if (hitZone === 'head') shooter.stats.hitsHead++;
    if (method) shooter.stats.hitsBy[method]++;
    shooter.stats.damageDealt += real; victim.stats.damageTaken += real;
    match.record.hit({ shooter: shooter.id, victim: victim.id, zone: hitZone, by: method, score: scoreNum, shotId, applied: true, dmg: real, hpLeft: victim.hp });
    log(`💥 ${shooter.name} → ${victim.name} (${hitZone === 'head' ? 'cabeza' : 'cuerpo'}, -${real}, queda ${victim.hp}) · por ${method ?? '?'}${scoreNum != null ? ` ${scoreNum}` : ''}`);
    send(victim.ws, { type: 'damaged', by: shooter.id, byName: shooter.name, zone: hitZone, hp: victim.hp });
    send(shooter.ws, { type: 'hitConfirmed', target: victim.id, zone: hitZone, dmg: real, killed: victim.hp === 0 });

    if (victim.hp === 0) {
      victim.alive = false;
      victim.stats.deaths++;
      shooter.stats.kills++;
      if (victim.lives != null) victim.lives--;
      const eliminated = victim.lives != null && victim.lives <= 0;
      match.record.kill({ killer: shooter.id, victim: victim.id, zone: hitZone, by: method, livesLeft: victim.lives });
      log(`☠️  ${shooter.name} eliminó a ${victim.name}${victim.lives != null ? ` (le quedan ${victim.lives} vidas)` : ''}`);
      broadcast({ type: 'kill', killer: shooter.id, killerName: shooter.name, killerColor: shooter.color,
        victim: victim.id, victimName: victim.name, victimColor: victim.color, zone: hitZone,
        eliminated, livesLeft: victim.lives, respawnMs: eliminated ? null : config.respawnSec * 1000 });
      if (eliminated) {
        victim.eliminated = true;
        match.record.elimination({ player: victim.id, by: shooter.id });
        log(`🪦 ${victim.name} se quedó sin vidas`);
        checkEnd();
      } else {
        later(() => {
          if (!players.has(victim.id) || phase !== 'playing') return;
          victim.hp = config.maxHp;
          victim.alive = true;
          victim.shieldUntil = Date.now() + config.shieldSec * 1000;
          send(victim.ws, { type: 'respawn' });
          broadcastState();
          later(broadcastState, config.shieldSec * 1000 + 50);
        }, config.respawnSec * 1000);
      }
    }
    broadcastState();
  }

  // ---------- Jugadores ----------
  function removePlayer(p, text) {
    clearTimeout(p.dropTimer);
    if (!players.has(p.id)) return;
    if (match && p.inMatch && (phase === 'playing' || phase === 'countdown')) {
      p.eliminated = true;
      match.left.set(p.id, { ...snapshot(p), left: true });
      match.record.disconnect(p.id, 'salió');
    }
    players.delete(p.id);
    p.signature = null; // la huella vive solo en memoria y se borra al salir
    log(`🚪 ${text}`);
    broadcast({ type: 'info', text });
    pickHost();
    checkEnd();
    broadcastState();
    broadcastSignatures();
  }

  function handleJoin(ws, msg, setMe) {
    const token = String(msg.token || '').slice(0, 64);
    const name = String(msg.name || '').trim().slice(0, 16) || 'Jugador';
    const device = typeof msg.device === 'string' ? msg.device.slice(0, 80) : null;
    const signature = cleanSignature(msg.signature);
    if (!token) { sockets.delete(ws); return send(ws, { type: 'joinError', reason: 'Falta el token de sesión' }); }
    const existing = byToken(token);
    if (!signature && !existing?.signature) { sockets.delete(ws); return send(ws, { type: 'joinError', reason: 'Primero regístrate (cara y cuerpo)' }); }

    let me;
    if (existing) {
      clearTimeout(existing.dropTimer);
      if (existing.ws && existing.ws !== ws) existing.ws.close(4000, 'replaced');
      Object.assign(existing, { ws, name, online: true, device: device ?? existing.device });
      if (signature) existing.signature = signature;
      me = existing;
      broadcast({ type: 'info', text: `${name} volvió` });
      log(`🔄 ${name} retomó su jugador`);
    } else {
      me = { id: nextId++, token, name, color: nextColor(), signature, device, ws, online: true, dropTimer: null,
        inMatch: false, hp: config.maxHp, lives: config.lives || null, alive: true, eliminated: false, shieldUntil: 0, stats: newStats() };
      players.set(me.id, me);
      broadcast({ type: 'info', text: `${name} entró a la sala` });
      log(`✅ ${name} entró a la sala (cara: ${signature.face.length}, cuerpo: ${signature.emb.length}) · ${players.size} en la sala`);
    }
    setMe(me);
    pickHost();
    if (match && me.inMatch && device) match.record.setDevice(me.id, device);
    send(ws, { type: 'welcome', id: me.id, alive: me.alive });
    broadcastState();
    broadcastSignatures();
  }

  // ---------- Conexión ----------
  /** Conecta un socket a esta sala y procesa su mensaje de entrada (join). */
  function attach(ws, joinMsg) {
    let me = null;
    sockets.add(ws);
    lastActivity = Date.now();
    handleJoin(ws, joinMsg, (p) => { me = p; });
    if (!me) { sockets.delete(ws); return false; } // no entró (p. ej. sin registro): puede intentar otra sala

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (msg.type === 'join' || msg.type === 'peek' || !me) return; // ya está dentro de esta sala
      lastActivity = Date.now();
      switch (msg.type) {
        case 'leave': { const p = me; me = null; sockets.delete(ws); onDetach(ws); removePlayer(p, `${p.name} salió`); break; }
        case 'setConfig': setConfig(me, msg.config); break;
        case 'startMatch': startMatch(me); break;
        case 'endMatch': if (me.id === hostId) finish('el anfitrión la terminó'); break;
        case 'backToLobby': backToLobby(me); break;
        case 'hit': handleHit(me, msg); break;
        case 'shot': // sonido para los demás + registro del disparo
          if (phase !== 'playing' || !me.inMatch || !me.alive) break;
          for (const p of players.values()) if (p !== me) send(p.ws, { type: 'shot', by: me.id });
          break;
        case 'shotInfo':
          if (!match || !me.inMatch || (phase !== 'playing' && phase !== 'ended')) break;
          me.stats.shots++;
          if (msg.info?.decision && msg.info.decision !== 'notarget') me.stats.shotsWithTarget++;
          match.record.shot(me.id, msg.id, msg.info);
          break;
        case 'reportFalseHit': {
          if (!match) break;
          const shooter = players.get(Number(msg.shooter));
          const linked = match.record.report(me.id, Number(msg.shooter));
          me.stats.reportsMade++;
          if (shooter) shooter.stats.reportsAgainst++;
          log(`🙋 ${me.name} dice que no le dieron (tiro de ${shooter?.name ?? '?'})${linked ? '' : ' · sin impacto reciente'}`);
          send(ws, { type: 'info', text: 'Gracias, quedó anotado para mejorar el reconocimiento' });
          break;
        }
        case 'perf':
          if (match && me.inMatch && (phase === 'playing' || phase === 'ended')) { match.record.perf(me.id, msg.perf); match.record.setDevice(me.id, msg.perf?.device); }
          break;
      }
    });

    ws.on('close', () => {
      sockets.delete(ws);
      lastActivity = Date.now();
      if (!me || me.ws !== ws) return;
      const p = me;
      p.ws = null;
      p.online = false;
      if (match && p.inMatch) match.record.disconnect(p.id, 'corte');
      broadcast({ type: 'info', text: `${p.name} se desconectó` });
      log(`📵 ${p.name} se desconectó (se guarda ${RECONNECT_GRACE_MS / 1000}s)`);
      broadcastState();
      p.dropTimer = setTimeout(() => removePlayer(p, `${p.name} salió (desconectado)`), RECONNECT_GRACE_MS);
    });
    return true;
  }

  return {
    code,
    attach,
    /** Lo que ve alguien antes de entrar: quién está y en qué va la sala. */
    info() {
      return { code, exists: true, phase, players: [...players.values()].map((p) => p.name),
        host: players.get(hostId)?.name ?? null };
    },
    /** Sala vacía hace rato: se puede borrar. */
    idleFor() { return players.size || sockets.size ? 0 : Date.now() - lastActivity; },
    /** Al apagar el servidor a mitad de partida, se guarda lo que haya. */
    saveOnExit() { if (match && (phase === 'playing' || phase === 'countdown')) finish('servidor detenido'); },
    get phase() { return phase; },
  };
}
