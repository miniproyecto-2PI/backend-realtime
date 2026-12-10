import { expect, it } from 'vitest';
import { connectClient, startTestServer, TEST_USER, waitForConnection } from './helpers';

type Client = ReturnType<typeof connectClient>;
const roomId = 'ABCDEFGH';
const next = (client: Client, event: string) => new Promise<unknown>(resolve => client.once(event, resolve));
const emit = (client: Client, event: string, body: unknown) => client.timeout(1000).emitWithAck(event, body);

it('US-13: quien llega tarde recibe el estado mixto de cada participante con media:states', async () => {
  const server = await startTestServer({ verifyIdToken: async uid => ({ ...TEST_USER, uid, name: uid }) });
  const clients = ['Ana', 'Luis', 'Paz', 'Sol'].map(token => connectClient(server.url, { auth: { token } }));
  const [ana, luis, paz, sol] = clients;
  try {
    await Promise.all(clients.map(waitForConnection));
    for (const client of [ana, luis, paz]) await emit(client, 'room:join', { roomId });
    await emit(ana, 'room:media-state', { roomId, media: { micEnabled: false, cameraEnabled: true } });
    await emit(luis, 'media:state-changed', { roomId, media: { micEnabled: true, cameraEnabled: false } });

    const snapshot = next(sol, 'media:states');
    await emit(sol, 'room:join', { roomId });
    expect(await snapshot).toEqual({ roomId, states: [
      { peerId: ana.id, uid: 'Ana', media: { micEnabled: false, cameraEnabled: true } },
      { peerId: luis.id, uid: 'Luis', media: { micEnabled: true, cameraEnabled: false } },
      { peerId: paz.id, uid: 'Paz', media: { micEnabled: false, cameraEnabled: false } },
      { peerId: sol.id, uid: 'Sol', media: { micEnabled: false, cameraEnabled: false } },
    ], presenter: null, presenters: [] });
  } finally {
    clients.forEach(client => client.disconnect());
    await server.close();
  }
});

it('US-13: difunde media:state-changed a toda la sala y solo cuando el estado cambia', async () => {
  const server = await startTestServer({ verifyIdToken: async uid => ({ ...TEST_USER, uid, name: uid }) });
  const clients = ['Ana', 'Luis', 'Sol'].map(token => connectClient(server.url, { auth: { token } }));
  const [ana, luis, outsider] = clients;
  const seen: unknown[][] = [[], [], []];
  clients.forEach((client, i) => client.on('media:state-changed', event => seen[i].push(event)));
  try {
    await Promise.all(clients.map(waitForConnection));
    await emit(ana, 'room:join', { roomId });
    await emit(luis, 'room:join', { roomId });
    await emit(outsider, 'room:join', { roomId: '23456789' });

    const muted = { micEnabled: false, cameraEnabled: true };
    expect(await emit(ana, 'media:state-changed', { roomId, media: muted })).toEqual({ ok: true, data: { updated: true, media: muted } });
    expect(await emit(ana, 'media:state-changed', { roomId, media: muted })).toEqual({ ok: true, data: { updated: false, media: muted } });
    expect(await emit(ana, 'media:state-changed', { roomId, media: { micEnabled: 1, cameraEnabled: true } }))
      .toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    expect(await emit(outsider, 'media:state-changed', { roomId, media: muted }))
      .toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    await Promise.all(clients.map(client => client.timeout(1000).emitWithAck('ping')));

    const change = { roomId, peerId: ana.id, uid: 'Ana', media: muted };
    expect(seen).toEqual([[change], [change], []]);
  } finally {
    clients.forEach(client => client.disconnect());
    await server.close();
  }
});

it('US-13: alterna micrófono y cámara 10 veces sin perder la conexión ni el orden', async () => {
  const server = await startTestServer({ verifyIdToken: async uid => ({ ...TEST_USER, uid, name: uid }) });
  const clients = ['Ana', 'Luis'].map(token => connectClient(server.url, { auth: { token } }));
  const [ana, luis] = clients;
  const received: unknown[] = [];
  luis.on('media:state-changed', event => received.push((event as { media: unknown }).media));
  try {
    await Promise.all(clients.map(waitForConnection));
    for (const client of clients) await emit(client, 'room:join', { roomId });
    const sent = Array.from({ length: 10 }, (_, i) => ({ micEnabled: i % 2 === 0, cameraEnabled: i % 4 < 2 }));
    await Promise.all(sent.map(media => emit(ana, 'room:media-state', { roomId, media })));
    await luis.timeout(1000).emitWithAck('ping');
    expect(received).toEqual(sent);
    expect(ana.connected && luis.connected).toBe(true);
  } finally {
    clients.forEach(client => client.disconnect());
    await server.close();
  }
});

it('US-13: limpia el estado al salir; al volver arranca apagado', async () => {
  const server = await startTestServer({ verifyIdToken: async uid => ({ ...TEST_USER, uid, name: uid }) });
  const clients = ['Ana', 'Luis'].map(token => connectClient(server.url, { auth: { token } }));
  const [ana, luis] = clients;
  try {
    await Promise.all(clients.map(waitForConnection));
    for (const client of clients) await emit(client, 'room:join', { roomId });
    await emit(ana, 'room:media-state', { roomId, media: { micEnabled: true, cameraEnabled: true } });
    await emit(ana, 'room:leave', { roomId });
    const snapshot = next(luis, 'media:states');
    await emit(ana, 'room:join', { roomId });
    await emit(luis, 'room:join', { roomId });
    expect(await snapshot).toMatchObject({ states: expect.arrayContaining([
      { peerId: ana.id, uid: 'Ana', media: { micEnabled: false, cameraEnabled: false } },
    ]) });
  } finally {
    clients.forEach(client => client.disconnect());
    await server.close();
  }
});
