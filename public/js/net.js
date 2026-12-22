// Conexión WebSocket con el servidor local (mismo host y puerto que la página).
export function connect(onMessage, onStatus) {
  let ws;
  let closedByUs = false;
  const queue = [];

  function open() {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);
    ws.onopen = () => { onStatus?.('open'); while (queue.length) ws.send(queue.shift()); };
    ws.onmessage = (e) => { try { onMessage(JSON.parse(e.data)); } catch (err) { console.error(err); } };
    ws.onclose = (e) => {
      // 4000: otra pestaña/conexión de este mismo celular tomó el jugador; esta no reintenta.
      if (e.code === 4000) { onStatus?.('replaced'); return; }
      onStatus?.('closed');
      if (!closedByUs) setTimeout(open, 1500);
    };
  }
  open();

  return {
    send(msg) {
      const s = JSON.stringify(msg);
      if (ws.readyState === WebSocket.OPEN) ws.send(s); else queue.push(s);
    },
    close() { closedByUs = true; ws.close(); },
  };
}
