// Paleta para pintar a cada jugador en la interfaz (el servidor asigna uno a cada quien).
// Los ids deben coincidir con COLORS en server.js.
export const COLORS = [
  { id: 'rojo', label: 'Rojo', hex: '#ff4d4d' },
  { id: 'azul', label: 'Azul', hex: '#4da3ff' },
  { id: 'verde', label: 'Verde', hex: '#5ee06b' },
  { id: 'amarillo', label: 'Amarillo', hex: '#ffd84d' },
  { id: 'morado', label: 'Morado', hex: '#c77dff' },
  { id: 'naranja', label: 'Naranja', hex: '#ff9d3d' },
  { id: 'cian', label: 'Cian', hex: '#3de0e0' },
  { id: 'rosado', label: 'Rosado', hex: '#ff7ac8' },
];

export const colorById = (id) => COLORS.find((c) => c.id === id) ?? { hex: '#cccccc', label: '?' };

export function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, max === 0 ? 0 : d / max, max];
}
