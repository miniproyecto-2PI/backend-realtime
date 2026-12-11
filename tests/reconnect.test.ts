import { expect, it } from 'vitest';
import type { Socket } from 'socket.io-client';
import { connectClient, startTestServer, TEST_USER } from './helpers';

const next = (s: Socket, event: string) => new Promise<unknown>(resolve => s.once(event, resolve));
const roomId = 'DEMB3333';

const GRACE = 300;
const verifier = { verifyIdToken: async (uid: string) => ({ ...TEST_USER, uid, name: uid, picture: 'avatar-01' }) };
const quiet = (s: Socket, event: string, ms: number) => new Promise<boolean>(resolve => {
  const fail = () => resolve(false);
  s.once(event, fail);
  setTimeout(() => { s.off(event, fail); resolve(true); }, ms);
});

async function room(t: { previous?: boolean } = {}) {
  const server = await startTestServer(verifier, undefined, undefined, GRACE);
  const ids = new Map<string, string>();
  const open = (token: string) => {
    const client: Socket = connectClient(server.url, {
      autoConnect: false, reconnection: true, reconnectionDelay: 50, reconnectionDelayMax: 50,
      auth: cb => cb({ token, roomId, ...(t.previous && ids.get(token) ? { previousPeerId: ids.get(token) } : {}) }),
    });
    client.on('room:peers', () => ids.set(token, client.id!));
    return client;
  };
  const ana = open('Ana');
  const luis = open('Luis');
  const ready = next(ana, 'room:participants');
  ana.connect();
  await ready;
  const joined = next(ana, 'room:user-joined');
  const roster = next(luis, 'room:participants');
  luis.connect();
  await roster;
  await joined;
  const drop = (client: Socket) => server.io.of('/').sockets.get(client.id!)!.conn.close();
  return { server, ana, luis, drop, close: async () => { ana.disconnect(); luis.disconnect(); await server.close(); } };
}

it('TS-10: si alguien pierde la red y vuelve con previousPeerId, los demás solo cambian el peerId', async () => {
  const { server, ana, luis, drop, close } = await room({ previous: true });
  try {
    const started = next(ana, 'screen:started');
    await luis.emitWithAck('screen:start', { roomId });
    await started;
    const before = luis.id;
    const replaced = next(ana, 'room:peer-replaced');
    const peers = next(luis, 'room:peers');
    const states = next(luis, 'media:states');
    const noExit = quiet(ana, 'room:peer-left', GRACE * 2);
    const noStop = quiet(ana, 'screen:stopped', GRACE * 2);
    const noUserLeft = quiet(ana, 'room:user-left', GRACE * 2);
    drop(luis);
    expect(await replaced).toMatchObject({ roomId, previousPeerId: before, peer: { peerId: luis.id, uid: 'Luis', media: { screenEnabled: true } } });
    expect(await peers).toMatchObject({ roomId, resumedFrom: before });
    expect(await states).toMatchObject({ presenters: [{ peerId: luis.id, uid: 'Luis' }] });
    expect(await noExit).toBe(true);
    expect(await noStop).toBe(true);
    expect(await noUserLeft).toBe(true);
    expect(server.io.of('/').sockets.has(before!)).toBe(false);
  } finally {
    await close();
  }
});

it('TS-10: quien vuelve sin previousPeerId (recarga) entra como conexión nueva y la anterior sale sin esperar', async () => {
  const { ana, luis, drop, close } = await room();
  try {
    const before = luis.id;
    const noUserLeft = quiet(ana, 'room:user-left', GRACE * 2);
    const noUserJoined = quiet(ana, 'room:user-joined', GRACE * 2);
    const joined = next(ana, 'room:peer-joined');
    const left = next(ana, 'room:peer-left');
    const updated = next(ana, 'room:participant-updated');
    const t0 = Date.now();
    drop(luis);
    expect(await joined).toMatchObject({ roomId, peer: { uid: 'Luis' } });
    expect(await left).toEqual({ roomId, peerId: before });
    // Los demás no deben seguir reproduciendo la conexión muerta durante la espera.
    expect(Date.now() - t0).toBeLessThan(GRACE);
    expect(await updated).toMatchObject({ roomId, participant: { uid: 'Luis' } });
    expect(await noUserLeft).toBe(true);
    expect(await noUserJoined).toBe(true);
  } finally {
    await close();
  }
});

it('TS-10: si no vuelve a tiempo se anuncia su salida y se quita su presentación', async () => {
  const { ana, luis, drop, close } = await room();
  try {
    const started = next(ana, 'screen:started');
    await luis.emitWithAck('screen:start', { roomId });
    await started;
    const before = luis.id;
    luis.io.reconnection(false);
    const t0 = Date.now();
    const left = next(ana, 'room:peer-left');
    const stopped = next(ana, 'screen:stopped');
    const userLeft = next(ana, 'room:user-left');
    drop(luis);
    expect(await left).toEqual({ roomId, peerId: before });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(GRACE - 20);
    expect(await stopped).toMatchObject({ presenter: { peerId: before }, reason: 'left' });
    expect(await userLeft).toMatchObject({ roomId, participant: { uid: 'Luis' } });
  } finally {
    await close();
  }
});

it('TS-10: salir de la sala o cerrar la pestaña se anuncia sin esperar', async () => {
  const { ana, luis, close } = await room();
  try {
    const t0 = Date.now();
    const left = next(ana, 'room:user-left');
    luis.disconnect();
    expect(await left).toMatchObject({ participant: { uid: 'Luis' } });
    expect(Date.now() - t0).toBeLessThan(GRACE);
  } finally {
    await close();
  }
});

it('TS-10: no se puede reemplazar la conexión de otra persona', async () => {
  const { server, ana, luis, close } = await room();
  try {
    const intruder = connectClient(server.url, { auth: { token: 'Eva', roomId, previousPeerId: ana.id } });
    const joined = next(luis, 'room:peer-joined');
    const noReplace = quiet(luis, 'room:peer-replaced', GRACE);
    expect(await joined).toMatchObject({ peer: { uid: 'Eva' } });
    expect(await noReplace).toBe(true);
    expect(server.io.of('/').sockets.has(ana.id!)).toBe(true);
    intruder.disconnect();
  } finally {
    await close();
  }
});

it('avisa si la sala solicitada en el handshake ya no existe', async () => {
  const server = await startTestServer();
  const client = connectClient(server.url, { autoConnect: false, auth: { token: 'token-valido', roomId: 'ZZZZZZZZ' } });
  try {
    const deleted = next(client, 'room:deleted');
    client.connect();
    expect(await deleted).toEqual({ roomId: 'ZZZZZZZZ' });
    expect(await server.io.in('room:ZZZZZZZZ').fetchSockets()).toHaveLength(0);
  } finally {
    client.disconnect();
    await server.close();
  }
});

it('TS-10: si la conexión anterior sigue medio abierta, la nueva la reemplaza sin anunciar salida', async () => {
  const { server, ana, luis, close } = await room();
  try {
    luis.io.reconnection(false);
    const before = luis.id!;
    const replaced = next(ana, 'room:peer-replaced');
    const noExit = quiet(ana, 'room:peer-left', GRACE * 2);
    const noUserLeft = quiet(ana, 'room:user-left', GRACE * 2);
    const again = connectClient(server.url, { auth: { token: 'Luis', roomId, previousPeerId: before } });
    expect(await replaced).toMatchObject({ previousPeerId: before, peer: { uid: 'Luis' } });
    expect(server.io.of('/').sockets.has(before)).toBe(false);
    expect(await noExit).toBe(true);
    expect(await noUserLeft).toBe(true);
    again.disconnect();
  } finally {
    await close();
  }
});

it('TS-10: el FrontEnd reanuda con room:join { roomId, previousPeerId } después de reconectar', async () => {
  const server = await startTestServer(verifier, undefined, undefined, GRACE);
  const ana = connectClient(server.url, { auth: { token: 'Ana', roomId } });
  let last: string | undefined;
  const luis = connectClient(server.url, { autoConnect: false, reconnection: true, reconnectionDelay: 50, reconnectionDelayMax: 50, auth: { token: 'Luis' } });
  luis.on('connect', () => {
    const previousPeerId = last && last !== luis.id ? last : undefined;
    luis.emit('room:join', { roomId, ...(previousPeerId ? { previousPeerId } : {}) }, (ack: { ok: boolean }) => {
      if (ack.ok) last = luis.id;
    });
  });
  try {
    await next(ana, 'room:participants');
    const joined = next(ana, 'room:peer-joined');
    luis.connect();
    await joined;
    await new Promise(resolve => setTimeout(resolve, 30));
    const before = luis.id;
    const replaced = next(ana, 'room:peer-replaced');
    const peers = next(luis, 'room:peers');
    server.io.of('/').sockets.get(luis.id!)!.conn.close();
    expect(await replaced).toMatchObject({ previousPeerId: before, peer: { uid: 'Luis' } });
    expect(await peers).toMatchObject({ resumedFrom: before });
  } finally {
    ana.disconnect();
    luis.disconnect();
    await server.close();
  }
});
