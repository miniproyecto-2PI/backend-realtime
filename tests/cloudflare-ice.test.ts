import { expect, it, vi } from 'vitest';
import { createIceProvider } from '../src/config/ice';

const source = { CLOUDFLARE_TURN_KEY_ID: 'aabbcc', CLOUDFLARE_TURN_KEY_SECRET: 'not-a-real-secret' };

it('solicita credenciales temporales por socket y no devuelve el secreto del proveedor', async () => {
  const iceServers = [
    { urls: ['stun:stun.cloudflare.com:3478'] },
    { urls: ['turns:turn.cloudflare.com:443?transport=tcp'], username: 'ephemeral', credential: 'temporary' },
  ];
  const request = vi.fn(async () => Response.json({ iceServers, secret: source.CLOUDFLARE_TURN_KEY_SECRET }, { status: 201 }));
  let now = 0;
  const provider = createIceProvider(source, request, () => now);
  const first = provider('socket1');
  expect(await Promise.all([first(), first()])).toEqual([{ iceServers }, { iceServers }]);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenLastCalledWith(
    'https://rtc.live.cloudflare.com/v1/turn/keys/aabbcc/credentials/generate-ice-servers',
    expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ Authorization: 'Bearer not-a-real-secret' }),
      body: '{"ttl":3600}',
    })
  );
  await provider('socket2')();
  now = 56 * 60_000;
  await first();
  expect(request).toHaveBeenCalledTimes(3);
});

it('un error del proveedor no revela su respuesta ni queda guardado en caché', async () => {
  const request = vi.fn(async () => Response.json({ secret: source.CLOUDFLARE_TURN_KEY_SECRET }, { status: 401 }));
  const resolve = createIceProvider(source, request)('socket1');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await expect(resolve()).rejects.toThrow(/^Cloudflare TURN no pudo emitir credenciales\.$/);
  }
  expect(request).toHaveBeenCalledTimes(2);
});

it('no acepta un resultado sin opciones de relay ni configuración incompleta', async () => {
  const request = vi.fn(async () => Response.json({ iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }] }));
  await expect(createIceProvider(source, request)('socket1')()).rejects.toThrow(/relay/);
  expect(() => createIceProvider({ CLOUDFLARE_TURN_KEY_ID: 'aabbcc' })).toThrow(/CLOUDFLARE_TURN_KEY_SECRET/);
  expect(() => createIceProvider({ ...source, ICE_TURN_URLS: 'turn:coturn.example.test' })).toThrow(/un proveedor TURN/);
});
