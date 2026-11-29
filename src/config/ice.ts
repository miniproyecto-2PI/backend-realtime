import { createHmac } from 'node:crypto';

type IceServer = { urls: string[]; username?: string; credential?: string };

function urls(raw: string | undefined, pattern: RegExp, name: string): string[] {
  const values = (raw ?? '').split(',').map(value => value.trim()).filter(Boolean);
  if (values.some(value => !pattern.test(value))) throw new Error(`${name} contiene una URL ICE inválida.`);
  return values;
}

export function createIceConfig(source: NodeJS.ProcessEnv, now = Date.now) {
  const stun = urls(source.ICE_STUN_URLS, /^stuns?:[^\s/@?#]+$/i, 'ICE_STUN_URLS');
  const turn = urls(source.ICE_TURN_URLS, /^turns?:[^\s/@?#]+(?:\?transport=(?:udp|tcp))?$/i, 'ICE_TURN_URLS');
  const secret = source.ICE_TURN_SECRET;
  if (turn.length && !secret?.trim()) throw new Error('Falta ICE_TURN_SECRET para emitir credenciales TURN.');

  return (peerId: string): { iceServers: IceServer[] } => {
    const iceServers: IceServer[] = stun.length ? [{ urls: stun }] : [];
    if (turn.length && secret) {
      const username = `${Math.floor(now() / 1000) + 3600}:${peerId}`;
      iceServers.push({ urls: turn, username, credential: createHmac('sha1', secret).update(username).digest('base64') });
    }
    return { iceServers };
  };
}
