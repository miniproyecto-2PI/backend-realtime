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
