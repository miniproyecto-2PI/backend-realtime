import { expect, it } from 'vitest';
import { connectClient, startTestServer, TEST_USER, waitForConnection } from './helpers';

it('despide el peer y el participante una vez sin desconectar el socket', async () => {
  const server = await startTestServer({ verifyIdToken: async uid => ({ ...TEST_USER, uid, name: uid }) });
  const clients = ['Ana', 'Luis'].map(token => connectClient(server.url, { auth: { token } }));
  const [ana, luis] = clients;
  const roomId = 'ABCDEFGH';
  const departures: unknown[] = [];
  luis.on('room:peer-left', e => departures.push(e));
  luis.on('room:user-left', e => departures.push(e));
  try {
    await Promise.all(clients.map(waitForConnection));
    for (const client of clients) await client.timeout(1000).emitWithAck('room:join', roomId);
    const leave = () => ana.timeout(1000).emitWithAck('room:leave', { roomId });
    expect(await leave()).toMatchObject({ ok: true, data: { roomId, left: true } });
    expect(await leave()).toMatchObject({ ok: true, data: { roomId, left: false } });
    expect(await ana.timeout(1000).emitWithAck('webrtc:offer', { roomId, to: luis.id, description: { type: 'offer', sdp: 'v=0' } }))
      .toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(ana.connected).toBe(true);
    await luis.timeout(1000).emitWithAck('ping');
    expect(departures).toMatchObject([{ roomId, peerId: ana.id }, { roomId, participant: { name: 'Ana' } }]);
  } finally {
    clients.forEach(client => client.disconnect());
    await server.close();
  }
});

it('permite ingresar a la séptima conexión después de liberar un lugar', async () => {
  const server = await startTestServer({ verifyIdToken: async uid => ({ ...TEST_USER, uid, name: uid }) });
  const clients = Array.from({ length: 7 }, (_, i) => connectClient(server.url, { auth: { token: String(i) } }));
  const roomId = 'ABCDEFGH';
  const join = (client: typeof clients[number]) => client.timeout(1500).emitWithAck('room:join', { roomId });
  try {
    await Promise.all(clients.map(waitForConnection));
    for (const client of clients.slice(0, 6)) expect(await join(client)).toMatchObject({ ok: true });
    expect(await join(clients[6])).toMatchObject({ ok: false, error: { code: 'ROOM_FULL' } });
    expect(await clients[2].timeout(1500).emitWithAck('room:leave', { roomId })).toMatchObject({ ok: true });
    expect(await join(clients[6])).toMatchObject({ ok: true });
  } finally {
    clients.forEach(client => client.disconnect());
    await server.close();
  }
});
