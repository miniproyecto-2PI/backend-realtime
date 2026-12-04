import { describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { createIceConfig, DEFAULT_STUN_URLS, summarizeIce } from '../src/config/ice';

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
  expect(config.summary).toEqual({ stunServers: 1, turn: 'temporal' });
});

it('rechaza configuración incompleta y esquemas incorrectos', () => {
  expect(() => createIceConfig({ ICE_TURN_URLS: 'turn:turn.example.test' })).toThrow(/ICE_TURN_SECRET/);
  expect(() => createIceConfig({ ICE_STUN_URLS: 'https://stun.example.test' })).toThrow(/ICE_STUN_URLS/);
});

describe('servidores ICE entre redes distintas', () => {
  it('sin variables entrega STUN público en lugar de una lista vacía', () => {
    const config = createIceConfig({});
    expect(config('socket1')).toEqual({ iceServers: [{ urls: DEFAULT_STUN_URLS.split(',') }] });
    expect(config.summary).toEqual({ stunServers: 2, turn: 'ninguno' });
  });

  it('variables vacías (como en .env.example) también usan el STUN por defecto', () => {
    const config = createIceConfig({ ICE_STUN_URLS: ' ', ICE_TURN_URLS: '', ICE_TURN_SECRET: '' });
    expect(config('socket1').iceServers).toEqual([{ urls: DEFAULT_STUN_URLS.split(',') }]);
  });

  it('acepta STUN_SERVER_URL, el nombre que documentaba el README', () => {
    const config = createIceConfig({ STUN_SERVER_URL: 'stun:stun.example.test:3478' });
    expect(config('socket1').iceServers).toEqual([{ urls: ['stun:stun.example.test:3478'] }]);
  });

  it('entrega usuario y contraseña fijos de un proveedor como ExpressTURN', () => {
    const config = createIceConfig({
      ICE_TURN_URLS: 'turn:relay.example.test:3478,turns:relay.example.test:443?transport=tcp',
      ICE_TURN_USERNAME: 'cuenta-equipo',
      ICE_TURN_CREDENTIAL: 'clave-equipo',
    });
    expect(config('socket1').iceServers).toEqual([
      { urls: DEFAULT_STUN_URLS.split(',') },
      { urls: ['turn:relay.example.test:3478', 'turns:relay.example.test:443?transport=tcp'],
        username: 'cuenta-equipo', credential: 'clave-equipo' },
    ]);
    expect(config.summary).toEqual({ stunServers: 2, turn: 'estatico' });
  });

  it('rechaza mezclar modos TURN o dejar credenciales a medias', () => {
    const turn = { ICE_TURN_URLS: 'turn:relay.example.test' };
    expect(() => createIceConfig({ ...turn, ICE_TURN_SECRET: 's', ICE_TURN_USERNAME: 'u', ICE_TURN_CREDENTIAL: 'c' }))
      .toThrow(/no ambos/);
    expect(() => createIceConfig({ ...turn, ICE_TURN_USERNAME: 'u' })).toThrow(/juntos/);
    expect(() => createIceConfig({ ICE_TURN_USERNAME: 'u', ICE_TURN_CREDENTIAL: 'c' })).toThrow(/ICE_TURN_URLS/);
  });

  it('el resumen para /health no expone URLs ni credenciales', () => {
    const summary = summarizeIce({
      ICE_TURN_URLS: 'turn:relay.example.test', ICE_TURN_USERNAME: 'cuenta-equipo', ICE_TURN_CREDENTIAL: 'clave-equipo',
    });
    expect(summary).toEqual({ stunServers: 2, turn: 'estatico' });
    expect(JSON.stringify(summary)).not.toMatch(/relay|cuenta|clave/);
    expect(summarizeIce({ ICE_TURN_URLS: 'turn:relay.example.test' })).toEqual({ stunServers: 0, turn: 'invalido' });
  });
});
