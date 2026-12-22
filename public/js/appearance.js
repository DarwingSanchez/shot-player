// Huella de apariencia de una persona: CARA (face-api, descriptor de 128 números) +
// CUERPO (OSNet-AIN, modelo de re-identificación de personas, vector de 512 números).
// Solo viajan números, nunca fotos.
import { rgbToHsv } from './colors.js';
import { createReid, REID_MODELS, REID_W, REID_H } from './reid.js';

const FACEAPI_VERSION = '1.7.15';
const FACEAPI_URL = `https://cdn.jsdelivr.net/npm/@vladmandic/face-api@${FACEAPI_VERSION}/dist/face-api.esm.js`;
const FACE_MODELS = `https://cdn.jsdelivr.net/npm/@vladmandic/face-api@${FACEAPI_VERSION}/model/`;

// ---------- Umbrales de decisión (ajustables tras probar) ----------
export const MATCH = {
  FACE_ACCEPT: 0.55,  // distancia de cara por debajo de esto = misma persona (face-api sugiere 0.6)
  FACE_MARGIN: 0.06,  // la mejor cara debe ganarle a la segunda por al menos esto
  FACE_REJECT: 0.72,  // si se ve la cara y está así de lejos del candidato, se descarta aunque el pecho coincida
  // Cuerpo (OSNet-AIN): ajustado con el banco de pruebas (Market-1501, 200 personas, registro con torso →
  // disparo al cuerpo): ~2% de tiros a quien no era. El color no aportó nada sobre OSNet, así que pesa 0.
  APP_ACCEPT: 0.70,   // similitud del cuerpo (0..1) mínima para aceptar
  APP_MARGIN: 0.10,   // el mejor cuerpo debe ganarle al segundo por al menos esto
  W_EMB: 1,           // peso de OSNet en el puntaje del cuerpo
  W_HIST: 0,          // peso del histograma de colores (se sigue calculando, solo para diagnóstico)
};

// Límites de muestras guardadas por jugador (deben coincidir con server.js).
export const LIMITS = { face: 8, emb: 12, hist: 12 };

let faceapi = null;
let reid = null;
let loadPromise = null;
export const appearanceReady = () => !!(faceapi && reid);

export function loadAppearanceModels(onProgress = () => {}) {
  loadPromise ??= (async () => {
    let done = 0;
    const step = (label) => onProgress(++done, 2, label);
    await Promise.all([
      (async () => {
        const fa = await import(FACEAPI_URL);
        await fa.tf.ready();
        await Promise.all([
          fa.nets.tinyFaceDetector.loadFromUri(FACE_MODELS),
          fa.nets.faceLandmark68Net.loadFromUri(FACE_MODELS),
          fa.nets.faceRecognitionNet.loadFromUri(FACE_MODELS),
        ]);
        faceapi = fa;
        step('cara');
      })(),
      (async () => {
        reid = await createReid(REID_MODELS.ain); // incluye una pasada de calentamiento
        step('cuerpo');
      })(),
    ]);
    // Calentamiento: la primera pasada compila los shaders (≈8 s en un laptop). Mejor ahora que en el primer disparo.
    const warm = document.createElement('canvas');
    warm.width = 160; warm.height = 160;
    warm.getContext('2d').fillRect(0, 0, 160, 160);
    await faceapi.detectSingleFace(warm, new faceapi.TinyFaceDetectorOptions({ inputSize: 160 }));
    await faceapi.detectFaceLandmarks(warm);
    await faceapi.computeFaceDescriptor(warm);
  })().catch((err) => { loadPromise = null; throw err; });
  return loadPromise;
}

// ---------- Recortes ----------
function crop(video, box, size) {
  // Sirve con <video>, <canvas> o <img>.
  const vw = video.videoWidth || video.naturalWidth || video.width, vh = video.videoHeight || video.naturalHeight || video.height;
  const x = Math.max(0, box.x), y = Math.max(0, box.y);
  const w = Math.min(vw, box.x + box.w) - x, h = Math.min(vh, box.y + box.h) - y;
  if (w < 6 || h < 6) return null;
  const c = document.createElement('canvas');
  c.width = size; c.height = Math.round(size * (h / w)) || size;
  c.getContext('2d', { willReadFrequently: true }).drawImage(video, x, y, w, h, 0, 0, c.width, c.height);
  return c;
}

// Dibuja la región `box` de la fuente en el rectángulo destino; lo que cae fuera del cuadro queda con el relleno.
function drawBox(ctx, src, box, dx, dy, dw, dh) {
  const vw = src.videoWidth || src.naturalWidth || src.width, vh = src.videoHeight || src.naturalHeight || src.height;
  const x0 = Math.max(0, box.x), y0 = Math.max(0, box.y);
  const x1 = Math.min(vw, box.x + box.w), y1 = Math.min(vh, box.y + box.h);
  if (x1 - x0 < 2 || y1 - y0 < 2) return false;
  const sx = dw / box.w, sy = dh / box.h;
  ctx.drawImage(src, x0, y0, x1 - x0, y1 - y0, dx + (x0 - box.x) * sx, dy + (y0 - box.y) * sy, (x1 - x0) * sx, (y1 - y0) * sy);
  return true;
}

/**
 * Recorte 128x256 para OSNet. 'auto': cuerpo entero si se ven los pies; si no, el torso arriba y relleno gris abajo
 * (igual que en el banco de pruebas). 'upper': siempre torso (registro con selfie).
 */
function reidCanvas(src, geo, body) {
  const c = document.createElement('canvas');
  c.width = REID_W; c.height = REID_H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = 'rgb(124,116,104)'; // gris = promedio de ImageNet
  ctx.fillRect(0, 0, REID_W, REID_H);
  if (body === 'auto' && geo.fullBox) return drawBox(ctx, src, geo.fullBox, 0, 0, REID_W, REID_H) ? c : null;
  const b = geo.upperBox;
  if (!b) return null;
  return drawBox(ctx, src, b, 0, 0, REID_W, REID_W * (b.h / b.w)) ? c : null;
}

// ---------- Histograma de colores del pecho ----------
// 12 tonos x 2 niveles de brillo (con reparto suave entre tonos vecinos) + 4 grises (negro→blanco).
const HUE_BINS = 12;
export const HIST_SIZE = HUE_BINS * 2 + 4;

function chestHistogram(canvas) {
  const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  const h = new Array(HIST_SIZE).fill(0);
  let n = 0;
  for (let i = 0; i < data.length; i += 4) {
    const [hue, s, v] = rgbToHsv(data[i], data[i + 1], data[i + 2]);
    if (s >= 0.25 && v >= 0.2) {
      const f = hue / (360 / HUE_BINS), b0 = Math.floor(f) % HUE_BINS, b1 = (b0 + 1) % HUE_BINS, w1 = f - Math.floor(f);
      const off = v < 0.6 ? 0 : HUE_BINS;
      h[off + b0] += 1 - w1; h[off + b1] += w1;
    } else {
      h[HUE_BINS * 2 + (v < 0.2 ? 0 : v < 0.45 ? 1 : v < 0.7 ? 2 : 3)] += 1;
    }
    n++;
  }
  return h.map((x) => x / Math.max(n, 1));
}

// ---------- Muestra de apariencia ----------
/**
 * Saca la huella de la persona con geometría `geo` (de poseGeometry) en el cuadro actual del video.
 * Pecho: síncrono. Cara: asíncrono y opcional (es lo más pesado).
 * Devuelve { emb, hist, face, faceScore, thumbs? }.
 */
export async function sampleAppearance(video, geo, { face = true, thumbs = false, body = 'auto' } = {}) {
  const out = { emb: null, hist: null, face: null, faceScore: 0, bodyMode: null };
  const chest = crop(video, geo.chestBox, 64);
  if (chest) out.hist = chestHistogram(chest);
  const person = reidCanvas(video, geo, body);
  const head = face || thumbs ? crop(video, geo.headBox, 160) : null;
  // Cuerpo (onnxruntime) y cara (tfjs) en paralelo.
  await Promise.all([
    person && reid.embed(person).then((v) => { out.emb = v; out.bodyMode = body === 'auto' && geo.fullBox ? 'cuerpo' : 'torso'; }),
    face && head && faceapi
      .detectSingleFace(head, new faceapi.TinyFaceDetectorOptions({ inputSize: 160, scoreThreshold: 0.35 }))
      .withFaceLandmarks()
      .withFaceDescriptor()
      .then((det) => { if (det) { out.face = Array.from(det.descriptor); out.faceScore = det.detection.score; } }),
  ]);
  if (thumbs) out.thumbs = { head: head?.toDataURL('image/jpeg', 0.7), chest: person?.toDataURL('image/jpeg', 0.7) };
  return out;
}

/** Descriptor de cara de una imagen que ya es (más o menos) el recorte de una cabeza. */
export async function describeFace(canvas) {
  const det = await faceapi
    .detectSingleFace(canvas, new faceapi.TinyFaceDetectorOptions({ inputSize: 160, scoreThreshold: 0.35 }))
    .withFaceLandmarks()
    .withFaceDescriptor();
  return det ? Array.from(det.descriptor) : null;
}

// ---------- Firma (lo que se registra y se comparte) ----------
const q = (arr) => arr.map((x) => Math.round(x * 1000) / 1000);
export function emptySignature() { return { face: [], emb: [], hist: [] }; }
export function addToSignature(sig, s) {
  if (s.face && sig.face.length < LIMITS.face) sig.face.push(q(s.face));
  if (s.emb && sig.emb.length < LIMITS.emb) sig.emb.push(q(s.emb));
  if (s.hist && sig.hist.length < LIMITS.hist) sig.hist.push(q(s.hist));
}

// ---------- Comparación ----------
function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return dot / (Math.sqrt(na * nb) || 1);
}
function euclid(a, b) { let s = 0; for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; } return Math.sqrt(s); }
function histSim(a, b) { let s = 0; for (let i = 0; i < a.length; i++) s += Math.min(a[i], b[i]); return s; }
const maxOf = (list, f) => list.reduce((m, x) => Math.max(m, f(x)), -Infinity);
const minOf = (list, f) => list.reduce((m, x) => Math.min(m, f(x)), Infinity);

/**
 * Compara una muestra contra los candidatos [{ id, name, sig }].
 * Devuelve { id | null, by: 'cara' | 'cuerpo' | null, reason, scores: [...] }.
 */
export function matchAppearance(sample, candidates) {
  const scores = candidates.map((c) => {
    const emb = sample.emb && c.sig.emb.length ? Math.max(0, maxOf(c.sig.emb, (e) => cosine(sample.emb, e))) : 0;
    const hist = sample.hist && c.sig.hist.length ? maxOf(c.sig.hist, (h) => histSim(sample.hist, h)) : 0;
    const face = sample.face && c.sig.face.length ? minOf(c.sig.face, (f) => euclid(sample.face, f)) : null;
    return { id: c.id, name: c.name, emb, hist, app: MATCH.W_EMB * emb + MATCH.W_HIST * hist, face };
  });
  if (!scores.length) return { id: null, by: null, reason: 'sin candidatos', scores };

  // 1) Cara: si se ve y es clara, decide ella.
  const withFace = scores.filter((s) => s.face !== null).sort((a, b) => a.face - b.face);
  if (withFace.length) {
    const [f0, f1] = withFace;
    if (f0.face <= MATCH.FACE_ACCEPT && (!f1 || f1.face - f0.face >= MATCH.FACE_MARGIN)) {
      return { id: f0.id, by: 'cara', reason: `cara ${f0.face.toFixed(2)}`, scores };
    }
  }

  // 2) Pecho: el mejor puntaje, con mínimo y ventaja sobre el segundo.
  const byApp = [...scores].sort((a, b) => b.app - a.app);
  const [a0, a1] = byApp;
  if (a0.face !== null && a0.face > MATCH.FACE_REJECT) {
    return { id: null, by: null, reason: `cuerpo de ${a0.name}, pero la cara no coincide`, scores };
  }
  if (a0.app < MATCH.APP_ACCEPT) return { id: null, by: null, reason: `cuerpo muy distinto (${a0.app.toFixed(2)})`, scores };
  if (a1 && a0.app - a1.app < MATCH.APP_MARGIN) {
    return { id: null, by: null, reason: `duda entre ${a0.name} y ${a1.name}`, scores };
  }
  return { id: a0.id, by: 'cuerpo', reason: `cuerpo ${a0.app.toFixed(2)}`, scores };
}

/** Votación sobre las últimas N decisiones para que un cuadro raro no cambie a quién apuntas. */
export class Vote {
  constructor(size = 5, minVotes = 2) { this.size = size; this.minVotes = minVotes; this.items = []; }
  push(id) { this.items.push(id); if (this.items.length > this.size) this.items.shift(); }
  reset() { this.items = []; }
  result() {
    const counts = new Map();
    for (const id of this.items) if (id != null) counts.set(id, (counts.get(id) || 0) + 1);
    let id = null, count = 0;
    for (const [k, n] of counts) if (n > count) { count = n; id = k; }
    return count >= this.minVotes ? id : null;
  }
}
