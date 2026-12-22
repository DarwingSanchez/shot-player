# Shot Payler

Shooter AR para celular: los jugadores son personas reales y la cámara reconoce a quién le disparas.
Cómo correrlo y cómo funciona: `README.md`. Mapa de archivos y pendientes por prioridad: `CONTRIBUTING.md`.

## Comandos

- `npm run dev:http`: laptop, http://localhost:8080, modo dev. Dos pestañas = dos jugadores.
- `npm run dev`: con celulares (HTTPS + QR), modo dev.
- `npm start`: para jugar. No se reinicia solo: los cambios en `server.js` o `game/` piden reiniciar, y eso cierra las salas abiertas.
- `npm run bench`: mide el reconocimiento (necesita `dataset/`).

No hay pruebas automáticas ni linter. Revisa la sintaxis con `node --check <archivo>` y prueba una partida en el navegador.

## Reglas

- **El repo es público.** Nunca subas `data/`, `dataset/`, `certs/`, fotos, huellas ni nombres de jugadores reales.
- **Privacidad:** del celular salen solo números, nunca fotos ni video. La huella vive en la memoria del servidor y se borra al salir; no la guardes en disco ni en la telemetría.
- **El servidor manda** en vida, eliminaciones y reaparición. Lo que llega del celular se valida (`cleanConfig`, `cleanSignature`, `cleanShotInfo`).
- **Umbrales de reconocimiento:** no los cambies a ojo. Mide con el banco y anota el resultado en `bench/RESULTADOS.md`. Es peor darle a quien no era que no reconocer.
- **Rendimiento:** el celular ya va cargado con la detección. No dibujes en bucle si nada se mueve (ver `weapon.js`) y prefiere animaciones CSS de `transform` y `opacity`.
- Interfaz, comentarios y documentos en español sencillo.
- JavaScript con módulos ES, sin frameworks ni compilación. Las librerías del navegador se cargan de un CDN con versión fija.

## Valores repetidos: si cambias uno, cambia el otro

- Tamaño de la huella: `SIG_LIMITS` en `game/room.js` y `LIMITS` en `public/js/appearance.js`.
- Colores de jugador: `COLORS` en `game/room.js` y en `public/js/colors.js`.
- Umbrales: `RECOGNITION_DEFAULTS` en `game/config.js` y `MATCH` en `public/js/appearance.js` (en partida mandan los del servidor).

## Ojo con

- La cámara exige HTTPS o `localhost`, y en iOS hay que pedirla dentro de un toque.
- El token del jugador está en `sessionStorage`: recargar la pestaña retoma al mismo jugador.
- Si cambias la forma de los JSON de partidas, sube `TELEMETRY_VERSION`: `loadMatches` ignora las de otra versión.
