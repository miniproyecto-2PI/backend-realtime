import { expect, it } from 'vitest';
import { connectClient, startTestServer, TEST_USER, waitForConnection } from './helpers';

type Client = ReturnType<typeof connectClient>;
const roomId = 'ABCDEFGH';
const next = (client: Client, event: string) => new Promise<unknown>(resolve => client.once(event, resolve));
const emit = (client: Client, event: string, body: unknown) => client.timeout(1000).emitWithAck(event, body);
const presenterOf = (client: Client, uid: string) => ({ peerId: client.id, uid, name: uid, startedAt: expect.any(String) });

async function room(names: string[], watch?: (deleted: (name: string | null) => void) => void) {
  const server = await startTestServer(
    { verifyIdToken: async uid => ({ ...TEST_USER, uid, name: uid }) },
    (_id, changed) => { watch?.(changed); return () => {}; },
  );
  const clients = names.map(token => connectClient(server.url, { auth: { token } }));
  await Promise.all(clients.map(waitForConnection));
  return { server, clients, close: async () => { clients.forEach(c => c.disconnect()); await server.close(); } };
}

it('US-14: difunde screen:started y screen:stopped a la sala al iniciar y detener desde la aplicación', async () => {
  const { clients: [ana, luis, sol], close } = await room(['Ana', 'Luis', 'Sol']);
  const events: unknown[] = [];
  const outsider: unknown[] = [];
  for (const event of ['screen:started', 'screen:stopped']) {
    luis.on(event, body => events.push([event, body]));
    sol.on(event, body => outsider.push(body));
  }
  try {
    await emit(ana, 'room:join', { roomId });
    await emit(luis, 'room:join', { roomId });
    await emit(sol, 'room:join', { roomId: '23456789' });
    await emit(ana, 'room:media-state', { roomId, media: { micEnabled: true, cameraEnabled: true } });

    const started = await emit(ana, 'screen:start', { roomId });
    expect(started).toEqual({ ok: true, data: { roomId, presenting: true, presenter: presenterOf(ana, 'Ana'), presenters: [presenterOf(ana, 'Ana')] } });
    // La cámara conserva su estado para restaurarla al terminar.
    expect(await emit(ana, 'screen:start', { roomId })).toMatchObject({ ok: true, data: { presenting: true } });
    expect(await emit(ana, 'screen:stop', { roomId })).toEqual({ ok: true, data: { roomId, presenting: false, presenter: null, presenters: [] } });
    expect(await emit(ana, 'screen:stop', { roomId })).toMatchObject({ ok: true, data: { presenting: false } });
    await Promise.all([luis, sol].map(client => client.timeout(1000).emitWithAck('ping')));

    expect(events).toEqual([
      ['screen:started', { roomId, presenter: presenterOf(ana, 'Ana') }],
      ['screen:stopped', { roomId, presenter: presenterOf(ana, 'Ana'), reason: 'stopped' }],
    ]);
    expect(outsider).toEqual([]);
  } finally {
    await close();
  }
});

it('US-14: el estado de medios con screenEnabled equivale a iniciar o detener (botón del navegador)', async () => {
  const { clients: [ana, luis], close } = await room(['Ana', 'Luis']);
  try {
    for (const client of [ana, luis]) await emit(client, 'room:join', { roomId });
    const started = next(luis, 'screen:started');
    const media = next(luis, 'media:state-changed');
    await emit(ana, 'media:state-changed', { roomId, media: { micEnabled: false, cameraEnabled: true, screenEnabled: true } });
    expect(await media).toMatchObject({ peerId: ana.id, media: { cameraEnabled: true, screenEnabled: true } });
    expect(await started).toMatchObject({ presenter: { peerId: ana.id } });
    const stopped = next(luis, 'screen:stopped');
    await emit(ana, 'media:state-changed', { roomId, media: { micEnabled: false, cameraEnabled: true } });
    expect(await stopped).toMatchObject({ presenter: { peerId: ana.id }, reason: 'stopped' });
  } finally {
    await close();
  }
});

it('US-14: varias personas presentan a la vez y al detener una solo se quita su peerId', async () => {
  const { clients: [ana, luis, paz], close } = await room(['Ana', 'Luis', 'Paz']);
  const seen: unknown[] = [];
  for (const event of ['screen:started', 'screen:stopped']) paz.on(event, body => seen.push([event, body]));
  try {
    for (const client of [ana, luis, paz]) await emit(client, 'room:join', { roomId });
    await emit(ana, 'screen:start', { roomId });
    const second = await emit(luis, 'screen:start', { roomId });
    expect(second).toEqual({ ok: true, data: {
      roomId, presenting: true, presenter: presenterOf(luis, 'Luis'),
      presenters: [presenterOf(ana, 'Ana'), presenterOf(luis, 'Luis')],
    } });
    // Por estado de medios también se suma sin rechazo.
    expect(await emit(paz, 'room:media-state', { roomId, media: { micEnabled: true, cameraEnabled: false, screenEnabled: true } }))
      .toMatchObject({ ok: true, data: { updated: true } });
    // Quien presenta puede prender la cámara sin perder su presentación.
    expect(await emit(ana, 'media:state-changed', { roomId, media: { micEnabled: false, cameraEnabled: true, screenEnabled: true } }))
      .toMatchObject({ ok: true, data: { media: { cameraEnabled: true, screenEnabled: true } } });

    expect(await emit(ana, 'screen:stop', { roomId })).toEqual({ ok: true, data: {
      roomId, presenting: false, presenter: presenterOf(luis, 'Luis'),
      presenters: [presenterOf(luis, 'Luis'), presenterOf(paz, 'Paz')],
    } });
    await paz.timeout(1000).emitWithAck('ping');
    expect(seen).toEqual([
      ['screen:started', { roomId, presenter: presenterOf(ana, 'Ana') }],
      ['screen:started', { roomId, presenter: presenterOf(luis, 'Luis') }],
      ['screen:started', { roomId, presenter: presenterOf(paz, 'Paz') }],
      ['screen:stopped', { roomId, presenter: presenterOf(ana, 'Ana'), reason: 'stopped' }],
    ]);

    // Si un presentador se desconecta, los demás siguen presentando.
    const left = next(paz, 'screen:stopped');
    const luisPresenter = presenterOf(luis, 'Luis');
    luis.disconnect();
    expect(await left).toEqual({ roomId, presenter: luisPresenter, reason: 'left' });
    // Quien vuelve a entrar recibe solo a quienes siguen presentando.
    await emit(ana, 'room:join', { roomId: '23456789' });
    const back = next(ana, 'media:states');
    await emit(ana, 'room:join', { roomId });
    expect(await back).toMatchObject({ presenter: presenterOf(paz, 'Paz'), presenters: [presenterOf(paz, 'Paz')] });
    expect(await emit(paz, 'screen:start', { roomId: 'malo' })).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
  } finally {
    await close();
  }
});

it('US-14: quien llega tarde ve al presentador en media:states', async () => {
  const { clients: [ana, sol], close } = await room(['Ana', 'Sol']);
  try {
    await emit(ana, 'room:join', { roomId });
    await emit(ana, 'screen:start', { roomId });
    const snapshot = next(sol, 'media:states');
    await emit(sol, 'room:join', { roomId });
    expect(await snapshot).toMatchObject({
      presenter: presenterOf(ana, 'Ana'),
      presenters: [presenterOf(ana, 'Ana')],
      states: [{ peerId: ana.id, media: { screenEnabled: true } }, { peerId: sol.id }],
    });
  } finally {
    await close();
  }
});

it('US-14: libera la presentación si el presentador sale, cambia de sala o se desconecta', async () => {
  const { clients: [ana, luis, paz], close } = await room(['Ana', 'Luis', 'Paz']);
  try {
    for (const client of [luis, paz]) await emit(client, 'room:join', { roomId });
    const exits = [
      () => emit(ana, 'room:leave', { roomId }),
      () => emit(ana, 'room:join', { roomId: '23456789' }),
      async () => { ana.disconnect(); },
    ];
    for (const exit of exits) {
      await emit(ana, 'room:join', { roomId });
      expect(await emit(ana, 'screen:start', { roomId })).toMatchObject({ ok: true, data: { presenting: true } });
      const presenter = presenterOf(ana, 'Ana');
      const stopped = next(luis, 'screen:stopped');
      await exit();
      expect(await stopped).toEqual({ roomId, presenter, reason: 'left' });
      // El lugar queda libre para otra persona.
      expect(await emit(paz, 'screen:start', { roomId })).toMatchObject({ ok: true, data: { presenting: true } });
      await emit(paz, 'screen:stop', { roomId });
    }
  } finally {
    await close();
  }
});

it('US-14: al eliminar la sala no queda un presentador colgado', async () => {
  let remove: (name: string | null) => void = () => {};
  const { clients: [ana, luis], close } = await room(['Ana', 'Luis'], changed => { remove = changed; });
  try {
    await emit(ana, 'room:join', { roomId });
    await emit(ana, 'screen:start', { roomId });
    const deleted = next(ana, 'room:deleted');
    remove(null);
    await deleted;
    const snapshot = next(luis, 'media:states');
    await emit(luis, 'room:join', { roomId });
    expect(await snapshot).toMatchObject({ presenter: null, presenters: [] });
  } finally {
    await close();
  }
});
