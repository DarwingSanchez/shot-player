// Arma en primera persona, en 3D (three.js), modelada por código: no usa archivos de modelos.
// Para no quitarle GPU al detector solo se dibuja cuando algo se mueve (disparo, recarga, cambio de balas).
// La respiración en reposo es CSS. Si WebGL falla, main.js deja el dibujo SVG de siempre.
const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js';

const VIEW_TOP = 0.4;   // el canvas cubre desde el 40% de la pantalla hacia abajo
const FOV = 50;
const MAX_DPR = 2;

/** Crea el arma dentro de `host` (que ocupa toda la pantalla). Falla si no hay WebGL. */
export async function createWeapon(host) {
  const THREE = await import(THREE_URL);
  const canvas = document.createElement('canvas');
  canvas.className = 'gun-canvas';
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  host.append(canvas);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.02, 10);
  scene.environment = studio(THREE, renderer);
  const key = new THREE.DirectionalLight(0xffffff, 2.2);
  key.position.set(-1.2, 2, 0.6);
  const flashLight = new THREE.PointLight(0xffb040, 0, 1.2, 1.5);
  scene.add(key, flashLight);

  const gun = buildGun(THREE);
  const rig = new THREE.Group(); // posición y puntería; adentro va el retroceso
  rig.add(gun.root);
  scene.add(rig);

  // ---------- Encuadre ----------
  let W = 0, H = 0;
  const muzzle = { x: 0, y: 0 };
  function resize() {
    W = host.clientWidth; H = host.clientHeight;
    if (!W || !H) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_DPR));
    renderer.setSize(W, H * (1 - VIEW_TOP), false);
    camera.aspect = W / H;
    camera.setViewOffset(W, H, 0, H * VIEW_TOP, W, H * (1 - VIEW_TOP));
    // El arma sale de abajo a la derecha y apunta a la mira, en vertical y en horizontal.
    const halfW = Math.tan((FOV / 2) * Math.PI / 180) * 0.5 * camera.aspect;
    rig.position.set(Math.min(halfW * 0.74, 0.22), -0.19, -0.6);
    rig.lookAt(0, -0.05, -1.75);
    pose();
    scene.updateMatrixWorld(true);
    // Dónde queda la punta del cañón en la pantalla: de ahí salen el fogonazo y el rayo.
    const p = gun.tip.getWorldPosition(new THREE.Vector3());
    flashLight.position.copy(p);
    const full = camera.clone(); full.clearViewOffset(); full.updateMatrixWorld();
    p.project(full);
    muzzle.x = (p.x + 1) / 2 * W; muzzle.y = (1 - p.y) / 2 * H;
    const dx = W / 2 - muzzle.x, dy = H / 2 - muzzle.y;
    host.style.setProperty('--mx', `${muzzle.x}px`);
    host.style.setProperty('--my', `${muzzle.y}px`);
    host.style.setProperty('--beam-len', `${Math.hypot(dx, dy)}px`);
    host.style.setProperty('--beam-rot', `${Math.atan2(dy, dx)}rad`);
    wake();
  }

  // ---------- Animación ----------
  let kick = 0, slide = 0, flash = 0;      // 1 = recién disparado, vuelven solos a 0
  let reload = null;                       // { t, dur }
  let raf = 0, last = 0;
  const ease = (x) => x * x * (3 - 2 * x);
  const span = (t, a, b) => ease(Math.min(1, Math.max(0, (t - a) / (b - a))));

  function pose() {
    const r = gun.root;
    r.position.set(0, kick * 0.008, -kick * 0.035);
    r.rotation.set(-kick * 0.13, 0, kick * 0.03);
    gun.slide.position.z = -slide * 0.035;
    gun.mag.position.y = 0; gun.mag.visible = true;
    if (!reload) return;
    const t = reload.t / reload.dur;
    const tilt = span(t, 0, 0.18) - span(t, 0.8, 1);           // se ladea para mostrar el cargador
    r.rotation.z += tilt * 0.55; r.rotation.x -= tilt * 0.22;
    r.position.y += tilt * 0.035;
    const out = span(t, 0.14, 0.34), inn = span(t, 0.46, 0.66); // sale el viejo, entra el nuevo
    gun.mag.position.y = -0.2 * (t < 0.42 ? out : 1 - inn);
    const rack = span(t, 0.7, 0.77) - span(t, 0.79, 0.84);     // corredera atrás y adelante
    gun.slide.position.z = -0.038 * rack;
  }

  function frame(now) {
    raf = 0;
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    kick *= Math.exp(-dt * 15); slide *= Math.exp(-dt * 28); flash *= Math.exp(-dt * 30);
    if (reload && (reload.t += dt) >= reload.dur) reload = null;
    const moving = kick > 0.004 || slide > 0.004 || flash > 0.01 || reload;
    if (!moving) kick = slide = flash = 0;
    flashLight.intensity = flash * 1.6;
    pose();
    renderer.render(scene, camera);
    if (moving) raf = requestAnimationFrame(frame);
  }
  function wake() { if (!raf && W) { last = performance.now(); raf = requestAnimationFrame(frame); } }

  const ro = new ResizeObserver(resize);
  ro.observe(host);
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); host.classList.remove('has-3d'); });
  canvas.addEventListener('webglcontextrestored', () => { host.classList.add('has-3d'); wake(); });
  host.classList.add('has-3d');
  resize();

  return {
    fire() { kick = slide = flash = 1; wake(); },
    reload(seconds) { reload = { t: 0, dur: seconds }; wake(); },
    cancelReload() { reload = null; wake(); },
    setAmmo(n, max) { gun.drawAmmo(n, max); wake(); },
    setColor(hex) { gun.setColor(hex); wake(); },
  };
}

/** Un "estudio" con paneles de luz para que el metal tenga reflejos. */
function studio(THREE, renderer) {
  const s = new THREE.Scene();
  s.add(new THREE.Mesh(new THREE.SphereGeometry(5), new THREE.MeshBasicMaterial({ color: 0x20262e, side: THREE.BackSide })));
  const panel = (x, y, z, w, h, power) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color().setScalar(power), side: THREE.DoubleSide }));
    m.position.set(x, y, z); m.lookAt(0, 0, 0); s.add(m);
  };
  panel(0, 4, 0, 4, 2.5, 7); panel(-4, 1, 1, 1.2, 4, 5); panel(4, 1.5, -1, 1, 3, 3); panel(0, 0.5, 4, 3, 1, 2);
  const gen = new THREE.PMREMGenerator(renderer);
  const tex = gen.fromScene(s, 0.03).texture;
  gen.dispose();
  return tex;
}

/** El arma: mira hacia +z, arriba es +y. Medidas en metros. */
function buildGun(THREE) {
  const mat = (color, metalness, roughness) => new THREE.MeshStandardMaterial({ color, metalness, roughness });
  const metal = mat(0x7d8795, 0.8, 0.36);
  const dark = mat(0x2c323b, 0.3, 0.55);
  const rubber = mat(0x1b1e23, 0, 0.85);
  const accent = mat(0xff4d4d, 0.15, 0.38);
  const glow = new THREE.MeshBasicMaterial({ color: 0xff4d4d });

  // Perfil lateral [z, y] con grosor y bordes biselados.
  const profile = (pts, width, material, bevel = 0.003) => {
    const g = new THREE.ExtrudeGeometry(new THREE.Shape(pts.map(([z, y]) => new THREE.Vector2(z, y))),
      { depth: width - bevel * 2, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2 });
    g.translate(0, 0, -(width - bevel * 2) / 2);
    g.rotateY(-Math.PI / 2);
    return new THREE.Mesh(g, material);
  };
  const box = (w, h, d, x, y, z, material) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material); m.position.set(x, y, z); return m;
  };
  const tube = (r, len, y, z, material, open = false) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 24, 1, open), material);
    m.rotation.x = Math.PI / 2; m.position.set(0, y, z); return m;
  };

  const root = new THREE.Group(), slide = new THREE.Group(), mag = new THREE.Group();
  // Armazón, empuñadura y guardamonte
  root.add(
    profile([[-0.03, 0.01], [0.02, -0.004], [0.2, -0.004], [0.262, 0.018], [0.262, 0.044], [-0.03, 0.044]], 0.044, dark),
    profile([[-0.022, 0.006], [0.036, 0.006], [0.012, -0.125], [-0.052, -0.125]], 0.036, rubber, 0.005),
    profile([[0.1, 0], [0.172, 0], [0.178, -0.03], [0.108, -0.03]], 0.04, dark),
  );
  const guard = new THREE.Mesh(new THREE.TorusGeometry(0.026, 0.0035, 8, 20, Math.PI), dark);
  guard.rotation.set(0, Math.PI / 2, Math.PI); guard.position.set(0, -0.002, 0.066);
  root.add(guard, box(0.006, 0.022, 0.006, 0, -0.012, 0.062, accent));
  // Paneles del color del jugador, con línea de luz
  for (const side of [-1, 1]) {
    const p = profile([[0.05, 0.008], [0.19, 0.008], [0.225, 0.024], [0.205, 0.036], [0.07, 0.036]], 0.004, accent, 0.0012);
    p.position.x = side * 0.0235;
    root.add(p, box(0.0015, 0.003, 0.1, side * 0.0255, 0.022, 0.128, glow));
  }
  // Cañón
  root.add(tube(0.0125, 0.06, 0.066, 0.285, metal), tube(0.0155, 0.02, 0.066, 0.312, accent), tube(0.0085, 0.002, 0.066, 0.323, rubber));
  const tip = new THREE.Object3D(); tip.position.set(0, 0.066, 0.33); root.add(tip);

  // Corredera (se mueve al disparar)
  slide.add(profile([[-0.034, 0.047], [0.258, 0.047], [0.258, 0.072], [0.236, 0.088], [-0.022, 0.088], [-0.034, 0.08]], 0.04, metal, 0.004));
  for (let i = 0; i < 6; i++) for (const side of [-1, 1]) slide.add(box(0.002, 0.026, 0.004, side * 0.0202, 0.067, -0.016 + i * 0.009, dark));
  for (let i = 0; i < 7; i++) slide.add(box(0.02, 0.004, 0.011, 0, 0.0895, 0.05 + i * 0.022, i % 2 ? dark : accent));
  // Miras
  slide.add(box(0.007, 0.012, 0.012, -0.0115, 0.093, -0.012, dark), box(0.007, 0.012, 0.012, 0.0115, 0.093, -0.012, dark),
    box(0.005, 0.012, 0.01, 0, 0.093, 0.226, dark), box(0.003, 0.003, 0.002, 0, 0.0965, 0.22, glow));
  root.add(slide);

  // Cargador
  mag.add(profile([[0.114, 0], [0.16, 0], [0.174, -0.105], [0.128, -0.105]], 0.028, metal), profile([[0.124, -0.103], [0.178, -0.103], [0.179, -0.114], [0.125, -0.114]], 0.034, accent));
  root.add(mag);

  // Pantallita trasera con las balas que quedan
  const cv = document.createElement('canvas'); cv.width = 160; cv.height = 112;
  const c2 = cv.getContext('2d');
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.04, 0.028), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
  const housing = new THREE.Group();
  housing.add(box(0.046, 0.034, 0.012, 0, 0, 0.0065, dark), screen);
  screen.rotation.y = Math.PI;
  housing.position.set(0, 0.066, -0.052); housing.rotation.x = 0.12;
  root.add(housing);

  let color = '#ff4d4d', ammo = [12, 12];
  function drawAmmo(n, max) {
    ammo = [n, max];
    const low = n <= Math.max(1, max * 0.25);
    c2.fillStyle = low ? '#3a0508' : '#07090c'; c2.fillRect(0, 0, 160, 112);
    c2.fillStyle = low ? '#ff5a5a' : '#ffffff';
    c2.font = '900 82px system-ui, sans-serif'; c2.textAlign = 'center'; c2.textBaseline = 'middle';
    c2.fillText(String(n), 80, 50);
    c2.fillStyle = '#ffffff30'; c2.fillRect(14, 95, 132, 8);
    c2.fillStyle = low ? '#ff5a5a' : color; c2.fillRect(14, 95, 132 * (n / max), 8);
    tex.needsUpdate = true;
  }
  drawAmmo(...ammo);
  return { root, slide, mag, tip, drawAmmo,
    setColor(hex) { color = hex; accent.color.set(hex); glow.color.set(hex); drawAmmo(...ammo); } };
}
