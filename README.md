# Shot Payler

Shooter AR con la cámara del celular. Los jugadores son personas reales: el juego te reconoce por tu **cara** y tu **cuerpo**.

¿Vienes a ayudar? Lee [CONTRIBUTING.md](CONTRIBUTING.md): cómo probar solo en el laptop y qué falta por hacer.

## Correr

Necesitas Node 20 o más nuevo.

```bash
git clone https://github.com/DarwingSanchez/shot-player.git
cd shot-player
npm install
npm start          # para jugar: HTTPS en :8443, imprime la URL de red y un QR
npm run dev        # modo dev: lo mismo + herramientas de ajuste (ver abajo), se reinicia al cambiar código
```

1. Celulares y laptop en el **mismo WiFi**.
2. Escanea el QR. El certificado es autofirmado: acepta la advertencia (Chrome: "Avanzado → Continuar"; Safari: "Mostrar detalles → visitar este sitio").
3. Escribe tu nombre y toca **📷 Registrarme**: la cámara frontal captura tu cara y tu cuerpo en unos segundos (mira de frente y gira un poco la cabeza).
4. **✨ Crear sala nueva** (te da un código como `K7QM`) o **🔑 Tengo un código**. Dentro de la sala, cualquiera toca
   **📲 Invitar** y muestra el código en grande y un **QR**: quien lo escanea llega con el código ya puesto.
   En un mismo servidor pueden jugar varias salas a la vez; las vacías se cierran solas a los 10 minutos.
5. El primero en entrar a la sala es el **anfitrión 👑**: elige el modo (Clásico, Rápido, Un tiro, Supervivencia) o ajusta las reglas y toca **Empezar partida**.
6. El celular necesita internet la primera vez para bajar los modelos (~35 MB: pose, cara y onnxruntime; OSNet lo sirve el laptop).

Para desarrollar solo en el laptop: `npm run dev:http` → http://localhost:8080 (sin certificado, modo dev).

## Qué viene incluido y qué no

| Carpeta | ¿En el repo? | Cómo se obtiene |
|---|---|---|
| `certs/` | No | **Sola**, al arrancar con HTTPS (`npm start` o `npm run dev`). Se rehace si cambia la IP del laptop. No hace falta openssl. |
| `data/partidas/` | No | **Sola**, al terminar la primera partida. Un JSON por partida. |
| `public/models/` | Sí | Los modelos de cuerpo (OSNet). |
| `dataset/` | No | A mano, y **solo para el banco de pruebas**. Para jugar no se necesita. |

### Modelos

| Para qué | Modelo | De dónde sale |
|---|---|---|
| Encontrar personas | MediaPipe Pose Landmarker **lite** | Se baja solo en el navegador |
| Cara | face-api: TinyFaceDetector + 68 puntos + reconocimiento (128 números) | Se baja solo en el navegador |
| Cuerpo | **OSNet-AIN x1.0** (MSMT17, 512 números) · `osnet_ain_x1_0_msmt17.onnx`, 8,7 MB | En el repo |
| Cuerpo, versión liviana | OSNet x0.25 · `osnet_x0_25_msmt17.onnx`, 0,9 MB | En el repo; solo la usa el banco de pruebas |

Todos vienen ya entrenados: no hay que entrenar nada.

### Datasets (opcional, solo para `npm run bench`)

Unos 470 MB ya descomprimidos. Desde la carpeta del proyecto:

```bash
# Caras: LFW (180 MB) → dataset/lfw/lfw/<persona>/*.jpg
mkdir -p dataset/lfw dataset/market
curl -L -o lfw.tgz https://ndownloader.figshare.com/files/5976018
tar -xzf lfw.tgz -C dataset/lfw && rm lfw.tgz

# Cuerpos: Market-1501. Baja el zip a mano (Google Drive) desde
#   https://zheng-lab-anu.github.io/Project/project_reid.html
unzip Market-1501-v15.09.15.zip -d dataset/market   # → dataset/market/Market-1501-v15.09.15/bounding_box_test/*.jpg

npm run bench       # crea dataset/manifest.json; luego abre http://localhost:8080/bench.html#auto
```

Son fotos de personas reales, publicadas para investigación: úsalas solo para probar y no las subas.

## Cómo funciona

- **Detección**: MediaPipe Pose (en el navegador) encuentra cuerpos; la mira (centro de pantalla) se compara contra cabeza (círculo) y torso (polígono).
- **Identificación** (`public/js/appearance.js`): cada jugador tiene una huella de apariencia:
  - **Cara**: descriptor de 128 números (face-api). Si se ve la cara y es clara, decide ella.
  - **Cuerpo**: OSNet-AIN (re-identificación de personas, `public/models/`, MIT). Decide cuando no se ve la cara.
    El registro (selfie) usa el torso; en partida se usa el cuerpo entero si se ven los pies.
  - Si queda en duda entre dos jugadores, o la cara contradice al pecho, el disparo **no cuenta**.
  - Umbrales en `MATCH` (arriba del archivo). El modo 🐞 muestra los puntajes de cada candidato.
- **Privacidad**: no se envían fotos, solo números. El servidor los tiene en memoria y los borra al salir.
- **Sesión**: cada pestaña tiene un token; si se corta la conexión retoma su jugador. Si no vuelve en 15 s se libera su color. 🚪 sale al instante.
- **Red**: `server.js` es la autoridad de vida, kills y respawn por WebSocket. Solo viajan eventos, nunca video.
- **Arma** (`public/js/weapon.js`): 3D con three.js, modelada por código (sin archivos de modelos). Toma el color del jugador y muestra las balas en su pantalla. Solo se dibuja cuando se mueve, para no frenar al detector; sin WebGL queda el dibujo SVG.
- **Debug** (🐞): dibuja esqueleto, zonas de impacto, los puntajes de cara y cuerpo de cada candidato y los FPS/ms del detector.
- **Terminal del servidor**: registra entradas, impactos, eliminaciones y desconexiones.

## Reglas actuales

Cuerpo 25, cabeza 50, 100 HP · cargador de 12 · recarga 1.5 s · respawn 5 s + 2 s de escudo.
Los valores y modos están en `game/config.js`; los umbrales de reconocimiento, en `RECOGNITION_DEFAULTS` del mismo archivo.
Quien dispara ve los puntos de vida que quitó junto a la mira.

## Banco de pruebas

`npm run bench` arma `dataset/manifest.json` y levanta el servidor sirviendo `dataset/`.
Abre http://localhost:8080/bench.html#auto: corre el mismo código del juego contra LFW (cara) y
Market-1501 (pecho), simula partidas y recomienda umbrales. Resultados en `bench/RESULTADOS.md`.
Los datasets no vienen en el repo; abajo dice de dónde bajarlos.

## Partidas

- **Sala → cuenta regresiva → partida → resultados.** El primero en entrar es el anfitrión 👑: elige un modo
  (Clásico, Rápido, Un tiro, Supervivencia) y, si quiere, *Ajustar reglas* con − / +: vidas, duración,
  tiros para eliminar, balas; en *Más opciones*: tiros a la cabeza, reaparición, escudo, recarga.
- Termina cuando queda uno con vidas, se acaba el tiempo o el anfitrión toca ⏹.
- **Resultados** con premios (MVP, más eliminaciones, mejor puntería, rey de la cabeza…) y la
  **tabla de la sesión** (desde que arrancó el servidor), tipo torneo: PJ, victorias, eliminaciones, diferencia y rachas 🔥.
- **🙋 No fui yo**: si te cuentan un impacto que no fue, tócalo (aparece 6 s). Sirve para medir errores del reconocimiento.
- Cada partida se guarda en `data/partidas/*.json` (excluido de git), en los dos modos. **Sin caras, cuerpos ni fotos.**

## Modo dev (`npm run dev`)

Solo en modo dev existen (en modo normal el servidor ni siquiera las sirve):
- *Ajustar reglas → Modo dev · reconocimiento*: umbrales de cuerpo y cara (el servidor ignora estos cambios fuera de dev).
- 🐞 en la partida: esqueleto, cajas, puntajes y FPS.
- Columnas técnicas en los resultados (cara/cuerpo, reportes).
- **📊 `/stats.html`**: todas las partidas guardadas, confiabilidad por cara y cuerpo, histograma del umbral,
  rendimiento por celular, balance, histórico de jugadores y **recomendaciones**.
- `/bench.html` (con `npm run bench`).

Módulos del servidor: `game/room.js` (una sala y su partida; `server.js` maneja las salas por código), `game/qr.js` (QR de invitación), `game/config.js` (reglas y modos), `game/telemetry.js` (registro), `game/stats.js` (análisis).

## Créditos

- [MediaPipe Pose](https://ai.google.dev/edge/mediapipe) (detección), [face-api](https://github.com/vladmandic/face-api) (cara), [onnxruntime-web](https://onnxruntime.ai) y [three.js](https://threejs.org) (arma). Se cargan desde internet.
- Modelos OSNet en `public/models/`: de [deep-person-reid](https://github.com/KaiyangZhou/deep-person-reid) (Kaiyang Zhou, licencia MIT), entrenados en MSMT17.
