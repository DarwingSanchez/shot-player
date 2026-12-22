// Arma dataset/manifest.json: qué fotos se usan para registrar y cuáles para "disparar".
// Uso: node bench/make-manifest.mjs [personasPorBase=200]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dataset');
const N = Number(process.argv[2]) || 200;

// Aleatorio con semilla: el mismo manifest cada vez.
let seed = 42;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

// ---------- LFW (cara): personas con 4+ fotos; 2 para registrar, hasta 3 para disparar ----------
const lfwDir = path.join(ROOT, 'lfw', 'lfw');
const lfwPeople = fs.readdirSync(lfwDir)
  .map((name) => ({ name, files: fs.readdirSync(path.join(lfwDir, name)).filter((f) => f.endsWith('.jpg')).sort() }))
  .filter((p) => p.files.length >= 4);
const lfw = shuffle(lfwPeople).slice(0, N).map((p) => {
  const files = shuffle([...p.files]).map((f) => `/dataset/lfw/lfw/${p.name}/${f}`);
  return { id: `lfw:${p.name}`, enroll: files.slice(0, 2), query: files.slice(2, 5) };
});

// ---------- Market-1501 (pecho): 3 fotos de una cámara para registrar, 4 de OTRAS cámaras para disparar ----------
const mDir = path.join(ROOT, 'market', 'Market-1501-v15.09.15', 'bounding_box_test');
const byId = new Map();
for (const f of fs.readdirSync(mDir)) {
  const m = f.match(/^(\d{4})_c(\d)s\d_\d+_\d+\.jpg$/);
  if (!m || m[1] === '0000') continue; // 0000 y -1 son "basura"/distractores
  const [, id, cam] = m;
  if (!byId.has(id)) byId.set(id, new Map());
  const cams = byId.get(id);
  if (!cams.has(cam)) cams.set(cam, []);
  cams.get(cam).push(`/dataset/market/Market-1501-v15.09.15/bounding_box_test/${f}`);
}
const marketPeople = [...byId.entries()].filter(([, cams]) => cams.size >= 2 && [...cams.values()].some((l) => l.length >= 3));
const market = shuffle(marketPeople).slice(0, N).map(([id, cams]) => {
  const camList = [...cams.entries()].sort((a, b) => b[1].length - a[1].length);
  const [, enrollFiles] = camList[0];
  const others = shuffle(camList.slice(1).flatMap(([, l]) => l));
  return { id: `market:${id}`, enroll: shuffle([...enrollFiles]).slice(0, 3), query: others.slice(0, 4) };
});

const out = { createdAt: new Date().toISOString(), lfw, market };
fs.writeFileSync(path.join(ROOT, 'manifest.json'), JSON.stringify(out));
const count = (list) => list.reduce((s, p) => s + p.enroll.length + p.query.length, 0);
console.log(`LFW: ${lfw.length} personas, ${count(lfw)} fotos · Market: ${market.length} personas, ${count(market)} fotos`);
