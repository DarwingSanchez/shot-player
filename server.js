// Servidor del juego: HTTPS (la cámara del celular lo exige) + WebSocket en el mismo puerto.
import https from 'node:https';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import selfsigned from 'selfsigned';
import qrcode from 'qrcode-terminal';
import { createRoom } from './game/room.js';
import { qrSvg } from './game/qr.js';
import { loadMatches } from './game/telemetry.js';
import { aggregate } from './game/stats.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8443;
const PUBLIC_DIR = path.join(__dirname, 'public');
const CERT_DIR = path.join(__dirname, 'certs');
// BENCH=1 sirve también la carpeta dataset/ (solo para el banco de pruebas en el laptop).
const DATASET_DIR = path.join(__dirname, 'dataset');
const BENCH = process.env.BENCH === '1';
// DEV=1 (npm run dev): umbrales de reconocimiento, depuración y estadísticas completas.
const DEV = process.env.DEV === '1' || BENCH;
// Rutas que solo existen en modo dev.
const DEV_ONLY = new Set(['/api/stats', '/stats.html', '/bench.html', '/js/bench.js']);

const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, 'data', 'partidas');
const HEARTBEAT_MS = 5000; // ping para detectar celulares que se fueron sin avisar

// ---------- Utilidades de red ----------
function lanIPs() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);
}

async function loadCert(ips) {
  const keyPath = path.join(CERT_DIR, 'key.pem');
  const certPath = path.join(CERT_DIR, 'cert.pem');
  const ipsPath = path.join(CERT_DIR, 'ips.json');
  const ipsKey = JSON.stringify([...ips].sort());
  if (fs.existsSync(keyPath) && fs.existsSync(certPath) &&
      fs.existsSync(ipsPath) && fs.readFileSync(ipsPath, 'utf8') === ipsKey) {
    return { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
  }
  // Certificado autofirmado que incluye las IPs actuales de la red local.
  const altNames = [{ type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' },
    ...ips.map((ip) => ({ type: 7, ip }))];
  const pems = await Promise.resolve(selfsigned.generate(
    [{ name: 'commonName', value: 'shot-payler.local' }],
    { days: 365, keySize: 2048, algorithm: 'sha256',
      extensions: [{ name: 'subjectAltName', altNames }] },
  ));
  fs.mkdirSync(CERT_DIR, { recursive: true });
  fs.writeFileSync(keyPath, pems.private);
  fs.writeFileSync(certPath, pems.cert);
  fs.writeFileSync(ipsPath, ipsKey);
  return { key: pems.private, cert: pems.cert };
}

// ---------- Archivos estáticos ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json',
};

function serveStatic(req, res) {
  const urlPath = decodeURIComponent(new URL(req.url, 'https://x').pathname);
  if (!DEV && DEV_ONLY.has(urlPath)) { res.writeHead(404).end('No encontrado'); return; }
  if (urlPath === '/api/invite') {
    // Enlace + QR para invitar a una sala (con la IP de la red local, aunque el anfitrión abra en localhost).
    const code = normCode(new URL(req.url, 'https://x').searchParams.get('code'));
    if (!rooms.has(code)) { res.writeHead(404, { 'Content-Type': 'application/json' }).end('{"error":"no existe"}'); return; }
    const url = `${SCHEME}://${ips[0] ?? 'localhost'}:${PORT}/?sala=${code}`;
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      .end(JSON.stringify({ code, url, svg: qrSvg(url) }));
    return;
  }
  if (urlPath === '/api/stats') {
    // Estadísticas de todas las partidas guardadas (solo números del juego, sin datos biométricos).
    try {
      const body = JSON.stringify(aggregate(loadMatches(DATA_DIR)));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(body);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: err.message }));
    }
    return;
  }
  const fromDataset = BENCH && urlPath.startsWith('/dataset/');
  const root = fromDataset ? DATASET_DIR : PUBLIC_DIR;
  const rel = fromDataset ? urlPath.slice('/dataset'.length) : urlPath === '/' ? 'index.html' : urlPath;
  const file = path.normalize(path.join(root, rel));
  if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404).end('No encontrado'); return; }
    const headers = { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' };
    // Solo en modo banco: aislar la página para que onnxruntime pueda usar varios hilos.
    if (BENCH) Object.assign(headers, { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' });
    res.writeHead(200, headers);
    res.end(data);
  });
}

// Registro en la terminal del anfitrión, para ver qué pasa durante las pruebas.
function log(text) {
  const t = new Date().toLocaleTimeString('es-CO', { hour12: false });
  console.log(`[${t}] ${text}`);
}

// ---------- Arranque ----------
const ips = lanIPs();
// HTTP=1 sirve sin TLS: útil solo en el laptop (localhost ya es contexto seguro para la cámara).
const USE_HTTP = process.env.HTTP === '1';
const server = USE_HTTP ? http.createServer(serveStatic) : https.createServer(await loadCert(ips), serveStatic);
const SCHEME = USE_HTTP ? 'http' : 'https';
const wss = new WebSocketServer({ server, maxPayload: 512 * 1024 });

// ---------- Salas con código ----------
const rooms = new Map(); // código → sala
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sin 0/O, 1/I/L para que no se confundan
const ROOM_IDLE_MS = 10 * 60 * 1000;
function normCode(c) { return String(c ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4); }
function newCode() {
  let code;
  do { code = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join(''); }
  while (rooms.has(code));
  return code;
}
function send(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.room = null;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (raw) => {
    if (ws.room) return; // dentro de una sala, la sala maneja todo
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === 'peek') {
      const code = normCode(msg.code);
      send(ws, { type: 'roomInfo', ...(rooms.get(code)?.info() ?? { code, exists: false }) });
    } else if (msg.type === 'join') {
      let room;
      if (msg.create) {
        const code = newCode();
        room = createRoom({ code, log, dataDir: DATA_DIR, dev: DEV, onDetach: (s) => { s.room = null; } });
        rooms.set(code, room);
        log(`🆕 Sala ${code} creada`);
      } else {
        room = rooms.get(normCode(msg.code));
        if (!room) return send(ws, { type: 'joinError', reason: `No hay ninguna sala con el código ${normCode(msg.code) || '(vacío)'}`, noRoom: true });
      }
      if (room.attach(ws, msg)) ws.room = room;
      else if (msg.create) rooms.delete(room.code);
    }
  });
});

// Salas vacías por más de 10 minutos se borran.
setInterval(() => {
  for (const [code, room] of rooms) {
    if (room.idleFor() > ROOM_IDLE_MS) { rooms.delete(code); log(`🧹 Sala ${code} cerrada (vacía)`); }
  }
}, 60000);

// Al apagar con Ctrl+C a mitad de partida, se guarda lo jugado hasta ahí.
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { for (const room of rooms.values()) room.saveOnExit(); process.exit(0); });
}

// Heartbeat: si un celular no contesta el ping (pantalla bloqueada, se fue del WiFi), cortamos su conexión.
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, HEARTBEAT_MS);

server.listen(PORT, '0.0.0.0', () => {
  const urls = ips.map((ip) => `${SCHEME}://${ip}:${PORT}`);
  console.log(`\n🔫  Shot Payler corriendo${DEV ? '  ·  🛠  MODO DEV' : ''}\n`);
  console.log(`   Local:   ${SCHEME}://localhost:${PORT}`);
  for (const u of urls) console.log(`   En red:  ${u}`);
  if (urls[0]) {
    console.log('\nEscanea con el celular (mismo WiFi). Ahí creas una sala y desde el juego invitas al resto con código o QR:\n');
    qrcode.generate(urls[0], { small: true });
  }
  if (DEV) console.log(`📊 Estadísticas (dev): ${SCHEME}://localhost:${PORT}/stats.html  (partidas en data/partidas/)`);
  else console.log('Las partidas se guardan en data/partidas/. Para ver estadísticas completas: npm run dev');
  console.log('El certificado es autofirmado: en el celular acepta la advertencia');
  console.log('("Avanzado" → "Continuar" en Chrome, "Mostrar detalles" → "visitar" en Safari).\n');
});
