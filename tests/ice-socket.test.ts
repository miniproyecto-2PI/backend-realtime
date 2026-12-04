import { afterEach, expect, it, vi } from 'vitest';
import { connectClient, startTestServer, VALID_TOKEN, waitForConnection } from './helpers';

afterEach(() => vi.unstubAllEnvs());

it('entrega el relay con usuario y contraseña solo después de ingresar y deja de entregarlo tras salir', async () => {
  const relay = 'turn:turn.example.test:3478?transport=tcp';
  vi.stubEnv('ICE_STUN_URLS', '');
  vi.stubEnv('ICE_TURN_URLS', relay);
  vi.stubEnv('ICE_TURN_SECRET', '');
  vi.stubEnv('ICE_TURN_USERNAME', 'relay-demo');
  vi.stubEnv('ICE_TURN_PASSWORD', 'fixture-password');

  const server = await startTestServer();
  const client = connectClient(server.url, { auth: { token: VALID_TOKEN } });
  const roomId = 'ABCDEFGH';
  const emit = (event: string) => client.timeout(1500).emitWithAck(event, { roomId });
  try {
    expect(await waitForConnection(client)).toMatchObject({ connected: true });
    expect(await emit('webrtc:config')).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(await emit('room:join')).toMatchObject({ ok: true });
    expect(await emit('webrtc:config')).toEqual({
      ok: true,
      data: { iceServers: [{ urls: [relay], username: 'relay-demo', credential: 'fixture-password' }] },
    });
    expect(await emit('room:leave')).toMatchObject({ ok: true, data: { left: true } });
    expect(await emit('webrtc:config')).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
  } finally {
    client.disconnect();
    await server.close();
  }
});
