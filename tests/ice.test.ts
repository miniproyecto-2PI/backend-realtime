import { expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { createIceConfig } from '../src/config/ice';

it('emite credenciales TURN temporales sin entregar el secreto', () => {
  const config = createIceConfig({
    ICE_STUN_URLS: 'stun:stun.example.test',
    ICE_TURN_URLS: 'turn:turn.example.test?transport=udp,turns:turn.example.test',
    ICE_TURN_SECRET: 'test-key',
  }, () => 1_000_000);
  const { iceServers } = config('socket1');
  const username = '4600:socket1';
  expect(iceServers).toEqual([
    { urls: ['stun:stun.example.test'] },
    { urls: ['turn:turn.example.test?transport=udp', 'turns:turn.example.test'],
      username, credential: createHmac('sha1', 'test-key').update(username).digest('base64') },
  ]);
  expect(JSON.stringify(iceServers)).not.toContain('test-key');
});

it('rechaza configuración incompleta y esquemas incorrectos', () => {
  expect(() => createIceConfig({ ICE_TURN_URLS: 'turn:turn.example.test' })).toThrow(/ICE_TURN_SECRET/);
  expect(() => createIceConfig({ ICE_STUN_URLS: 'https://stun.example.test' })).toThrow(/ICE_STUN_URLS/);
});

it('entrega las credenciales del relay sin modificarlas ni derivarlas con HMAC', () => {
  const config = createIceConfig({
    ICE_STUN_URLS: 'stun:stun.example.test:3478',
    ICE_TURN_URLS: 'turn:turn.example.test:3478?transport=udp, turn:turn.example.test:3478?transport=tcp',
    ICE_TURN_USERNAME: 'relay-demo',
    ICE_TURN_PASSWORD: ' fixture-password ',
  }, () => 1_000_000);
  const expected = {
    iceServers: [
      { urls: ['stun:stun.example.test:3478'] },
      {
        urls: ['turn:turn.example.test:3478?transport=udp', 'turn:turn.example.test:3478?transport=tcp'],
        username: 'relay-demo',
        credential: ' fixture-password ',
      },
    ],
  };
  expect(config('socket1')).toEqual(expected);
  expect(config('socket2')).toEqual(expected);
});

it('exige el par completo, una URL TURN y un solo modo de autenticación', () => {
  const ICE_TURN_URLS = 'turn:turn.example.test:3478';
  const ICE_TURN_USERNAME = 'relay-demo';
  const ICE_TURN_PASSWORD = 'fixture-password';
  expect(() => createIceConfig({ ICE_TURN_URLS, ICE_TURN_USERNAME })).toThrow(/ICE_TURN_PASSWORD/);
  expect(() => createIceConfig({ ICE_TURN_URLS, ICE_TURN_PASSWORD })).toThrow(/ICE_TURN_USERNAME/);
  expect(() => createIceConfig({ ICE_TURN_URLS, ICE_TURN_USERNAME, ICE_TURN_PASSWORD: '   ' })).toThrow(/ICE_TURN_PASSWORD/);
  expect(() => createIceConfig({ ICE_TURN_USERNAME, ICE_TURN_PASSWORD })).toThrow(/ICE_TURN_URLS/);
  expect(() => createIceConfig({ ICE_TURN_URLS, ICE_TURN_USERNAME, ICE_TURN_PASSWORD, ICE_TURN_SECRET: 'fixture-secret' }))
    .toThrow(/No combines/);
});
