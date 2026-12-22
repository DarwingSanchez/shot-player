// Banco de pruebas: extrae huellas de fotos públicas con el mismo código del juego y simula partidas.
import { createDetector, poseGeometry } from './vision.js';
import { loadAppearanceModels, sampleAppearance, describeFace, matchAppearance, MATCH } from './appearance.js';
import { createReid, REID_MODELS, REID_W, REID_H } from './reid.js';

const GAMES = 500;          // partidas simuladas por base
const PLAYERS = 6;          // registrados por partida
const IMPOSTORS = 2;        // personas en cámara que no están registradas
const MAX_WRONG = [0.01, 0.02, 0.05]; // tolerancias de "tiro a quien no era" para recomendar umbrales

const $ = (id) => document.getElementById(id);
const log = (t) => { $('progress').textContent = t; };
const pct = (x) => `${(x * 100).toFixed(1)}%`;

let seed = 7;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

function loadImage(src) {
  return new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = fail; i.src = src; });
}

// ---------- Extracción ----------
async function extractFace(src) {
  const img = await loadImage(src);
  const c = document.createElement('canvas'); c.width = 160; c.height = 160;
  c.getContext('2d').drawImage(img, 0, 0, 160, 160); // LFW ya viene centrada en la cara, como nuestro recorte de cabeza
  const face = await describeFace(c);
  return face ? { face, emb: null, hist: null } : null;
}

let detector;
let fallbacks = 0;
async function extractChest(src, role = 'query') {
  const img = await loadImage(src);
  // Market-1501 trae personas de 64x128: se agrandan y se ponen sobre un lienzo para el detector de pose.
  const c = document.createElement('canvas'); c.width = 512; c.height = 512;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#808080'; ctx.fillRect(0, 0, 512, 512);
  const h = 448, w = Math.round(img.width * (h / img.height));
  ctx.drawImage(img, (512 - w) / 2, 32, w, h);
  const poses = detector.detect(c);
  let geo = null;
  for (const p of poses) { const g = poseGeometry(p, 512, 512); if (!geo || g.shoulderW > geo.shoulderW) geo = g; }
  if (!geo) {
    // La foto ya viene recortada a la persona: si el detector de pose no la ve (pasa con 64x128),
    // usamos un recorte proporcional del pecho para poder medir la huella igual.
    fallbacks++;
    const x0 = (512 - w) / 2;
    geo = { chestBox: { x: x0 + w * 0.22, y: 32 + h * 0.2, w: w * 0.56, h: h * 0.22 },
      fullBox: { x: x0, y: 32, w, h }, upperBox: { x: x0, y: 32, w, h: h * 0.55 } };
  }
  // Como en el juego: el registro (selfie) ve el torso; el disparo ve el cuerpo si se ven los pies.
  const s = await sampleAppearance(c, geo, { face: false, body: role === 'enroll' ? 'upper' : 'auto' });
  return s.emb ? { face: null, emb: s.emb, hist: s.hist } : null;
}

async function extractAll(label, people, fn) {
  const total = people.reduce((s, p) => s + p.enroll.length + p.query.length, 0);
  let done = 0, failed = 0;
  const t0 = performance.now();
  const out = [];
  for (const p of people) {
    const run = async (list) => {
      const res = [];
      for (const src of list) {
        let r = null;
        try { r = await fn(src, list === p.enroll ? 'enroll' : 'query'); } catch (e) { console.warn(src, e); }
        if (r) res.push(r); else failed++;
        if (++done % 10 === 0) {
          const eta = ((performance.now() - t0) / done) * (total - done) / 1000;
          log(`${label}: ${done}/${total} fotos · sin detectar ${failed} · faltan ~${eta.toFixed(0)} s`);
          await new Promise((r2) => setTimeout(r2, 0));
        }
      }
      return res;
    };
    const enroll = await run(p.enroll);
    const query = await run(p.query);
    if (enroll.length && query.length) out.push({ id: p.id, enroll, query });
  }
  return { people: out, total, failed, secs: (performance.now() - t0) / 1000 };
}

// ---------- Simulación de partidas ----------
const sigOf = (person) => ({
  face: person.enroll.map((s) => s.face).filter(Boolean),
  emb: person.enroll.map((s) => s.emb).filter(Boolean),
  hist: person.enroll.map((s) => s.hist).filter(Boolean),
});

// Calcula una vez los puntajes de cada disparo; luego se prueban umbrales sin recalcular.
function buildTrials(people) {
  seed = 7;
  const trials = [];
  for (let g = 0; g < GAMES; g++) {
    const pick = shuffle([...people]).slice(0, PLAYERS + IMPOSTORS);
    const players = pick.slice(0, PLAYERS), impostors = pick.slice(PLAYERS);
    const cands = players.map((p) => ({ id: p.id, name: p.id, sig: sigOf(p) }));
    for (const p of pick) {
      for (const q of p.query) {
        const m = matchAppearance(q, cands); // con los umbrales actuales del juego
        trials.push({ truth: players.includes(p) ? p.id : null, scores: m.scores, current: m.id });
      }
    }
  }
  return trials;
}

// Misma lógica que matchAppearance, pero con umbrales a elección.
function decide(scores, P) {
  const withFace = scores.filter((s) => s.face !== null).sort((a, b) => a.face - b.face);
  if (withFace.length) {
    const [f0, f1] = withFace;
    if (f0.face <= P.FACE_ACCEPT && (!f1 || f1.face - f0.face >= P.FACE_MARGIN)) return f0.id;
  }
  const app = scores.map((s) => ({ ...s, app: P.W_EMB * s.emb + (1 - P.W_EMB) * s.hist })).sort((a, b) => b.app - a.app);
  const [a0, a1] = app;
  if (!a0) return null;
  if (a0.face !== null && a0.face > P.FACE_REJECT) return null;
  if (a0.app < P.APP_ACCEPT) return null;
  if (a1 && a0.app - a1.app < P.APP_MARGIN) return null;
  return a0.id;
}

function evaluate(trials, P) {
  const r = { gen: 0, correct: 0, wrongGen: 0, rejGen: 0, imp: 0, impAccepted: 0, rank1: 0 };
  for (const t of trials) {
    const id = P ? decide(t.scores, P) : t.current;
    if (t.truth) {
      r.gen++;
      if (id === t.truth) r.correct++; else if (id) r.wrongGen++; else r.rejGen++;
      const w = (P ?? base).W_EMB;
      const hasFace = t.scores.some((s) => s.face !== null);
      const best = hasFace
        ? [...t.scores].sort((a, b) => (a.face ?? 9) - (b.face ?? 9))[0]
        : [...t.scores].sort((a, b) => (w * b.emb + (1 - w) * b.hist) - (w * a.emb + (1 - w) * a.hist))[0];
      if (best?.id === t.truth) r.rank1++;
    } else {
      r.imp++;
      if (id) r.impAccepted++;
    }
  }
  r.correctRate = r.correct / r.gen;
  r.rejRate = r.rejGen / r.gen;
  r.wrongRate = (r.wrongGen + r.impAccepted) / (r.gen + r.imp); // tiros contados a quien NO era
  r.impAcceptRate = r.impAccepted / r.imp;
  r.rank1Rate = r.rank1 / r.gen;
  return r;
}

function sweep(trials, grid) {
  const rows = [];
  for (const P of grid) rows.push({ P, r: evaluate(trials, P) });
  return rows;
}

const base = { ...MATCH };
function faceGrid() {
  const g = [];
  for (const FACE_ACCEPT of [0.40, 0.45, 0.50, 0.55, 0.60, 0.65]) {
    for (const FACE_MARGIN of [0, 0.03, 0.06, 0.1]) g.push({ ...base, FACE_ACCEPT, FACE_MARGIN });
  }
  return g;
}
function chestGrid() {
  const g = [];
  for (const W_EMB of [0.4, 0.6, 0.8, 1.0]) {
    for (let a = 50; a <= 95; a += 5) {
      for (const APP_MARGIN of [0, 0.03, 0.06, 0.1]) g.push({ ...base, W_EMB, APP_ACCEPT: a / 100, APP_MARGIN });
    }
  }
  return g;
}

// ---------- Reporte ----------
function resultRow(label, r) {
  return `<tr><td>${label}</td><td class="good">${pct(r.correctRate)}</td><td>${pct(r.rejRate)}</td>
    <td class="${r.wrongRate > 0.02 ? 'bad' : ''}">${pct(r.wrongRate)}</td><td>${pct(r.impAcceptRate)}</td><td class="muted">${pct(r.rank1Rate)}</td></tr>`;
}
const header = '<tr><th></th><th>Acierta</th><th>Rechaza</th><th>Tiro a quien no era</th><th>Impostor aceptado</th><th>Top-1</th></tr>';

function best(rows, maxWrong) {
  return rows.filter((x) => x.r.wrongRate <= maxWrong).sort((a, b) => b.r.correctRate - a.r.correctRate)[0];
}

function section(title, ex, trials, rows, describeP) {
  const cur = evaluate(trials, null);
  let html = `<h2>${title}</h2>
    <p class="note">${ex.people.length} personas útiles · ${ex.total} fotos procesadas, ${ex.failed} sin detectar (${pct(ex.failed / ex.total)}) · ${ex.secs.toFixed(0)} s ·
    ${trials.length} disparos simulados (${trials.filter((t) => t.truth).length} a jugadores, ${trials.filter((t) => !t.truth).length} a personas que no juegan)</p>
    <table>${header}${resultRow('Umbrales actuales del juego', cur)}`;
  const recs = {};
  for (const mw of MAX_WRONG) {
    const b = best(rows, mw);
    if (b) { html += resultRow(`Mejor con ≤ ${pct(mw)} de error · ${describeP(b.P)}`, b.r); recs[mw] = b; }
    else html += `<tr><td>Mejor con ≤ ${pct(mw)} de error</td><td colspan="5" class="bad">ninguna combinación lo logra</td></tr>`;
  }
  html += '</table>';
  return { html, cur, recs };
}

// ---------- Main ----------
async function run() {
  $('run').disabled = true;
  const results = {};
  try {
    log('Cargando modelos…');
    const manifest = await (await fetch('/dataset/manifest.json')).json();
    detector = await createDetector({ mode: 'IMAGE' });
    await loadAppearanceModels();

    const onlyChest = location.hash === '#chest';
    const faceEx = onlyChest ? { people: [], total: 0, failed: 0, secs: 0 } : await extractAll('LFW (cara)', manifest.lfw, extractFace);
    const chestEx = await extractAll('Market-1501 (pecho)', manifest.market, extractChest);

    log('Simulando partidas…');
    await new Promise((r) => setTimeout(r, 0));
    const faceTrials = buildTrials(faceEx.people);
    const chestTrials = buildTrials(chestEx.people);

    // Sanidad: decide() con los umbrales actuales debe dar lo mismo que matchAppearance().
    const agree = [...faceTrials, ...chestTrials].every((t) => decide(t.scores, base) === t.current);

    const face = onlyChest ? { html: '' } : section('Cara (LFW)', faceEx, faceTrials, sweep(faceTrials, faceGrid()),
      (P) => `FACE_ACCEPT ${P.FACE_ACCEPT} · FACE_MARGIN ${P.FACE_MARGIN}`);
    const chest = section(`Pecho (Market-1501) · ${fallbacks} fotos con recorte proporcional (sin pose)`, chestEx, chestTrials, sweep(chestTrials, chestGrid()),
      (P) => `W_EMB ${P.W_EMB} · APP_ACCEPT ${P.APP_ACCEPT} · APP_MARGIN ${P.APP_MARGIN}`);

    $('results').innerHTML = face.html + chest.html +
      `<p class="note">Top-1 = qué tan seguido el candidato más parecido es el correcto, sin importar umbrales (mide qué tan bien distingue el modelo).<br>
      Sanidad decide()=matchAppearance(): ${agree ? '✅' : '❌'}</p>`;
    Object.assign(results, { face, chest, agree, faceEx: { total: faceEx.total, failed: faceEx.failed, people: faceEx.people.length, secs: faceEx.secs },
      chestEx: { total: chestEx.total, failed: chestEx.failed, people: chestEx.people.length, secs: chestEx.secs } });
    log('Listo ✅');
  } catch (err) {
    console.error(err);
    log(`Error: ${err.message}`);
    results.error = err.message;
  }
  window.__bench = { done: true, results };
  $('run').disabled = false;
}

// ---------- Re-identificación (OSNet) contra el modelo genérico actual ----------
function reidCanvases(img) {
  const mk = () => { const c = document.createElement('canvas'); c.width = REID_W; c.height = REID_H; return c; };
  const uh = img.height * 0.55; // "torso": cabeza + pecho, lo que ve la selfie del registro
  const full = mk(); full.getContext('2d').drawImage(img, 0, 0, REID_W, REID_H);
  const upper = mk(); upper.getContext('2d').drawImage(img, 0, 0, img.width, uh, 0, 0, REID_W, REID_H);
  const pad = mk(); const pc = pad.getContext('2d');
  pc.fillStyle = 'rgb(124,116,104)'; pc.fillRect(0, 0, REID_W, REID_H); // gris = promedio de ImageNet
  pc.drawImage(img, 0, 0, img.width, uh, 0, 0, REID_W, REID_W * (uh / img.width));
  return { full, upper, pad };
}

const reidTime = {};
// Extrae todo en grupos de 16 fotos para mandar los recortes al modelo por lotes (mucho más rápido).
async function extractReidAll(people, models) {
  const items = [];
  for (const p of people) for (const role of ['enroll', 'query']) for (const src of p[role]) items.push({ p, role, src });
  const results = new Map();
  let failed = 0;
  const t0 = performance.now();
  for (let i = 0; i < items.length; i += 16) {
    const group = items.slice(i, i + 16);
    const ok = [];
    for (const it of group) {
      let base = null;
      try { base = await extractChest(it.src); } catch (e) { console.warn(it.src, e); }
      if (!base) { failed++; continue; }
      it.base = base; it.canv = reidCanvases(await loadImage(it.src)); ok.push(it);
    }
    for (const [name, m] of Object.entries(models)) {
      const canvases = ok.flatMap((it) => [it.canv.full, it.canv.upper, it.canv.pad]);
      const t1 = performance.now();
      const vecs = await m.embedMany(canvases);
      (reidTime[name] ??= []).push((performance.now() - t1) / Math.max(canvases.length, 1));
      ok.forEach((it, k) => {
        it.base.reid ??= {};
        it.base.reid[name] = { full: vecs[k * 3], upper: vecs[k * 3 + 1], pad: vecs[k * 3 + 2] };
      });
    }
    for (const it of ok) { delete it.canv; results.set(it, it.base); }
    const done = Math.min(i + 16, items.length);
    log(`Market-1501 (re-ID): ${done}/${items.length} fotos · faltan ~${(((performance.now() - t0) / done) * (items.length - done) / 1000).toFixed(0)} s`);
    await new Promise((r) => setTimeout(r, 0));
  }
  const out = [];
  for (const p of people) {
    const pick = (role) => items.filter((it) => it.p === p && it.role === role && results.has(it)).map((it) => results.get(it));
    const enroll = pick('enroll'), query = pick('query');
    if (enroll.length && query.length) out.push({ id: p.id, enroll, query });
  }
  return { people: out, total: items.length, failed, secs: (performance.now() - t0) / 1000 };
}

function rank1(trials, w) {
  let ok = 0, n = 0;
  for (const t of trials) {
    if (!t.truth) continue;
    n++;
    const best = [...t.scores].sort((a, b) => (w * b.emb + (1 - w) * b.hist) - (w * a.emb + (1 - w) * a.hist))[0];
    if (best?.id === t.truth) ok++;
  }
  return ok / n;
}

async function runReid() {
  $('run').disabled = true;
  try {
    log('Cargando modelos…');
    const manifest = await (await fetch('/dataset/manifest.json')).json();
    detector = await createDetector({ mode: 'IMAGE' });
    await loadAppearanceModels();
    const models = { small: await createReid(REID_MODELS.small), ain: await createReid(REID_MODELS.ain) };
    const ex = await extractReidAll(manifest.market, models);

    const scen = [['Juego (sampleAppearance)', (x) => x.emb, (x) => x.emb]];
    for (const [m, label] of [['small', 'OSNet x0.25'], ['ain', 'OSNet-AIN x1.0']]) {
      scen.push([`${label} · cuerpo → cuerpo`, (x) => x.reid[m].full, (x) => x.reid[m].full]);
      scen.push([`${label} · torso → torso`, (x) => x.reid[m].upper, (x) => x.reid[m].upper]);
      scen.push([`${label} · torso con relleno → torso con relleno`, (x) => x.reid[m].pad, (x) => x.reid[m].pad]);
      scen.push([`${label} · registro torso → disparo cuerpo`, (x) => x.reid[m].upper, (x) => x.reid[m].full]);
      scen.push([`${label} · registro torso con relleno → disparo cuerpo`, (x) => x.reid[m].pad, (x) => x.reid[m].full]);
    }
    const rows = [];
    for (const [label, fE, fQ] of scen) {
      log(`Simulando: ${label}…`);
      await new Promise((r) => setTimeout(r, 0));
      const people = ex.people.map((p) => ({
        id: p.id,
        enroll: p.enroll.map((e) => ({ face: null, emb: fE(e), hist: e.hist })),
        query: p.query.map((q) => ({ face: null, emb: fQ(q), hist: q.hist })),
      }));
      const trials = buildTrials(people);
      const sw = sweep(trials, chestGrid());
      rows.push({ label, top1Model: rank1(trials, 1), top1Mix: rank1(trials, 0.8), b1: best(sw, 0.01), b2: best(sw, 0.02), b5: best(sw, 0.05) });
    }
    const cell = (b) => b ? `<td class="good">${pct(b.r.correctRate)}</td><td>${pct(b.r.wrongRate)}</td><td class="muted">W ${b.P.W_EMB} · ${b.P.APP_ACCEPT} · ${b.P.APP_MARGIN}</td>` : '<td colspan="3" class="bad">—</td>';
    const ms = Object.fromEntries(Object.entries(reidTime).map(([k, v]) => [k, (v.reduce((a, b) => a + b, 0) / v.length).toFixed(1)]));
    $('results').innerHTML = `<h2>Pecho: modelo genérico vs re-identificación (Market-1501)</h2>
      <p class="note">${ex.people.length} personas · ${ex.total} fotos · hilos: ${self.crossOriginIsolated ? 'varios' : '1'} · ${ex.secs.toFixed(0)} s · tiempo por recorte (en lote): OSNet x0.25 ${ms.small} ms, OSNet-AIN ${ms.ain} ms (laptop, CPU)</p>
      <table><tr><th>Escenario</th><th>Top-1 modelo</th><th>Top-1 modelo+color</th><th>Acierta (≤2% error)</th><th>Error</th><th>Umbrales</th><th>Acierta (≤1%)</th><th>Error</th><th>Umbrales</th></tr>
      ${rows.map((r) => `<tr><td>${r.label}</td><td>${pct(r.top1Model)}</td><td>${pct(r.top1Mix)}</td>${cell(r.b2)}${cell(r.b1)}</tr>`).join('')}</table>`;
    window.__bench = { done: true, rows: rows.map((r) => ({ label: r.label, top1Model: r.top1Model, top1Mix: r.top1Mix,
      b1: r.b1 && { ...r.b1.r, P: r.b1.P }, b2: r.b2 && { ...r.b2.r, P: r.b2.P }, b5: r.b5 && { ...r.b5.r, P: r.b5.P } })), ms };
    log('Listo ✅');
  } catch (err) {
    console.error(err);
    log(`Error: ${err.message}`);
    window.__bench = { done: true, error: err.message };
  }
  $('run').disabled = false;
}

window.__bench = { done: false };
$('run').addEventListener('click', () => (location.hash === '#reid' ? runReid() : run()));
if (location.hash === '#reid') runReid();
else if (location.hash === '#auto' || location.hash === '#chest') run();
