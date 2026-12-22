# Resultados del banco de pruebas — 2026-12-18

Partidas simuladas: 6 jugadores registrados + 2 personas que no juegan, 500 partidas por base.
Repetir: `npm run bench` y abrir http://localhost:8080/bench.html#auto (o `#chest` para solo pecho).

## Cara — LFW (200 personas, 933 fotos, 0,5% sin detectar)
| Umbrales | Acierta | Rechaza | Tiro a quien no era | Impostor aceptado | Top-1 |
|---|---|---|---|---|---|
| Actuales (0.55 / 0.06) | 96,6% | 3,3% | 0,3% | 1,1% | 99,0% |
| 0.60 / 0 | 98,5% | 1,2% | 1,7% | 6,0% | 99,0% |

Conclusión: la cara funciona muy bien. Se mantienen los umbrales actuales.
Ojo: LFW son fotos de frente y bien iluminadas; en el juego la cara se verá menos seguido.

## Pecho — Market-1501 (200 personas, 1383 fotos; 797 con recorte proporcional porque la pose no se detecta en 64x128)
| Umbrales | Acierta | Rechaza | Tiro a quien no era | Impostor aceptado | Top-1 |
|---|---|---|---|---|---|
| Anteriores (0.6 / 0.72 / 0.06) | 20,2% | 72,9% | **8,1%** | 11,7% | 61,0% |
| **Nuevos (0.6 / 0.80 / 0.10)** | 7,5% | 91,0% | 1,8% | 2,7% | 61,0% |

Conclusión: con el embedding genérico (MobileNet) + colores, el pecho distingue mal (Top-1 61%).
Se endurecieron los umbrales para que casi no se equivoque, a costa de decidir poco.
Market-1501 es más difícil que el juego (cámaras de seguridad, 64x128, cámaras distintas),
pero la diferencia no alcanza para confiar en el pecho tal como está.
Siguiente paso propuesto: un modelo de re-identificación de personas (p. ej. OSNet) para el pecho.

## Cuerpo con re-identificación (OSNet) — 2026-12-18

Modelos probados (licencia MIT, entrenados en MSMT17: nunca vieron a las personas de Market-1501):
- OSNet x0.25 (`public/models/osnet_x0_25_msmt17.onnx`, 0,9 MB, lote fijo de 16)
- OSNet-AIN x1.0 (`public/models/osnet_ain_x1_0_msmt17.onnx`, 8,7 MB, SHA-256 verificado contra el publicado)

| Escenario (Market-1501, 200 personas) | Top-1 | Acierta con ≤2% error |
|---|---|---|
| MobileNet genérico (anterior) | 53% | 7,5% |
| OSNet x0.25 · cuerpo → cuerpo | 93% | 58% |
| OSNet x0.25 · registro torso → disparo cuerpo | 81% | 23% |
| OSNet-AIN · cuerpo → cuerpo | 95% | 67% |
| OSNet-AIN · registro torso → disparo cuerpo | 86% | 33–36% |

El color (histograma) no mejora a OSNet: peso 0.

### Validación con el código del juego (registro con torso, disparo con cuerpo/torso según se vean los pies)
| | Acierta | Rechaza | Tiro a quien no era | Impostor aceptado | Top-1 |
|---|---|---|---|---|---|
| Antes (MobileNet, 0.6/0.80/0.10) | 7,5% | 91,0% | 1,8% | 2,7% | 61% |
| **Ahora (OSNet-AIN, 1/0.70/0.10)** | **25,2%** | 74,6% | **0,9%** | 2,9% | **86%** |

Velocidad (laptop): ~20 ms por recorte en lote con varios hilos; ~150 ms por identificación en el juego (1 hilo, cuerpo + cara en paralelo).
Repetir: `npm run bench` → http://localhost:8080/bench.html#reid (comparativa) o `#chest` (flujo del juego).

## ¿Qué conviene registrar? — 2026-12-22

OSNet-AIN, 192 personas de Market-1501 vistas por 3+ cámaras, 7620 tiros simulados (cuerpo entero, siempre desde una cámara
que no está en el registro), 6 jugadores, margen 0.10. Umbral elegido para que se acepte como máximo 3% de personas que no juegan.
Prueba hecha aparte, todavía no está en `bench.html`.

| Registro | Reconocidos | Umbral |
|---|---|---|
| Torso, 1 foto | 26% | 0.65 |
| Torso, varias del mismo ángulo (parecido al registro actual) | 30% | 0.68 |
| Cuerpo entero, 1 foto | 50% | 0.72 |
| Cuerpo entero, varias del mismo ángulo | 58% | 0.74 |
| **Cuerpo entero, distintos ángulos** | **69%** | 0.75 |

Con cuerpo entero y distintos ángulos, dejar el umbral en 0.70 reconoce 80% pero acepta 6,5% de extraños.
