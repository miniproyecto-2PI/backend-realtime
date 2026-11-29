import { expect, it } from 'vitest';
import { connectClient, startTestServer, TEST_USER, waitForConnection } from './helpers';

it('publica medios con el perfil auténtico y recalcula el estado al cerrar una pestaña', async () => {
  const server = await startTestServer({ verifyIdToken: async uid => ({ ...TEST_USER, uid, name: uid }) });
  const clients = ['Ana', 'Ana', 'Luis', 'Sol'].map(token => connectClient(server.url, { auth: { token } }));
  const [first, second, observer, outsider] = clients;
  const roomId = 'ABCDEFGH';
  const bothOff = { micEnabled: false, cameraEnabled: false };
  const camera = { micEnabled: false, cameraEnabled: true };
  const changes: unknown[] = [];
  outsider.on('room:participant-updated', event => changes.push(event));
  const next = (client: typeof first, event: string) => new Promise<unknown>(resolve => client.once(event, resolve));
  const emit = (client: typeof first, event: string, body: unknown) => client.timeout(1000).emitWithAck(event, body);
  try {
    await Promise.all(clients.map(waitForConnection));
    await emit(first, 'room:join', roomId);
    await emit(second, 'room:join', roomId);
    await emit(outsider, 'room:join', '23456789');
    expect(await emit(outsider, 'room:media-state', { roomId, media: camera })).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(await emit(first, 'room:media-state', { roomId, media: { ...camera, micEnabled: 'no' } }))
      .toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    expect(await emit(first, 'room:media-state', { roomId, media: camera, uid: 'Suplantado' })).toMatchObject({ ok: true });
    const snapshot = next(observer, 'room:participants');
    await emit(observer, 'room:join', roomId);
    expect(await snapshot).toMatchObject({ participants: [
      { uid: 'Ana', name: 'Ana', avatar: null, media: camera }, { uid: 'Luis', media: bothOff },
    ] });
    const updated = next(observer, 'room:participant-updated');
    first.disconnect();
    expect(await updated).toEqual({ roomId, participant: { uid: 'Ana', name: 'Ana', avatar: null, media: bothOff } });
    const left = next(observer, 'room:user-left');
    second.disconnect();
    expect(await left).toMatchObject({ participant: { name: 'Ana' } });
    await outsider.timeout(1000).emitWithAck('ping');
    expect(changes).toEqual([]);
  } finally {
    clients.forEach(client => client.disconnect());
    await server.close();
  }
});
