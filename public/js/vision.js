// Detección de personas con MediaPipe Pose + pruebas de impacto + muestreo del color de camiseta.
const MP_VERSION = '0.10.14';
export const MP_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`;
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

// Índices de landmarks de MediaPipe Pose
const NOSE = 0, L_EAR = 7, R_EAR = 8, L_SH = 11, R_SH = 12, L_HIP = 23, R_HIP = 24, L_ANK = 27, R_ANK = 28;

// mode 'VIDEO' para la cámara (sigue a la persona entre cuadros); 'IMAGE' para fotos sueltas (banco de pruebas).
export async function createDetector({ mode = 'VIDEO' } = {}) {
  const { FilesetResolver, PoseLandmarker } = await import(`${MP_BASE}/vision_bundle.mjs`);
  const fileset = await FilesetResolver.forVisionTasks(`${MP_BASE}/wasm`);
  const make = (delegate) => PoseLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: MODEL_URL, delegate },
    runningMode: mode,
    numPoses: 4,
    minPoseDetectionConfidence: 0.5,
    minPosePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  let landmarker, delegate = 'GPU';
  try { landmarker = await make('GPU'); } catch { delegate = 'CPU'; landmarker = await make('CPU'); }

  let lastTs = -1;
  return {
    delegate,
    detect(video) {
      if (mode === 'IMAGE') return landmarker.detect(video).landmarks || [];
      let ts = performance.now();
      if (ts <= lastTs) ts = lastTs + 1;
      lastTs = ts;
      return landmarker.detectForVideo(video, ts).landmarks || [];
    },
  };
}

// ---------- Geometría (en píxeles del video) ----------
const px = (lm, vw, vh) => ({ x: lm.x * vw, y: lm.y * vh });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function pointInPolygon(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function scalePoly(poly, k) {
  const c = poly.reduce((s, p) => ({ x: s.x + p.x / poly.length, y: s.y + p.y / poly.length }), { x: 0, y: 0 });
  return poly.map((p) => ({ x: c.x + (p.x - c.x) * k, y: c.y + (p.y - c.y) * k }));
}

/** Geometría útil de una pose: cabeza (círculo), torso (polígono), ancho de hombros. */
export function poseGeometry(pose, vw, vh) {
  const ls = px(pose[L_SH], vw, vh), rs = px(pose[R_SH], vw, vh);
  const lh = px(pose[L_HIP], vw, vh), rh = px(pose[R_HIP], vw, vh);
  const le = px(pose[L_EAR], vw, vh), re = px(pose[R_EAR], vw, vh), nose = px(pose[NOSE], vw, vh);
  const shoulderW = dist(ls, rs);

  // Si las caderas no se ven bien, estimamos el torso hacia abajo desde los hombros.
  const hipsVisible = Math.min(pose[L_HIP].visibility ?? 1, pose[R_HIP].visibility ?? 1) > 0.4;
  const torsoLen = Math.max(shoulderW * 1.3, 20);
  const lhip = hipsVisible ? lh : { x: ls.x, y: ls.y + torsoLen };
  const rhip = hipsVisible ? rh : { x: rs.x, y: rs.y + torsoLen };
  const torso = scalePoly([ls, rs, rhip, lhip], 1.15);

  const headCenter = { x: (le.x + re.x + nose.x) / 3, y: (le.y + re.y + nose.y * 2) / 4 };
  const headR = Math.max(dist(le, re) * 0.8, shoulderW * 0.3, 14);

  // Zona de muestreo de color: parte alta del pecho, lejos del cuello (piel) y de los brazos.
  const mid = { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 };
  const hipMid = { x: (lhip.x + rhip.x) / 2, y: (lhip.y + rhip.y) / 2 };
  const cx = mid.x + (hipMid.x - mid.x) * 0.35, cy = mid.y + (hipMid.y - mid.y) * 0.35;
  const half = Math.max(shoulderW * 0.22, 6);
  const sampleBox = { x: cx - half, y: cy - half, w: half * 2, h: half * 2 };

  // Caja del pecho (para la huella de apariencia): entre hombros, desde un poco bajo el cuello
  // hasta la mitad del torso, recortada hacia adentro para no agarrar brazos ni fondo.
  const torsoH = Math.max(dist(mid, hipMid), shoulderW * 0.9);
  const x0 = Math.min(ls.x, rs.x), x1 = Math.max(ls.x, rs.x), inset = (x1 - x0) * 0.12;
  const cy0 = Math.min(ls.y, rs.y) + torsoH * 0.08;
  const chestBox = { x: x0 + inset, y: cy0, w: Math.max(x1 - x0 - inset * 2, 8), h: Math.max(torsoH * 0.55, 8) };

  // Caja de la cabeza (para la cara): cuadrada y holgada. El detector de caras necesita margen
  // alrededor; con un recorte justo (≈3x el radio) no encuentra la cara. Probado: 5x funciona.
  const side = Math.max(headR * 5, shoulderW * 1.4);
  const headBox = { x: headCenter.x - side / 2, y: headCenter.y - side * 0.5, w: side, h: side };

  // Cajas para la re-identificación (OSNet espera la persona en proporción 1:2):
  // - fullBox: cabeza a pies, solo si se ven los tobillos.
  // - upperBox: cabeza hasta un poco bajo la cadera (lo que ve la selfie), proporción ~0.91 (como el torso de Market-1501).
  const top = headCenter.y - headR * 1.6;
  const bodyX = (mid.x + hipMid.x) / 2;
  const ankVis = Math.min(pose[L_ANK].visibility ?? 0, pose[R_ANK].visibility ?? 0);
  const fullVisible = ankVis > 0.5;
  let fullBox = null;
  if (fullVisible) {
    const bottom = Math.max(pose[L_ANK].y, pose[R_ANK].y) * vh + headR * 0.8;
    const h = bottom - top;
    fullBox = { x: bodyX - h / 4, y: top, w: h / 2, h };
  }
  const upperH = hipMid.y + torsoH * 0.25 - top;
  const upperBox = { x: bodyX - (upperH * 0.91) / 2, y: top, w: upperH * 0.91, h: upperH };

  return { torso, headCenter, headR, shoulderW, sampleBox, chestBox, headBox, fullBox, upperBox, fullVisible,
    points: { ls, rs, lhip, rhip, le, re, nose } };
}

/**
 * Busca qué persona está bajo la mira. La mira está en el centro de la pantalla y, con
 * `object-fit: cover`, el centro de la pantalla coincide con el centro del video.
 * Devuelve { pose, geo, zone: 'head' | 'body' } o null. Si hay varias, gana la más cercana.
 */
export function findTarget(poses, vw, vh) {
  const aim = { x: vw / 2, y: vh / 2 };
  let best = null;
  for (const pose of poses) {
    const geo = poseGeometry(pose, vw, vh);
    let zone = null;
    if (dist(aim, geo.headCenter) <= geo.headR) zone = 'head';
    else if (pointInPolygon(aim, geo.torso)) zone = 'body';
    if (zone && (!best || geo.shoulderW > best.geo.shoulderW)) best = { pose, geo, zone };
  }
  return best;
}
