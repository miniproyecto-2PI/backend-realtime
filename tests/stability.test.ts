import { expect, it, vi } from 'vitest';
import { runSoakSession } from '../scripts/soak/session';
import { connectClient, startTestServer, TEST_USER, waitForConnection } from './helpers';
import { createReportLimiter, parseConnectionReport } from '../src/sockets/diagnostics';

const roomId = 'ABCDEFGH';
const verifier = { verifyIdToken: async (uid: string) => ({ ...TEST_USER, uid, name: uid }) };
const tokens = ['Ana', 'Luis', 'Paz', 'Sol'].map(name => async () => name);

it('TS-10: 4 personas alternan micrófono, cámara y pantalla sin caídas y terminan viendo lo mismo', async () => {
  const server = await startTestServer(verifier);
  try {
    const report = await runSoakSession({
      url: server.url, roomId, tokens, durationMs: 2500, stepMs: 20, presenterTurnMs: 400, pingEveryMs: 200,
    });
    expect(report).toMatchObject({ ok: true, disconnects: 0, ackErrors: [], mismatches: [] });
    expect(report.toggles).toBeGreaterThan(80);
    expect(report.screenTurns).toBeGreaterThanOrEqual(5);
  } finally {
    await server.close();
  }
}, 15_000);

it('TS-10: quien pierde la red vuelve a la sala y recupera su estado para los demás', async () => {
  const server = await startTestServer(verifier);
  const lines: string[] = [];
  try {
    const report = await runSoakSession({
      url: server.url, roomId, tokens, durationMs: 2500, stepMs: 25, presenterTurnMs: 5000, pingEveryMs: 200,
      dropAfterMs: 800, clientOptions: { reconnectionDelay: 100, reconnectionDelayMax: 200 }, log: line => lines.push(line),
    });
    expect(report).toMatchObject({ ok: true, disconnects: 1, reconnects: 1, mismatches: [] });
    expect(lines).toEqual(expect.arrayContaining(['Participante 1 reconectado']));
  } finally {
    await server.close();
  }
}, 15_000);

it('TS-10: registra en los logs los estados de conexión entre pares que reporta el navegador', async () => {
  const server = await startTestServer(verifier);
  const clients = ['Ana', 'Sol'].map(token => connectClient(server.url, { auth: { token } }));
  const [ana, outsider] = clients;
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const report = (client: typeof ana, body: unknown) => client.timeout(1000).emitWithAck('webrtc:connection-state', body);
  try {
    await Promise.all(clients.map(waitForConnection));
    await ana.timeout(1000).emitWithAck('room:join', { roomId });
    expect(await report(ana, { roomId, peerId: 'peer-luis', state: 'failed', candidateType: 'relay', restarts: 1 }))
      .toEqual({ ok: true, data: { logged: true } });
    expect(await report(ana, { roomId, peerId: 'peer-luis', state: 'disconnected' })).toMatchObject({ ok: true });
    expect(await report(ana, { roomId, peerId: 'peer-luis', state: 'connected', candidateType: 'srflx' })).toMatchObject({ ok: true });
    expect(await report(ana, { roomId, peerId: 'peer luis\n', state: 'failed' })).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    expect(await report(ana, { roomId, peerId: 'x', state: 'roto' })).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    expect(await report(outsider, { roomId, peerId: 'x', state: 'failed' })).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });

    expect(error).toHaveBeenCalledWith(`[WebRTC] Conexión fallida: uid=Ana de=${ana.id} para=peer-luis sala=${roomId} candidato=relay reinicios=1`);
    expect(warn).toHaveBeenCalledWith(`[WebRTC] Conexión interrumpida: uid=Ana de=${ana.id} para=peer-luis sala=${roomId}`);
    expect(log).toHaveBeenCalledWith(`[WebRTC] Conexión establecida: uid=Ana de=${ana.id} para=peer-luis sala=${roomId} candidato=srflx`);
    expect(error).toHaveBeenCalledTimes(1);
  } finally {
    vi.restoreAllMocks();
    clients.forEach(client => client.disconnect());
    await server.close();
  }
});

it('TS-10: limita los reportes por socket para no inundar los logs', () => {
  let now = 0;
  const allow = createReportLimiter(3, 1000, () => now);
  expect([allow(), allow(), allow(), allow()]).toEqual([true, true, true, false]);
  now = 1000;
  expect(allow()).toBe(true);
  expect(parseConnectionReport({ peerId: 'a', state: 'failed', restarts: 101 })).toBeUndefined();
  expect(parseConnectionReport({ peerId: 'a', state: 'closed', extra: 'x' })).toEqual({ peerId: 'a', state: 'closed' });
});
