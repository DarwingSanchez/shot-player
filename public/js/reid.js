// Re-identificación de personas con OSNet (ONNX, corre en el navegador con onnxruntime-web).
// Entrada: recorte de persona 128x256 (ancho x alto). Salida: vector de 512 números normalizado.
const ORT_VERSION = '1.31.1';
const ORT_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;

export const REID_MODELS = {
  small: '/models/osnet_x0_25_msmt17.onnx',   // 0.9 MB (exportado con lote fijo de 16)
  ain: '/models/osnet_ain_x1_0_msmt17.onnx',  // 8.7 MB, mejor con cámaras/lugares no vistos
};

export const REID_W = 128;
export const REID_H = 256;
const AREA = REID_W * REID_H;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

let ortPromise = null;
function loadOrt() {
  ortPromise ??= import(`${ORT_BASE}ort.wasm.min.mjs`).then((ort) => {
    ort.env.wasm.wasmPaths = ORT_BASE;
    // Varios hilos solo si la página está aislada (COOP/COEP); si no, onnxruntime usa uno.
    if (self.crossOriginIsolated) ort.env.wasm.numThreads = Math.min(4, navigator.hardwareConcurrency || 2);
    return ort;
  });
  return ortPromise;
}

function fillInput(input, slot, canvas) {
  const { data } = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, REID_W, REID_H);
  const o = slot * 3 * AREA;
  for (let i = 0; i < AREA; i++) {
    input[o + i] = (data[i * 4] / 255 - MEAN[0]) / STD[0];
    input[o + AREA + i] = (data[i * 4 + 1] / 255 - MEAN[1]) / STD[1];
    input[o + 2 * AREA + i] = (data[i * 4 + 2] / 255 - MEAN[2]) / STD[2];
  }
}

function normalize(v) {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  return Array.from(v, (x) => x / n);
}

export async function createReid(modelUrl = REID_MODELS.ain) {
  const ort = await loadOrt();
  const session = await ort.InferenceSession.create(modelUrl, { executionProviders: ['wasm'] });
  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];

  // ¿Lote fijo? Se prueba con 1 imagen; si el modelo exige otro tamaño, lo dice en el error.
  let fixedBatch = null;
  try {
    await session.run({ [inputName]: new ort.Tensor('float32', new Float32Array(3 * AREA), [1, 3, REID_H, REID_W]) });
  } catch (err) {
    fixedBatch = Number(String(err.message).match(/index: 0 Got: \d+ Expected: (\d+)/)?.[1]) || null;
    if (!fixedBatch) throw err;
  }
  const chunk = fixedBatch ?? 16;

  /** Varios recortes de 128x256 → un vector de 512 (largo 1) por recorte. */
  async function embedMany(canvases) {
    const out = [];
    for (let start = 0; start < canvases.length; start += chunk) {
      const part = canvases.slice(start, start + chunk);
      const batch = fixedBatch ?? part.length;
      const input = new Float32Array(batch * 3 * AREA); // lo que sobra del lote fijo queda en cero
      part.forEach((c, i) => fillInput(input, i, c));
      const res = await session.run({ [inputName]: new ort.Tensor('float32', input, [batch, 3, REID_H, REID_W]) });
      const all = res[outputName].data;
      const dim = all.length / batch;
      for (let i = 0; i < part.length; i++) out.push(normalize(all.subarray(i * dim, (i + 1) * dim)));
    }
    return out;
  }

  return {
    fixedBatch,
    embedMany,
    async embed(canvas) { return (await embedMany([canvas]))[0]; },
  };
}
