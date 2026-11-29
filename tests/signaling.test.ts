import { expect, it } from 'vitest';
import { connectClient, startTestServer, TEST_USER, waitForConnection } from './helpers';

it('dirige oferta, respuesta e ICE únicamente al peer de la misma sala', async () => {
  const server = await startTestServer({ verifyIdToken: async uid => ({ ...TEST_USER, uid }) });
  const clients = ['ana', 'luis', 'paz', 'sol'].map(token => connectClient(server.url, { auth: { token } }));
  const [ana, luis, paz, sol] = clients;
  const roomId = 'ABCDEFGH';
  const events = [
    ['webrtc:offer', { description: { type: 'offer', sdp: 'v=0' } }],
    ['webrtc:answer', { description: { type: 'answer', sdp: 'v=0' } }],
    ['webrtc:ice-candidate', { candidate: { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 } }],
  ] as const;
  const received: unknown[][] = clients.map(() => []);
  try {
    await Promise.all(clients.map(waitForConnection));
    clients.forEach((client, i) => events.forEach(([event]) => client.on(event, payload => received[i].push(payload))));
    const emit = (client: typeof ana, event: string, payload: unknown) => client.timeout(500).emitWithAck(event, payload);
    await Promise.all(clients.map((client, i) => emit(client, 'room:join', i === 3 ? '23456789' : roomId)));
    for (const [event, body] of events) {
      const [from, to] = event === 'webrtc:answer' ? [luis, ana] : [ana, luis];
      expect(await emit(from, event, { roomId, to: to.id, from: sol.id, ...body })).toMatchObject({ ok: true });
      expect(await emit(from, event, { roomId, to: sol.id, ...body })).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
      expect(await emit(sol, event, { roomId, to: to.id, ...body })).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    }
    expect(await emit(ana, 'webrtc:offer', { roomId, to: luis.id, description: { type: 'answer', sdp: 'v=0' } }))
      .toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    await Promise.all(clients.map(client => client.timeout(500).emitWithAck('ping')));
    expect(received).toEqual([
      [{ roomId, from: luis.id, ...events[1][1] }],
      [{ roomId, from: ana.id, ...events[0][1] }, { roomId, from: ana.id, ...events[2][1] }],
      [], [],
    ]);
    expect(paz.connected).toBe(true);
    expect(await emit(ana, 'webrtc:config', { roomId })).toMatchObject({ ok: true, data: { iceServers: expect.any(Array) } });
    expect(await emit(sol, 'webrtc:config', { roomId })).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
  } finally {
    clients.forEach(client => client.disconnect());
    await server.close();
  }
});

it('publica peers por socket aunque dos pestañas compartan usuario y despide cada peer', async () => {
  const server = await startTestServer({ verifyIdToken: async uid => ({ ...TEST_USER, uid }) });
  const clients = ['ana', 'ana', 'luis'].map(token => connectClient(server.url, { auth: { token } }));
  const [first, second, remote] = clients;
  const roomId = 'ABCDEFGH';
  const snapshots: unknown[] = [];
  const departures: unknown[] = [];
  const peopleDepartures: unknown[] = [];
  remote.on('room:peers', event => snapshots.push(event));
  remote.on('room:peer-left', event => departures.push(event));
  remote.on('room:user-left', event => peopleDepartures.push(event));
  try {
    await Promise.all(clients.map(waitForConnection));
    for (const client of clients) await client.timeout(1000).emitWithAck('room:join', roomId);
    const departedId = first.id;
    expect(snapshots).toMatchObject([{ roomId, peers: [
      { peerId: first.id, uid: 'ana' }, { peerId: second.id, uid: 'ana' }, { peerId: remote.id, uid: 'luis' },
    ] }]);
    const peerLeft = new Promise<void>(resolve => remote.once('room:peer-left', () => resolve()));
    first.disconnect();
    await peerLeft;
    expect(departures).toEqual([{ roomId, peerId: departedId }]);
    expect(peopleDepartures).toEqual([]);
  } finally {
    clients.forEach(client => client.disconnect());
    await server.close();
  }
});
