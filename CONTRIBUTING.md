# Ayudar con Shot Payler

## Empezar

```bash
npm install
npm run dev:http    # en el laptop: http://localhost:8080, sin certificado y con herramientas de ajuste
npm run dev         # con celulares: HTTPS + QR, todos en el mismo WiFi
```

- Para probar solo: abre **dos pestañas** (cada pestaña es un jugador), regístrate en ambas, crea una sala en una y entra con el código en la otra.
- La primera carga necesita internet (modelos y librerías).
- Los certificados y las partidas (`certs/`, `data/`) se crean solos y no se suben.
- `npm run bench` necesita los datasets aparte ([de dónde bajarlos](README.md#datasets-opcional-solo-para-npm-run-bench)). Para jugar no hacen falta.

## Dónde está cada cosa

| Archivo | Qué hace |
|---|---|
| `server.js` | Servidor web, salas por código |
| `game/room.js` | Una sala: jugadores, vida, impactos, fin de partida |
| `game/config.js` | Reglas, modos y umbrales |
| `game/telemetry.js`, `game/stats.js` | Registro de partidas y estadísticas |
| `public/js/main.js` | El juego en el celular: pantallas, disparo, HUD |
| `public/js/vision.js` | Encontrar personas y saber si la mira les da |
| `public/js/appearance.js`, `reid.js` | Saber **quién** es: cara y cuerpo |
| `public/js/weapon.js` | Arma 3D |

## Qué falta (por prioridad)

En las primeras partidas se reconoció el 93% de los tiros con la cara visible (26 de 28), pero solo 1 de 16 sin ella.

1. **Registro de cuerpo entero.** Después de la selfie, otra persona graba con la cámara trasera mientras das una vuelta (frente, lados, espalda).
   Es lo que más mejora según `bench/RESULTADOS.md`. Al hacerlo, probar `appAccept` en 0.75.
2. **Aprender jugando.** Cuando la cara confirme a alguien con claridad, sumar su cuerpo de ese momento a la huella.
3. **Una identificación por ráfaga.** Hoy cada disparo lanza la suya (`resolveHit` en `main.js`) y se encolan: en un Android llegó a 2 s.
   También: pausar la de fondo al disparar y activar varios hilos fuera del modo banco (cabeceras COOP/COEP en `server.js`).
4. **Tiros que no encuentran a nadie en la mira.** Son muchos y no se sabe si falla la puntería o la detección. Guardar en `shotInfo` cuántas personas
   se veían y a qué distancia quedó la mira; después, evaluar dar tolerancia o contar brazos y piernas.
5. **Estadísticas.** Si alguien se va, la partida queda como "último en pie" y debería decir abandono; un tiro a alguien que ya cayó figura como `hit`;
   la primera medición de FPS sale muy baja; `/stats.html` no separa tiros con y sin cara.
6. **Probar con 3 o más jugadores**, para saber si confunde a unos con otros.

## Cambios

Haz una rama, prueba una partida completa y abre un pull request contando qué cambió y en qué celular lo probaste.

**No subas** fotos, caras, huellas ni archivos de `data/`: el repositorio es público.
