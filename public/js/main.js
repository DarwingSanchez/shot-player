import { colorById } from './colors.js';
import { createDetector, findTarget, poseGeometry } from './vision.js';
import {
  loadAppearanceModels, appearanceReady, sampleAppearance, matchAppearance,
  emptySignature, addToSignature, Vote, MATCH,
} from './appearance.js';
import { connect } from './net.js';
import { sfx, unlockAudio, vibrate } from './audio.js';
import { createWeapon } from './weapon.js';

// ---------- Config fija del cliente ----------
const FIRE_INTERVAL_MS = 220;
const ID_EVERY_MS = 350;       // cada cuánto se identifica a quien está en la mira (cuerpo, OSNet)
const FACE_EVERY_MS = 700;     // la cara, con menos frecuencia
const PERF_EVERY_MS = 15000;   // cada cuánto se manda el rendimiento del celular durante la partida
const REPORT_WINDOW_MS = 6000; // tiempo para tocar "No fui yo" tras recibir un impacto
const REG_NEED = { face: 6, emb: 10 };  // muestras para completar el registro
const REG_SKIP_FACE_AFTER_MS = 10000;   // ofrecer "seguir sin cara" si no se ve la cara

const $ = (id) => document.getElementById(id);
const el = {
  lobby: $('lobby'), game: $('game'), room: $('room'), results: $('results'),
  nameInput: $('nameInput'), joinBtn: $('joinBtn'), lobbyMsg: $('lobbyMsg'),
  modeJoin: $('modeJoin'), modeCreate: $('modeCreate'), joinBox: $('joinBox'), createBox: $('createBox'),
  codeInput: $('codeInput'), roomPeek: $('roomPeek'), roomCode: $('roomCode'), inviteBtn: $('inviteBtn'),
  inviteModal: $('inviteModal'), inviteCode: $('inviteCode'), inviteQr: $('inviteQr'), inviteUrl: $('inviteUrl'),
  inviteShare: $('inviteShare'), inviteClose: $('inviteClose'),
  regStatus: $('regStatus'), registerBtn: $('registerBtn'),
  register: $('register'), regVideo: $('regVideo'), regOverlay: $('regOverlay'), regHelp: $('regHelp'),
  regBar: $('regBar'), regCounts: $('regCounts'), regCancel: $('regCancel'), regSkipFace: $('regSkipFace'),
  roomStatus: $('roomStatus'), roomPlayers: $('roomPlayers'), playerCount: $('playerCount'), modeOwner: $('modeOwner'),
  modes: $('modes'), rulesSummary: $('rulesSummary'), customize: $('customize'), mainSteppers: $('mainSteppers'),
  moreSteppers: $('moreSteppers'), devSteppers: $('devSteppers'), sessionTable: $('sessionTable'), sessionCount: $('sessionCount'),
  startBtn: $('startBtn'), roomMsg: $('roomMsg'), roomLeave: $('roomLeave'),
  resultsTitle: $('resultsTitle'), resultsSub: $('resultsSub'), resultsTable: $('resultsTable'), awards: $('awards'),
  resultsSession: $('resultsSession'), backBtn: $('backBtn'), resultsWait: $('resultsWait'),
  video: $('video'), overlay: $('overlay'), crosshair: $('crosshair'), hitmarker: $('hitmarker'), dmgNumbers: $('dmgNumbers'),
  targetLabel: $('targetLabel'), meName: $('meName'), hpFill: $('hpFill'), lives: $('lives'), timer: $('timer'),
  scoreboard: $('scoreboard'), killfeed: $('killfeed'), toast: $('toast'), status: $('status'),
  weapon: $('weapon'), muzzle: $('muzzle'), tracer: $('tracer'), ammoRing: $('ammoRing'), ammo: $('ammo'), ammoCount: $('ammoCount'), ammoMax: $('ammoMax'),
  fireBtn: $('fireBtn'), reloadBtn: $('reloadBtn'), debugBtn: $('debugBtn'), leaveBtn: $('leaveBtn'),
  endMatchBtn: $('endMatchBtn'), reportBtn: $('reportBtn'), countdown: $('countdown'), damage: $('damageVignette'),
  death: $('deathScreen'), deathBy: $('deathBy'), respawnLine: $('respawnLine'), respawnCount: $('respawnCount'),
  perf: $('perf'), idDebug: $('idDebug'),
};

// ---------- Estado ----------
const state = {
  myId: null, players: [], signatures: new Map(), mySignature: null, joined: false,
  phase: 'lobby', hostId: null, config: null, presets: {}, match: null, results: null, clockOffset: 0, dev: false, session: null,
  roomCode: null, entryMode: 'create', inviteUrl: null,
  alive: true, ammo: 12, reloading: false, lastShot: 0, shotSeq: 0,
  detector: null, poses: [], target: null, debug: false, screen: 'lobby',
};
// Identificación de quien está en la mira.
const aim = { vote: new Vote(5, 2), id: null, last: null, shot: null, busy: false, lastRun: 0, lastFaceAt: 0, lastTargetAt: 0, faceSeen: 0, samples: 0 };
const me = () => state.players.find((p) => p.id === state.myId);
const isHost = () => state.myId != null && state.myId === state.hostId;
const serverNow = () => Date.now() + state.clockOffset;
const cfg = () => state.config ?? { maxHp: 100, magSize: 12, reloadSec: 1.5 };

// Token por pestaña (sessionStorage): sobrevive a recargar, y dos pestañas son dos jugadores.
const TOKEN = sessionStorage.getItem('sp_token') || (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`);
sessionStorage.setItem('sp_token', TOKEN);
const DEVICE = (navigator.userAgent.match(/\(([^)]+)\)/)?.[1] ?? navigator.platform ?? 'desconocido').slice(0, 70);
const typedCode = () => el.codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
// Si ya estamos en una sala (reconexión), volvemos a esa; si no, creamos o entramos con el código escrito.
const joinMsg = () => ({ type: 'join', token: TOKEN, name: el.nameInput.value.trim(), signature: state.mySignature, device: DEVICE,
  create: !state.roomCode && state.entryMode === 'create', code: state.roomCode ?? typedCode() });

// ---------- Red ----------
const net = connect(onMessage, (s) => {
  if (s === 'closed' && state.joined) setStatus('Conexión perdida, reconectando…');
  if (s === 'replaced') { state.joined = false; show('lobby'); el.lobbyMsg.textContent = 'Tu jugador se abrió en otra pestaña.'; }
  if (s === 'open' && state.joined) { net.send(joinMsg()); setStatus(''); }
});

function onMessage(msg) {
  switch (msg.type) {
    case 'state': {
      const prevPhase = state.phase;
      state.clockOffset = msg.now - Date.now();
      if (msg.code && msg.code !== state.roomCode) onEnteredRoom(msg.code);
      Object.assign(state, { players: msg.players, phase: msg.phase, hostId: msg.hostId, config: msg.config,
        presets: msg.presets, match: msg.match, results: msg.results ?? state.results, dev: !!msg.dev, session: msg.session });
      document.body.classList.toggle('dev', state.dev);
      if (!state.dev && state.debug) { state.debug = false; el.debugBtn.classList.remove('active'); }
      applyRecognitionConfig();
      if (state.joined) {
        const m = me();
        if (m) { state.alive = m.alive; }
        if (prevPhase !== 'countdown' && msg.phase === 'countdown') onMatchCountdown();
        route();
        renderRoom();
        renderHud();
      }
      break;
    }
    case 'signatures':
      state.signatures = new Map(msg.list.map((x) => [x.id, x.signature]));
      break;
    case 'joinError':
      el.lobbyMsg.textContent = msg.noRoom && state.joined
        ? 'La sala se cerró (¿se reinició el servidor?). Crea una sala nueva o pide el código otra vez.'
        : msg.reason;
      if (msg.noRoom) { state.roomCode = null; setEntryMode('join'); peekRoom(); }
      if (state.joined) { state.joined = false; exitGame(); show('lobby'); }
      break;
    case 'roomInfo':
      renderPeek(msg);
      break;
    case 'welcome':
      state.myId = msg.id;
      if (!state.joined) { state.joined = true; requestWakeLock(); }
      route();
      renderRoom();
      break;
    case 'error':
      el.roomMsg.textContent = msg.text;
      toast(msg.text);
      break;
    case 'matchStart':
      sfx.kill();
      toast('¡A jugar!');
      break;
    case 'matchEnd':
      sendPerf(); // el último tramo de rendimiento, aunque la partida haya sido corta
      state.results = msg;
      route();
      break;
    case 'damaged':
      sfx.hurt(); vibrate(msg.zone === 'head' ? [80, 40, 120] : 90);
      flashDamage();
      toast(`${msg.byName} te dio${msg.zone === 'head' ? ' en la cabeza' : ''}`);
      offerReport(msg.by);
      break;
    case 'hitConfirmed':
      showHitmarker(msg.zone, msg.killed);
      showDamage(msg);
      if (msg.killed) sfx.kill(); else if (msg.zone === 'head') sfx.headshot(); else sfx.hit();
      break;
    case 'kill':
      addKillfeed(msg);
      if (msg.victim === state.myId) onDeath(msg);
      break;
    case 'respawn':
      onRespawn();
      break;
    case 'shot':
      sfx.distantShot();
      break;
    case 'info':
      if (state.joined) { addFeedLine(msg.text); if (state.screen !== 'game') el.roomMsg.textContent = msg.text; }
      break;
  }
}

// Los umbrales de reconocimiento los decide el anfitrión en la sala (Avanzado).
function applyRecognitionConfig() {
  const c = state.config;
  if (!c) return;
  MATCH.APP_ACCEPT = c.appAccept;
  MATCH.APP_MARGIN = c.appMargin;
  MATCH.FACE_ACCEPT = c.faceAccept;
}

// ---------- Pantallas ----------
function show(screen) {
  state.screen = screen;
  for (const s of ['lobby', 'register', 'room', 'results', 'game']) el[s].classList.toggle('hidden', s !== screen);
}

// Decide qué pantalla mostrar según la fase de la partida.
function route() {
  if (!state.joined) return;
  if (state.screen === 'register') return;
  const m = me();
  const inMatch = !!m?.inMatch;
  if ((state.phase === 'countdown' || state.phase === 'playing') && inMatch) {
    if (state.screen !== 'game') enterGame();
  } else if (state.phase === 'ended' && state.results && inMatch) {
    if (state.screen !== 'results') { exitGame(); show('results'); }
    renderResults();
  } else if (state.screen !== 'room') {
    exitGame();
    show('room');
  }
}

// ---------- Carga de modelos (empieza apenas abre la página) ----------
let detectorPromise = null;
function loadDetector() {
  detectorPromise ??= createDetector()
    .then((d) => { state.detector = d; return d; })
    .catch((err) => { detectorPromise = null; throw err; });
  return detectorPromise;
}
function loadAllModels(onProgress) {
  return Promise.all([loadDetector(), loadAppearanceModels(onProgress)]);
}

// ---------- Registro / entrada ----------
function validateLobby() {
  const code = typedCode();
  const roomOk = state.entryMode === 'create' || code.length === 4;
  el.joinBtn.disabled = !(el.nameInput.value.trim() && state.mySignature && roomOk);
  el.joinBtn.textContent = !state.mySignature ? 'Primero regístrate 👆'
    : state.entryMode === 'create' ? '✨ Crear sala y entrar'
      : code.length === 4 ? `Entrar a la sala ${code}` : 'Escribe el código de la sala';
}

// ---------- Elegir sala: crear o unirse con código ----------
function setEntryMode(mode) {
  state.entryMode = mode;
  el.modeJoin.classList.toggle('active', mode === 'join');
  el.modeCreate.classList.toggle('active', mode === 'create');
  el.joinBox.classList.toggle('hidden', mode !== 'join');
  el.createBox.classList.toggle('hidden', mode !== 'create');
  if (mode === 'join') setTimeout(() => { if (!typedCode()) el.codeInput.focus(); }, 50);
  validateLobby();
}
el.modeJoin.addEventListener('click', () => setEntryMode('join'));
el.modeCreate.addEventListener('click', () => setEntryMode('create'));

let peekTimer = null;
function peekRoom() {
  const code = typedCode();
  clearTimeout(peekTimer);
  if (code.length < 4) { el.roomPeek.className = 'room-peek'; el.roomPeek.textContent = code ? `Faltan ${4 - code.length}…` : 'Pídele el código a quien ya está en la sala'; return; }
  el.roomPeek.className = 'room-peek'; el.roomPeek.textContent = 'Buscando la sala…';
  peekTimer = setTimeout(() => net.send({ type: 'peek', code }), 150);
}
function renderPeek(info) {
  if (info.code !== typedCode()) return;
  if (!info.exists) { el.roomPeek.className = 'room-peek bad'; el.roomPeek.textContent = `No hay ninguna sala ${info.code}. Revisa el código.`; return; }
  const n = info.players.length;
  el.roomPeek.className = 'room-peek ok';
  el.roomPeek.textContent = `✓ Sala ${info.code}${n ? ` · ${info.players.slice(0, 4).join(', ')}${n > 4 ? ` y ${n - 4} más` : ''}` : ' · vacía'}${info.phase === 'playing' || info.phase === 'countdown' ? ' · jugando ahora' : ''}`;
}
el.codeInput.addEventListener('input', () => {
  const clean = typedCode();
  if (el.codeInput.value !== clean) el.codeInput.value = clean;
  peekRoom();
  validateLobby();
});

function onEnteredRoom(code) {
  state.roomCode = code;
  el.codeInput.value = code;
  setEntryMode('join');
  // La URL queda con el código: si recargas, vuelves a la misma sala.
  history.replaceState(null, '', `?sala=${code}`);
}

// ---------- Invitar: código grande + QR + compartir ----------
async function openInvite() {
  if (!state.roomCode) return;
  el.inviteCode.textContent = state.roomCode;
  el.inviteQr.textContent = 'Generando QR…';
  el.inviteUrl.textContent = '';
  el.inviteShare.textContent = navigator.share ? 'Compartir enlace' : 'Copiar enlace';
  el.inviteModal.classList.remove('hidden');
  try {
    const r = await (await fetch(`/api/invite?code=${state.roomCode}`, { cache: 'no-store' })).json();
    state.inviteUrl = r.url;
    el.inviteQr.innerHTML = r.svg;
    el.inviteUrl.textContent = r.url;
  } catch {
    el.inviteQr.textContent = 'No se pudo generar el QR. Usa el código.';
  }
}
el.inviteBtn.addEventListener('click', openInvite);
el.inviteClose.addEventListener('click', () => el.inviteModal.classList.add('hidden'));
el.inviteModal.addEventListener('click', (e) => { if (e.target === el.inviteModal) el.inviteModal.classList.add('hidden'); });
el.inviteShare.addEventListener('click', async () => {
  const url = state.inviteUrl;
  if (!url) return;
  const text = `Únete a mi sala de Shot Payler: código ${state.roomCode}`;
  try {
    if (navigator.share) await navigator.share({ title: 'Shot Payler', text, url });
    else { await navigator.clipboard.writeText(url); el.inviteShare.textContent = '¡Copiado! ✓'; }
  } catch { /* el usuario canceló */ }
});

el.nameInput.value = localStorage.getItem('sp_name') || '';
el.nameInput.addEventListener('input', validateLobby);
el.joinBtn.addEventListener('click', async () => {
  el.lobbyMsg.textContent = '';
  unlockAudio();
  localStorage.setItem('sp_name', el.nameInput.value.trim());
  try {
    await startCamera(); // hay que pedirla dentro de un toque del usuario (iOS)
  } catch (err) {
    el.lobbyMsg.textContent = `No se pudo abrir la cámara: ${err.message}`;
    return;
  }
  net.send(joinMsg());
});

function leaveRoom() {
  net.send({ type: 'leave' });
  state.joined = false;
  state.myId = null;
  state.roomCode = null;
  state.session = null;
  el.inviteModal.classList.add('hidden');
  clearInterval(respawnTimer);
  el.death.classList.add('hidden');
  exitGame();
  document.exitFullscreen?.().catch(() => {});
  show('lobby');
}
// ---------- Sala ----------
const MODE_ICONS = { clasico: '❤️', rapido: '⏱️', unTiro: '🎯', supervivencia: '🛡️', personalizado: '✏️' };
const shotsToKill = (hp, dmg) => Math.max(1, Math.ceil(hp / Math.max(1, dmg)));

// Reglas como las entiende un jugador: "tiros para eliminar" en vez de salud y daño.
const STEPPERS = {
  main: [
    { key: 'lives', label: 'Vidas', hint: 'cuántas veces puedes caer', step: 1, min: 0, max: 20, fmt: (v) => (v ? v : '∞') },
    { key: 'timeLimitMin', label: 'Duración', hint: 'la partida termina al acabarse', step: 1, min: 0, max: 60, fmt: (v) => (v ? `${v} min` : 'Sin límite') },
    { key: 'shotsBody', label: 'Tiros para eliminar', hint: 'al cuerpo', step: 1, min: 1, max: 20, fmt: (v) => v,
      get: (c) => shotsToKill(c.maxHp, c.damageBody), set: (c, n) => ({ damageBody: Math.ceil(c.maxHp / n) }) },
    { key: 'magSize', label: 'Balas por cargador', step: 1, min: 1, max: 100, fmt: (v) => v },
  ],
  more: [
    { key: 'shotsHead', label: 'Tiros a la cabeza para eliminar', step: 1, min: 1, max: 20, fmt: (v) => v,
      get: (c) => shotsToKill(c.maxHp, c.damageHead), set: (c, n) => ({ damageHead: Math.ceil(c.maxHp / n) }) },
    { key: 'respawnSec', label: 'Reaparición', hint: 'segundos para volver', step: 1, min: 1, max: 60, fmt: (v) => `${v} s` },
    { key: 'shieldSec', label: 'Escudo al reaparecer', step: 1, min: 0, max: 15, fmt: (v) => (v ? `${v} s` : 'Sin escudo') },
    { key: 'reloadSec', label: 'Tiempo de recarga', step: 0.5, min: 0.5, max: 10, fmt: (v) => `${v} s` },
  ],
  dev: [
    { key: 'appAccept', label: 'Umbral cuerpo', hint: 'más alto = más estricto', step: 0.01, min: 0.4, max: 0.95, fmt: (v) => v.toFixed(2) },
    { key: 'appMargin', label: 'Margen cuerpo', hint: 'ventaja sobre el segundo', step: 0.01, min: 0, max: 0.3, fmt: (v) => v.toFixed(2) },
    { key: 'faceAccept', label: 'Umbral cara', hint: 'más bajo = más estricto', step: 0.01, min: 0.3, max: 0.8, fmt: (v) => v.toFixed(2) },
  ],
};

function renderSteppers(container, list, editable) {
  const c = state.config;
  container.innerHTML = list.map((s) => {
    const v = s.get ? s.get(c) : c[s.key];
    return `<div class="stepper"><span class="lbl">${s.label}${s.hint ? `<small>${s.hint}</small>` : ''}</span>
      <span class="ctl"><button data-k="${s.key}" data-d="-1" ${!editable || v <= s.min ? 'disabled' : ''}>−</button>
      <span class="val">${s.fmt(v)}</span>
      <button data-k="${s.key}" data-d="1" ${!editable || v >= s.max ? 'disabled' : ''}>+</button></span></div>`;
  }).join('');
  for (const b of container.querySelectorAll('button[data-k]')) {
    b.onclick = () => {
      const s = list.find((x) => x.key === b.dataset.k);
      const cur = s.get ? s.get(state.config) : state.config[s.key];
      const next = Math.min(s.max, Math.max(s.min, Math.round((cur + s.step * Number(b.dataset.d)) * 100) / 100));
      net.send({ type: 'setConfig', config: s.set ? s.set(state.config, next) : { [s.key]: next } });
    };
  }
}

function rulesChips(c) {
  const sb = shotsToKill(c.maxHp, c.damageBody), sh = shotsToKill(c.maxHp, c.damageHead);
  return [
    c.lives ? `❤️ ${c.lives} ${c.lives === 1 ? 'vida' : 'vidas'}` : '♾️ Vidas infinitas',
    c.timeLimitMin ? `⏱️ ${c.timeLimitMin} min` : '⏱️ Sin límite de tiempo',
    `🔫 ${sb} ${sb === 1 ? 'tiro' : 'tiros'} para eliminar${sh < sb ? ` (${sh} a la cabeza)` : ''}`,
    `🧨 ${c.magSize} balas`,
    ...(c.lives === 1 ? [] : [`🔄 Vuelves en ${c.respawnSec} s`]),
  ];
}

el.roomLeave.addEventListener('click', leaveRoom);
el.startBtn.addEventListener('click', () => { unlockAudio(); el.roomMsg.textContent = ''; net.send({ type: 'startMatch' }); });
el.backBtn.addEventListener('click', () => net.send({ type: 'backToLobby' }));

function renderRoom() {
  if (!state.config) return;
  const host = isHost();
  const hostName = state.players.find((p) => p.host)?.name ?? 'el anfitrión';
  const online = state.players.filter((p) => p.online);
  const playing = state.phase === 'countdown' || state.phase === 'playing';
  const editable = host && !playing;

  el.roomCode.textContent = state.roomCode ?? '';
  el.roomStatus.textContent = playing ? '🎮 Hay una partida en curso: entras en la siguiente.'
    : state.session?.last ? `Última partida: ${state.session.last.winner ? `ganó ${state.session.last.winner} 🏆` : 'empate'}`
      : 'Elijan el modo y a jugar.';

  // Jugadores
  el.playerCount.textContent = `${online.length} conectado${online.length === 1 ? '' : 's'}`;
  const cards = state.players.map((p) => {
    const col = colorById(p.color).hex;
    const tag = p.id === state.myId ? 'Tú' : !p.online ? 'Desconectado' : playing && p.inMatch ? 'Jugando' : 'Listo';
    return `<div class="pcard ${p.id === state.myId ? 'is-me' : ''} ${p.online ? '' : 'off'}">
      ${p.host ? '<span class="crown" title="Anfitrión">👑</span>' : ''}
      <div class="avatar" style="background:${col}">${escapeHtml(p.name.slice(0, 1).toUpperCase())}</div>
      <div class="pname">${escapeHtml(p.name)}</div><div class="ptag">${tag}</div></div>`;
  });
  if (online.length < 2) cards.push('<button class="pcard empty" data-invite>➕<br>Invita a alguien<br>con el código o el QR</button>');
  el.roomPlayers.innerHTML = cards.join('');
  el.roomPlayers.querySelector('[data-invite]')?.addEventListener('click', openInvite);

  // Modos
  el.modeOwner.textContent = host ? 'tú eliges 👑' : `elige ${hostName}`;
  const modes = Object.entries(state.presets);
  if (state.config.preset === 'personalizado') modes.push(['personalizado', { label: 'Personalizado', description: 'Reglas a tu medida' }]);
  el.modes.innerHTML = modes.map(([k, p]) => `<button class="mode ${state.config.preset === k ? 'active' : ''}" data-preset="${k}" ${editable && k !== 'personalizado' ? '' : 'disabled'}>
      <span class="ico">${MODE_ICONS[k] ?? '🎮'}</span><b>${p.label}</b><span>${p.description}</span></button>`).join('');
  for (const b of el.modes.querySelectorAll('[data-preset]')) {
    if (!b.disabled) b.onclick = () => net.send({ type: 'setConfig', config: { preset: b.dataset.preset } });
  }
  el.rulesSummary.innerHTML = rulesChips(state.config).map((t) => `<span class="chip">${t}</span>`).join('');

  // Ajustes: solo el anfitrión los ve
  el.customize.classList.toggle('hidden', !editable);
  renderSteppers(el.mainSteppers, STEPPERS.main, editable);
  renderSteppers(el.moreSteppers, STEPPERS.more, editable);
  if (state.dev) renderSteppers(el.devSteppers, STEPPERS.dev, editable);

  // Sesión
  el.sessionCount.textContent = state.session?.matches ? `${state.session.matches} partida${state.session.matches === 1 ? '' : 's'}` : '';
  el.sessionTable.innerHTML = sessionTableHtml();

  // Botón principal
  el.startBtn.classList.toggle('hidden', !host || playing);
  el.startBtn.disabled = online.length < 2;
  el.startBtn.textContent = online.length < 2 ? 'Faltan jugadores' : `▶ Empezar · ${state.presets[state.config.preset]?.label ?? 'Personalizado'}`;
  el.roomMsg.textContent = playing ? 'La partida está en curso…'
    : !host ? `Esperando a que ${hostName} empiece la partida…`
      : online.length < 2 ? 'Se necesitan al menos 2 jugadores conectados' : '';
}

function sessionTableHtml() {
  const rows = state.session?.standings ?? [];
  if (!rows.length) return '<p class="empty-note">Aún no han jugado partidas en esta sesión.</p>';
  const medal = ['🥇', '🥈', '🥉'];
  return `<div class="table-wrap"><table class="score-table">
    <tr><th class="pos">#</th><th class="name">Jugador</th><th title="Partidas jugadas">PJ</th><th title="Victorias">🏆</th><th title="Eliminaciones">Elim</th><th title="Muertes">Muertes</th><th title="Diferencia">Dif</th></tr>
    ${rows.map((r, i) => `<tr class="${i === 0 ? 'lead' : ''}">
      <td class="pos">${medal[i] ?? i + 1}</td>
      <td class="name"><span class="dot" style="background:${colorById(r.color).hex}"></span>${escapeHtml(r.name)}${r.streak >= 2 ? ` 🔥${r.streak}` : ''}</td>
      <td>${r.played}</td><td>${r.wins}</td><td>${r.kills}</td><td>${r.deaths}</td>
      <td class="${r.diff > 0 ? 'pos-up' : r.diff < 0 ? 'pos-down' : ''}">${r.diff > 0 ? '+' : ''}${r.diff}</td></tr>`).join('')}
  </table></div>`;
}

// ---------- Resultados ----------
const REASONS = { 'último en pie': 'Último en pie', tiempo: 'Se acabó el tiempo', 'sin rivales': 'Se quedó sin rivales',
  'el anfitrión la terminó': 'El anfitrión la terminó', 'servidor detenido': 'Se apagó el servidor' };

// Premios de la partida, para que se sienta como el final de un partido.
// Cada premio va a alguien distinto (si nadie más califica, ese premio no sale).
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
function awardsFor(rows) {
  const out = [];
  const taken = new Set();
  const give = (ico, title, f, ok, detail) => {
    const p = rows.filter((r) => ok(r) && !taken.has(r.id)).sort((a, b) => f(b) - f(a))[0];
    if (!p) return;
    taken.add(p.id);
    out.push([ico, title, p.name, detail(p)]);
  };
  give('⭐', 'MVP', () => 0, (r) => r.winner, (r) => plural(r.kills, 'eliminación', 'eliminaciones'));
  give('💀', 'Más eliminaciones', (r) => r.kills, (r) => r.kills > 0, (r) => plural(r.kills, 'eliminación', 'eliminaciones'));
  give('🎯', 'Mejor puntería', (r) => r.accuracy, (r) => r.shots >= 3 && r.hits > 0, (r) => `${Math.round(r.accuracy * 100)}% de tiros`);
  give('🤯', 'Rey de la cabeza', (r) => r.hitsHead, (r) => r.hitsHead > 0, (r) => plural(r.hitsHead, 'tiro a la cabeza', 'tiros a la cabeza'));
  give('🛡️', 'El más difícil de cazar', (r) => -r.deaths, (r) => !r.left && rows.length > 2, (r) => plural(r.deaths, 'muerte', 'muertes'));
  return out.slice(0, 4);
}

function renderResults() {
  const r = state.results;
  if (!r) return;
  el.resultsTitle.textContent = r.winner ? `¡Ganó ${r.winner}!` : 'Empate';
  const mins = Math.floor(r.durationSec / 60), secs = r.durationSec % 60;
  el.resultsSub.textContent = `${REASONS[r.reason] ?? r.reason} · ${mins}:${String(secs).padStart(2, '0')}`;
  el.awards.innerHTML = awardsFor(r.results).map(([ico, title, name, detail]) =>
    `<div class="award"><span class="ico">${ico}</span><b>${escapeHtml(name)}</b><span>${title} · ${detail}</span></div>`).join('');
  const dev = state.dev;
  el.resultsTable.innerHTML = `<tr><th class="name">Jugador</th><th>Elim</th><th>Muertes</th><th>Puntería</th>${dev ? '<th>Cara/Cuerpo</th><th>🙋</th>' : ''}</tr>`
    + r.results.map((p) => `<tr class="${p.winner ? 'lead' : ''}">
      <td class="name"><span class="dot" style="background:${colorById(p.color).hex}"></span>${escapeHtml(p.name)}${p.winner ? ' 🏆' : ''}${p.left ? ' (salió)' : ''}</td>
      <td>${p.kills}</td><td>${p.deaths}</td><td>${p.shots ? `${Math.round(p.accuracy * 100)}%` : '—'}</td>
      ${dev ? `<td>${p.hitsBy.cara}/${p.hitsBy.cuerpo + p.hitsBy.voto}</td><td>${p.reportsAgainst}</td>` : ''}</tr>`).join('');
  el.resultsSession.innerHTML = sessionTableHtml();
  el.backBtn.classList.toggle('hidden', !isHost());
  el.resultsWait.textContent = isHost() ? '' : `Esperando a que ${state.players.find((p) => p.host)?.name ?? 'el anfitrión'} vuelva a la sala…`;
}

// ---------- Registro (selfie: cara y cuerpo) ----------
const reg = { open: false, stream: null, sig: null, busy: false, lastRun: 0, startedAt: 0, thumbs: null, skipFace: false };
const regCtx = el.regOverlay.getContext('2d');

el.registerBtn.addEventListener('click', openRegister);
el.regCancel.addEventListener('click', () => closeRegister(false));
el.regSkipFace.addEventListener('click', () => { reg.skipFace = true; });

async function openRegister() {
  el.lobbyMsg.textContent = '';
  try {
    reg.stream = await navigator.mediaDevices.getUserMedia({
      audio: false, video: { facingMode: 'user', width: { ideal: 960 }, height: { ideal: 720 } },
    });
  } catch (err) {
    el.lobbyMsg.textContent = `No se pudo abrir la cámara frontal: ${err.message}`;
    return;
  }
  el.regVideo.srcObject = reg.stream;
  await el.regVideo.play().catch(() => {});
  Object.assign(reg, { open: true, sig: emptySignature(), busy: false, lastRun: 0, thumbs: null, skipFace: false });
  el.regSkipFace.classList.add('hidden');
  el.regBar.style.width = '0%';
  el.regCounts.textContent = '';
  show('register');
  el.regHelp.textContent = 'Cargando modelos…';
  try {
    await loadAllModels((n, total) => { el.regHelp.textContent = `Cargando modelos (${n}/${total})…`; });
  } catch (err) {
    console.error(err);
    el.regHelp.textContent = 'No se pudieron cargar los modelos. ¿Hay internet?';
    return;
  }
  reg.startedAt = performance.now();
  requestAnimationFrame(regLoop);
}

function closeRegister(done) {
  reg.open = false;
  reg.stream?.getTracks().forEach((t) => t.stop());
  reg.stream = null;
  el.regVideo.srcObject = null;
  if (done) {
    state.mySignature = reg.sig;
    renderRegStatus();
  }
  show('lobby');
  validateLobby();
}

function regLoop() {
  if (!reg.open) return;
  const v = el.regVideo, now = performance.now();
  if (v.readyState >= 2) {
    const poses = state.detector.detect(v);
    let geo = null; // en la selfie, la persona más grande
    for (const pose of poses) {
      const g = poseGeometry(pose, v.videoWidth, v.videoHeight);
      if (!geo || g.shoulderW > geo.shoulderW) geo = g;
    }
    drawRegOverlay(geo);
    if (!geo) el.regHelp.textContent = 'No te veo… que se vean tus hombros';
    else if (geo.chestBox.w < 40) el.regHelp.textContent = 'Acércate un poco';
    else if (!reg.busy && now - reg.lastRun > 220) {
      reg.lastRun = now;
      reg.busy = true;
      sampleAppearance(v, geo, { face: true, thumbs: !reg.thumbs, body: 'upper' }) // la selfie ve el torso
        .then((s) => {
          if (!reg.open) return;
          if (!reg.thumbs && s.thumbs?.head) reg.thumbs = s.thumbs;
          addToSignature(reg.sig, s);
          updateRegProgress(s);
        })
        .catch((err) => console.error(err))
        .finally(() => { reg.busy = false; });
    }
    if (reg.sig.face.length < 2 && now - reg.startedAt > REG_SKIP_FACE_AFTER_MS) el.regSkipFace.classList.remove('hidden');
  }
  requestAnimationFrame(regLoop);
}

function updateRegProgress(lastSample) {
  const f = reg.sig.face.length, e = reg.sig.emb.length;
  const needFace = reg.skipFace ? 0 : REG_NEED.face;
  const pct = Math.min(1, (Math.min(f, needFace) + Math.min(e, REG_NEED.emb)) / (needFace + REG_NEED.emb));
  el.regBar.style.width = `${Math.round(pct * 100)}%`;
  el.regCounts.textContent = `Cara ${f}/${needFace || '—'} · Cuerpo ${e}/${REG_NEED.emb}${lastSample.face ? '' : ' · (no se ve la cara)'}`;
  if (f >= needFace && e >= REG_NEED.emb) { closeRegister(true); return; }
  el.regHelp.textContent = !lastSample.face && !reg.skipFace ? 'Mira a la cámara, con la cara iluminada'
    : f < 2 ? 'Mira de frente 🙂'
      : f < 4 ? 'Gira un poquito la cabeza a un lado'
        : f < needFace ? 'Ahora al otro lado'
          : 'Quieto, ya casi…';
}

function renderRegStatus() {
  const s = state.mySignature;
  if (!s) { el.regStatus.className = 'reg-status'; el.regStatus.textContent = 'Aún no te has registrado'; return; }
  el.regStatus.className = 'reg-status ok';
  const imgs = [reg.thumbs?.head, reg.thumbs?.chest].filter(Boolean).map((src) => `<img src="${src}" alt="">`).join('');
  el.regStatus.innerHTML = `${imgs}<div>✅ Registrado<br><small>cara ${s.face.length ? '✓' : '✗'} (${s.face.length}) · cuerpo ✓ (${s.emb.length})</small></div>`;
  el.registerBtn.textContent = '📷 Repetir registro';
}

function drawRegOverlay(geo) {
  const { ctx, map } = prepOverlay(el.regOverlay, regCtx, el.regVideo);
  if (!geo || !map) return;
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#7cff6b';
  strokeBox(ctx, map, geo.upperBox);
  ctx.strokeStyle = '#4da3ff';
  strokeBox(ctx, map, geo.headBox);
}

// ---------- Cámara ----------
async function startCamera() {
  if (el.video.srcObject) return;
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('este navegador no da acceso a la cámara (¿estás en https?)');
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
  });
  el.video.srcObject = stream;
  await el.video.play();
}

// ---------- Entrar / salir de la partida ----------
let gameRunning = false;
let perfTimer = null;
function enterGame() {
  show('game');
  const c = cfg();
  loadWeapon();
  state.ammo = c.magSize;
  endReloadAnim();
  el.ammoMax.textContent = c.magSize;
  el.death.classList.add('hidden');
  hideReport();
  aim.vote.reset(); aim.id = null; aim.last = null;
  renderAmmo();
  renderHud();
  document.documentElement.requestFullscreen?.().catch(() => {});
  if (!state.detector || !appearanceReady()) {
    setStatus('Cargando detector…');
    loadAllModels().then(() => setStatus('')).catch(() => setStatus('No se pudieron cargar los modelos. ¿Hay internet?'));
  }
  clearInterval(perfTimer);
  perfTimer = setInterval(sendPerf, PERF_EVERY_MS);
  if (!gameRunning) { gameRunning = true; requestAnimationFrame(loop); }
}

function exitGame() {
  gameRunning = false;
  clearInterval(perfTimer);
  clearInterval(respawnTimer);
  el.countdown.classList.add('hidden');
  hideReport();
}

let countdownTimer = null;
function onMatchCountdown() {
  clearInterval(countdownTimer);
  const tick = () => {
    const left = Math.ceil(((state.match?.countdownEndsAt ?? 0) - serverNow()) / 1000);
    if (state.phase !== 'countdown' || left <= 0) { el.countdown.classList.add('hidden'); clearInterval(countdownTimer); return; }
    el.countdown.textContent = left;
    el.countdown.classList.remove('hidden');
  };
  tick();
  countdownTimer = setInterval(tick, 200);
}

el.endMatchBtn.addEventListener('click', () => { if (isHost()) net.send({ type: 'endMatch' }); });

// ---------- Bucle principal ----------
let lastVideoTime = -1;
const perf = { frames: 0, detectMs: 0, idMs: 0, ids: 0, since: performance.now() };
const perfWindow = { frames: 0, detectMs: 0, idMs: 0, ids: 0, faces: 0, since: performance.now() }; // para estadísticas
function loop() {
  if (!gameRunning) return;
  const v = el.video;
  if (state.detector && v.readyState >= 2 && v.currentTime !== lastVideoTime) {
    lastVideoTime = v.currentTime;
    const t0 = performance.now();
    state.poses = state.detector.detect(v);
    const dt = performance.now() - t0;
    perf.detectMs += dt; perf.frames++;
    perfWindow.detectMs += dt; perfWindow.frames++;
    state.target = findTarget(state.poses, v.videoWidth, v.videoHeight);
    identifyTick();
    updateAim();
  }
  updatePerf();
  updateTimer();
  drawOverlay();
  requestAnimationFrame(loop);
}

function candidates() {
  return state.players
    .filter((p) => p.id !== state.myId && p.online && p.inMatch && state.signatures.has(p.id))
    .map((p) => ({ id: p.id, name: p.name, sig: state.signatures.get(p.id) }));
}

function identifyTick() {
  const now = performance.now();
  if (!state.target) {
    if (now - aim.lastTargetAt > 400) { aim.vote.reset(); aim.id = null; aim.last = null; }
    return;
  }
  aim.lastTargetAt = now;
  if (aim.busy || now - aim.lastRun < ID_EVERY_MS || !appearanceReady()) return;
  aim.lastRun = now;
  const wantFace = now - aim.lastFaceAt > FACE_EVERY_MS;
  if (wantFace) aim.lastFaceAt = now;
  aim.busy = true;
  const t0 = performance.now();
  sampleAppearance(el.video, state.target.geo, { face: wantFace })
    .then((s) => {
      const dt = performance.now() - t0;
      perf.idMs += dt; perf.ids++;
      perfWindow.idMs += dt; perfWindow.ids++;
      if (wantFace && s.face) perfWindow.faces++;
      const m = matchAppearance(s, candidates());
      aim.last = m;
      aim.vote.push(m.id);
      aim.id = aim.vote.result();
      updateAim();
    })
    .catch((err) => console.error(err))
    .finally(() => { aim.busy = false; });
}

function updatePerf() {
  const now = performance.now();
  if (now - perf.since < 1000) return;
  el.perf.textContent = state.debug && perf.frames
    ? `${perf.frames} fps detección · ${(perf.detectMs / perf.frames).toFixed(0)} ms · id ${perf.ids ? (perf.idMs / perf.ids).toFixed(0) : '–'} ms · ${state.detector?.delegate ?? ''} · ${el.video.videoWidth}x${el.video.videoHeight}`
    : '';
  perf.frames = 0; perf.detectMs = 0; perf.idMs = 0; perf.ids = 0; perf.since = now;
}

// Rendimiento del celular para las estadísticas (cada 15 s durante la partida).
function sendPerf() {
  if (state.phase !== 'playing') return;
  const secs = (performance.now() - perfWindow.since) / 1000;
  const faceTries = Math.round(perfWindow.ids * (ID_EVERY_MS / FACE_EVERY_MS)) || 0;
  net.send({ type: 'perf', perf: {
    fps: perfWindow.frames / Math.max(secs, 1),
    detectMs: perfWindow.frames ? perfWindow.detectMs / perfWindow.frames : null,
    idMs: perfWindow.ids ? perfWindow.idMs / perfWindow.ids : null,
    faceRate: faceTries ? Math.min(1, perfWindow.faces / faceTries) : null,
    device: DEVICE, video: `${el.video.videoWidth}x${el.video.videoHeight}`,
  } });
  Object.assign(perfWindow, { frames: 0, detectMs: 0, idMs: 0, ids: 0, faces: 0, since: performance.now() });
}

const playerById = (id) => state.players.find((p) => p.id === id);

function updateAim() {
  const t = state.target;
  const canShoot = state.phase === 'playing' && state.alive && !me()?.eliminated;
  el.crosshair.classList.toggle('on-target', !!t && canShoot);
  el.fireBtn.classList.toggle('on-target', !!t && canShoot);
  renderIdDebug();
  if (!t || !canShoot) { el.targetLabel.classList.remove('show'); return; }
  const p = playerById(aim.id);
  if (p) {
    el.targetLabel.textContent = `${p.name}${t.zone === 'head' ? ' · CABEZA' : ''}`;
    el.targetLabel.style.color = colorById(p.color).hex;
  } else {
    el.targetLabel.textContent = !appearanceReady() ? 'Cargando…' : candidates().length ? '¿Quién es?' : 'Persona';
    el.targetLabel.style.color = '#ccc';
  }
  el.targetLabel.classList.add('show');
}

function renderIdDebug() {
  if (!state.debug || !state.target || !aim.last) { el.idDebug.textContent = ''; return; }
  const m = aim.last;
  const rows = [...m.scores].sort((a, b) => b.app - a.app).slice(0, 4).map((s) =>
    `${s.name.padEnd(10).slice(0, 10)} cuerpo ${s.emb.toFixed(2)} · color ${s.hist.toFixed(2)} · cara ${s.face === null ? ' –  ' : s.face.toFixed(2)}`);
  el.idDebug.textContent = `→ ${playerById(m.id)?.name ?? 'nadie'} · ${m.reason}\n${rows.join('\n')}`;
}

function updateTimer() {
  const endsAt = state.match?.endsAt;
  if (!endsAt || state.phase !== 'playing') { el.timer.textContent = ''; return; }
  const left = Math.max(0, Math.round((endsAt - serverNow()) / 1000));
  const txt = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  if (el.timer.textContent !== txt) el.timer.textContent = txt;
  el.timer.classList.toggle('low', left <= 30);
}

// ---------- Arma en pantalla ----------
let gun3d = null; // null mientras carga o si no hay WebGL: se ve el dibujo SVG
let gunPromise = null;
let gunColor = null;
function loadWeapon() {
  gunPromise ??= createWeapon(el.weapon)
    .then((g) => { gun3d = g; gunColor = null; renderHud(); renderAmmo(); })
    .catch((err) => { gunPromise = null; console.warn('Sin arma 3D, queda el dibujo', err); });
}

function setGunColor(hex) {
  if (hex === gunColor) return;
  gunColor = hex;
  el.weapon.style.setProperty('--gun', hex);
  gun3d?.setColor(hex);
}

function fireAnim() {
  gun3d?.fire();
  restartAnim(el.weapon, 'recoil');
  el.muzzle.style.setProperty('--spin', `${Math.round(Math.random() * 360)}deg`);
  restartAnim(el.muzzle, 'flash');
  restartAnim(el.tracer, 'zap');
}

const reloadAnimated = () => [el.weapon, el.fireBtn, el.reloadBtn];
function startReloadAnim(seconds) {
  gun3d?.reload(seconds);
  for (const x of reloadAnimated()) { x.style.setProperty('--reload', `${seconds}s`); restartAnim(x, 'reloading'); }
}
function endReloadAnim() {
  state.reloading = false;
  gun3d?.cancelReload();
  for (const x of reloadAnimated()) x.classList.remove('reloading');
}

// ---------- Disparo ----------
function fire() {
  if (state.screen !== 'game' || state.phase !== 'playing' || !state.alive || me()?.eliminated || state.reloading) return;
  const now = performance.now();
  if (now - state.lastShot < FIRE_INTERVAL_MS) return;
  if (state.ammo <= 0) { sfx.empty(); reload(); return; }
  state.lastShot = now;
  state.ammo--;
  renderAmmo();
  sfx.shot();
  vibrate(30);
  fireAnim();
  const shotId = ++state.shotSeq;
  net.send({ type: 'shot', id: shotId });

  const t = state.target;
  if (t) resolveHit(t, shotId);
  else net.send({ type: 'shotInfo', id: shotId, info: { decision: 'notarget' } });
  if (state.ammo === 0) setTimeout(reload, 250);
}

// Resume los dos mejores candidatos para las estadísticas (solo puntajes, nada biométrico).
function topTwo(m) {
  const sorted = [...m.scores].sort((a, b) => b.app - a.app);
  const pick = (s) => s && { id: s.id, body: s.emb, face: s.face };
  return { best: pick(sorted[0]), second: pick(sorted[1]) };
}

// Identifica a quien recibió el disparo con una muestra fresca (cara incluida) y la votación reciente.
async function resolveHit(t, shotId) {
  const info = (extra) => net.send({ type: 'shotInfo', id: shotId, info: { zone: t.zone, ...extra } });
  if (!appearanceReady()) { toast('El reconocimiento aún está cargando'); info({ decision: 'loading' }); return; }
  const cands = candidates();
  if (!cands.length) { toast('Le diste a alguien que no está jugando'); info({ decision: 'noplayers' }); return; }
  let m, sample;
  const t0 = performance.now();
  try {
    sample = await sampleAppearance(el.video, t.geo, { face: true });
    m = matchAppearance(sample, cands);
  } catch (err) { console.error(err); info({ decision: 'error', reason: String(err.message).slice(0, 50) }); return; }
  const idMs = performance.now() - t0;
  aim.shot = m;
  // Si la muestra del disparo quedó en duda, vale la votación de los últimos cuadros, pero solo si
  // esa misma muestra también ve a esa persona como la más parecida y la cara no la contradice
  // (si no, al pasar la mira de alguien registrado a otro que no, el voto viejo daría un tiro falso).
  let id = m.id;
  let by = m.by;
  if (!id && aim.id) {
    const top = [...m.scores].sort((a, b) => b.app - a.app)[0];
    if (top?.id === aim.id && (top.face === null || top.face <= MATCH.FACE_REJECT) && top.app >= MATCH.APP_ACCEPT - 0.1) { id = aim.id; by = 'voto'; }
  }
  const victim = playerById(id);
  const base = { ...topTwo(m), by: victim ? by : null, reason: m.reason, faceSeen: !!sample.face, bodyMode: sample.bodyMode,
    candidates: cands.length, idMs, victim: victim?.id ?? null };
  if (state.debug) toast(`Tiro → ${victim?.name ?? 'nadie'} · ${m.id ? m.reason : `${m.reason}${id ? ' (decidió el voto)' : ''}`}`);
  if (!victim) { if (!state.debug) toast(`No se reconoció: ${m.reason}`); info({ ...base, decision: 'noid' }); return; }
  if (victim.shielded) { toast(`${victim.name} tiene escudo de reaparición`); info({ ...base, decision: 'shielded' }); return; }
  if (!victim.alive || victim.eliminated) { toast(`${victim.name} ya está eliminado`); info({ ...base, decision: 'dead' }); return; }
  info({ ...base, decision: 'hit' });
  const score = by === 'cara' ? (m.scores.find((s) => s.id === victim.id)?.face ?? null) : (m.scores.find((s) => s.id === victim.id)?.emb ?? null);
  net.send({ type: 'hit', shotId, target: victim.id, zone: t.zone, by, score });
}

let reloadTimer = null;
function reload() {
  const c = cfg();
  if (state.reloading || state.ammo === c.magSize || !state.alive) return;
  state.reloading = true;
  sfx.reload();
  startReloadAnim(c.reloadSec);
  el.reloadBtn.classList.remove('need');
  el.ammoCount.textContent = '…';
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    if (!state.reloading) return; // se canceló (reapareció o empezó otra partida)
    endReloadAnim();
    state.ammo = cfg().magSize;
    renderAmmo();
  }, c.reloadSec * 1000);
}

function bindPress(btn, fn) {
  btn.addEventListener('pointerdown', (e) => { e.preventDefault(); btn.classList.add('pressed'); fn(); });
  const up = () => btn.classList.remove('pressed');
  btn.addEventListener('pointerup', up);
  btn.addEventListener('pointercancel', up);
  btn.addEventListener('pointerleave', up);
}
bindPress(el.fireBtn, fire);
bindPress(el.reloadBtn, reload);
bindPress(el.leaveBtn, leaveRoom);
bindPress(el.debugBtn, () => {
  state.debug = !state.debug;
  el.debugBtn.classList.toggle('active', state.debug);
});
window.addEventListener('keydown', (e) => {
  if (state.screen !== 'game') return;
  if (e.code === 'Space') fire();
  if (e.code === 'KeyR') reload();
});

// ---------- "No fui yo" ----------
let reportTimeout = null;
let reportShooter = null;
function offerReport(shooterId) {
  reportShooter = shooterId;
  el.reportBtn.classList.remove('hidden');
  clearTimeout(reportTimeout);
  reportTimeout = setTimeout(hideReport, REPORT_WINDOW_MS);
}
function hideReport() { el.reportBtn.classList.add('hidden'); clearTimeout(reportTimeout); }
bindPress(el.reportBtn, () => {
  if (reportShooter != null) net.send({ type: 'reportFalseHit', shooter: reportShooter });
  hideReport();
});

// ---------- Muerte / respawn ----------
let respawnTimer = null;
function onDeath(msg) {
  state.alive = false;
  sfx.death();
  vibrate([200, 100, 400]);
  el.deathBy.textContent = `${msg.killerName} te eliminó${msg.zone === 'head' ? ' de un tiro en la cabeza' : ''}`;
  el.death.querySelector('h2').textContent = msg.eliminated ? 'SIN VIDAS' : 'ELIMINADO';
  el.death.classList.remove('hidden');
  clearInterval(respawnTimer);
  if (msg.eliminated) {
    el.respawnLine.textContent = 'Quedas fuera. Mira cómo termina la partida 👀';
    setTimeout(() => el.death.classList.add('hidden'), 3500); // luego puede seguir mirando por la cámara
    return;
  }
  let left = Math.round(msg.respawnMs / 1000);
  const livesTxt = msg.livesLeft != null ? ` · te quedan ${msg.livesLeft} ${msg.livesLeft === 1 ? 'vida' : 'vidas'}` : '';
  el.respawnLine.innerHTML = `Reapareces en <span id="respawnCount">${left}</span>${livesTxt}`;
  respawnTimer = setInterval(() => {
    left = Math.max(0, left - 1);
    const span = document.getElementById('respawnCount');
    if (span) span.textContent = left;
  }, 1000);
}

function onRespawn() {
  clearInterval(respawnTimer);
  state.alive = true;
  state.ammo = cfg().magSize;
  endReloadAnim();
  renderAmmo();
  el.death.classList.add('hidden');
  toast(`¡De vuelta! Escudo por ${cfg().shieldSec} segundos`);
}

// ---------- HUD ----------
function renderHud() {
  const m = me();
  if (!m) return;
  const c = colorById(m.color);
  setGunColor(c.hex);
  el.meName.innerHTML = `<span class="swatch" style="background:${c.hex}"></span>${escapeHtml(m.name)}${m.shielded ? ' 🛡️' : ''}${m.eliminated ? ' 🪦' : ''}`;
  const pct = (m.hp / cfg().maxHp) * 100;
  el.hpFill.style.width = `${Math.max(0, pct)}%`;
  el.hpFill.classList.toggle('low', pct <= 30);
  el.lives.textContent = m.lives == null ? '' : m.lives > 0 ? '❤️'.repeat(Math.min(m.lives, 10)) : '';
  el.endMatchBtn.classList.toggle('hidden', !isHost());

  const sorted = [...state.players].filter((p) => p.inMatch).sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
  el.scoreboard.innerHTML = sorted.map((p) => `
    <div class="sb-row ${p.id === state.myId ? 'me-row' : ''} ${p.alive && !p.eliminated ? '' : 'dead'} ${p.online ? '' : 'offline'}">
      <span class="swatch" style="background:${colorById(p.color).hex}"></span>
      <span>${escapeHtml(p.name)}${p.online ? '' : ' 📵'}${p.eliminated ? ' 🪦' : ''}</span>
      <span class="k">${p.kills}/${p.deaths}${p.lives != null && !p.eliminated ? ` ❤️${p.lives}` : ''}</span>
    </div>`).join('');
}

function renderAmmo() {
  el.ammoCount.textContent = state.ammo;
  el.ammo.classList.toggle('empty', state.ammo === 0);
  const max = cfg().magSize, low = state.ammo <= Math.max(1, max * 0.25);
  gun3d?.setAmmo(state.ammo, max);
  el.fireBtn.classList.toggle('low', low);
  el.reloadBtn.classList.toggle('need', low && !state.reloading);
  // Anillo del botón: un segmento por bala (continuo si el cargador es muy grande).
  el.ammoRing.setAttribute('pathLength', max);
  el.ammoRing.style.strokeDasharray = max <= 30
    ? `${'0.78 0.22 '.repeat(state.ammo)}0 ${max}` : `${state.ammo} ${max}`;
}

function addKillfeed(k) {
  const div = document.createElement('div');
  div.className = 'kf';
  div.innerHTML = `<b style="color:${colorById(k.killerColor).hex}">${escapeHtml(k.killerName)}</b> ${k.zone === 'head' ? '🎯' : '🔫'} <b style="color:${colorById(k.victimColor).hex}">${escapeHtml(k.victimName)}</b>${k.eliminated ? ' 🪦' : ''}`;
  pushFeed(div);
}

function addFeedLine(text) {
  const div = document.createElement('div');
  div.className = 'kf';
  div.textContent = text;
  pushFeed(div);
}

function pushFeed(div) {
  el.killfeed.prepend(div);
  while (el.killfeed.children.length > 5) el.killfeed.lastChild.remove();
  setTimeout(() => div.remove(), 4000);
}

function showHitmarker(zone, killed) {
  el.hitmarker.className = '';
  void el.hitmarker.offsetWidth;
  el.hitmarker.className = `show ${killed ? 'kill' : zone === 'head' ? 'head' : ''}`;
}

// Puntos de vida quitados, flotando junto a la mira. En ráfaga se van corriendo para no taparse.
let dmgSlot = 0;
function showDamage({ dmg, zone, killed }) {
  if (!dmg) return;
  const div = document.createElement('div');
  div.className = `dmg ${killed ? 'kill' : zone === 'head' ? 'head' : ''}`;
  div.textContent = `-${dmg}`;
  const note = killed ? 'ELIMINADO' : zone === 'head' ? 'CABEZA' : '';
  if (note) { const small = document.createElement('small'); small.textContent = note; div.append(small); }
  if (!el.dmgNumbers.children.length) dmgSlot = 0;
  div.style.setProperty('--slot', dmgSlot++ % 4);
  el.dmgNumbers.append(div);
  setTimeout(() => div.remove(), 1100);
}

let dmgTimeout;
function flashDamage() {
  el.damage.classList.add('on');
  clearTimeout(dmgTimeout);
  dmgTimeout = setTimeout(() => el.damage.classList.remove('on'), 60);
}

let toastTimeout;
function toast(text) {
  el.toast.textContent = text;
  el.toast.classList.add('show');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => el.toast.classList.remove('show'), 1800);
}

function setStatus(text) { el.status.textContent = text; }

function restartAnim(node, cls) {
  node.classList.remove(cls);
  void node.offsetWidth;
  node.classList.add(cls);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

// ---------- Overlays ----------
// Prepara un canvas encima de un video con object-fit: cover y devuelve la función video→pantalla.
function prepOverlay(canvas, ctx, video) {
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  if (canvas.width !== W * dpr || canvas.height !== H * dpr) { canvas.width = W * dpr; canvas.height = H * dpr; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  if (!video.videoWidth) return { ctx, map: null };
  const s = Math.max(W / video.videoWidth, H / video.videoHeight);
  const ox = (W - video.videoWidth * s) / 2, oy = (H - video.videoHeight * s) / 2;
  const map = (p) => ({ x: ox + p.x * s, y: oy + p.y * s });
  map.scale = s;
  return { ctx, map };
}

function strokeBox(ctx, map, b) {
  const a = map({ x: b.x, y: b.y });
  ctx.strokeRect(a.x, a.y, b.w * map.scale, b.h * map.scale);
}

const octx = el.overlay.getContext('2d');
function drawOverlay() {
  const { ctx, map } = prepOverlay(el.overlay, octx, el.video);
  if (!state.debug || !map) return;
  const vw = el.video.videoWidth, vh = el.video.videoHeight;
  for (const pose of state.poses) {
    const g = poseGeometry(pose, vw, vh);
    ctx.lineWidth = 2;
    ctx.strokeStyle = state.target?.pose === pose ? '#ff3b3b' : '#7cff6b';
    ctx.beginPath();
    g.torso.map(map).forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath(); ctx.stroke();
    const hc = map(g.headCenter);
    ctx.beginPath(); ctx.arc(hc.x, hc.y, g.headR * map.scale, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = g.fullBox ? '#ffd84daa' : '#ffffffaa'; // amarillo = cuerpo entero, blanco = torso
    strokeBox(ctx, map, g.fullBox ?? g.upperBox);
    ctx.strokeStyle = '#4da3ffaa';
    strokeBox(ctx, map, g.headBox);
  }
}

// ---------- Mantener la pantalla encendida ----------
async function requestWakeLock() {
  try { await navigator.wakeLock?.request('screen'); } catch { /* no soportado */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.joined) requestWakeLock();
});

// Si llegaste por un QR o enlace (?sala=ABCD), el código ya viene puesto.
const urlCode = new URLSearchParams(location.search).get('sala');
if (urlCode) { el.codeInput.value = urlCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4); setEntryMode('join'); peekRoom(); }
else setEntryMode('create');
validateLobby();
loadAllModels().catch((err) => console.error('Precarga de modelos falló', err));
// Para pruebas desde la consola.
window.__sp = { state, aim, reg };
