import type { BrowserContext, WebSocketRoute } from '@playwright/test';

/**
 * Mando por QR con PeerJS de verdad, pero con un broker falso en la prueba (0.peerjs.com no se usa en CI):
 * reenvía OFFER/ANSWER/CANDIDATE entre el PC y el móvil y contesta EXPIRE si la sala no existe.
 * Con `drop` se tiran los CANDIDATE: la conexión directa no llega a abrirse, como con datos móviles sin TURN.
 */
export function fakeBroker() {
  const clients = new Map<string, WebSocketRoute>();
  const state = { drop: false };
  let n = 0;
  const attach = async (ctx: BrowserContext) => {
    await ctx.route(/0\.peerjs\.com.*\/peerjs\/id/, (r) => r.fulfill({ body: `movil-${++n}`, contentType: 'text/plain', headers: { 'access-control-allow-origin': '*' } }));
    await ctx.routeWebSocket(/0\.peerjs\.com/, (ws) => {
      const id = new URL(ws.url()).searchParams.get('id') ?? '';
      if (clients.has(id)) { ws.send(JSON.stringify({ type: 'ID-TAKEN', payload: { msg: 'ocupado' } })); void ws.close(); return; }
      clients.set(id, ws);
      ws.send(JSON.stringify({ type: 'OPEN' }));
      ws.onMessage((raw) => {
        const m = JSON.parse(String(raw)) as { type: string; dst?: string; payload?: unknown };
        if (m.type === 'HEARTBEAT' || (state.drop && m.type === 'CANDIDATE')) return;
        const dst = clients.get(m.dst ?? '');
        if (!dst) { if (m.type === 'OFFER') ws.send(JSON.stringify({ type: 'EXPIRE', src: m.dst })); return; }
        dst.send(JSON.stringify({ type: m.type, src: id, payload: m.payload }));
      });
      ws.onClose(() => { if (clients.get(id) === ws) clients.delete(id); });
    });
  };
  return { attach, state };
}

