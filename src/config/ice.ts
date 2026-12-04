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
  const secret = source.ICE_TURN_SECRET?.trim() ? source.ICE_TURN_SECRET : undefined;
  const username = source.ICE_TURN_USERNAME?.trim();
  const password = source.ICE_TURN_PASSWORD?.trim() ? source.ICE_TURN_PASSWORD : undefined;

  if (secret && (username || password)) {
    throw new Error('No combines ICE_TURN_SECRET con ICE_TURN_USERNAME o ICE_TURN_PASSWORD.');
  }
  if (username && !password) throw new Error('Falta ICE_TURN_PASSWORD para autenticar TURN.');
  if (password && !username) throw new Error('Falta ICE_TURN_USERNAME para autenticar TURN.');
  const fixed = username && password ? { username, credential: password } : undefined;
  if (fixed && !turn.length) throw new Error('Falta ICE_TURN_URLS para las credenciales TURN configuradas.');
  if (turn.length && !secret && !fixed) {
    throw new Error('Configura ICE_TURN_SECRET o el par ICE_TURN_USERNAME e ICE_TURN_PASSWORD.');
  }

  return (peerId: string): { iceServers: IceServer[] } => {
    const iceServers: IceServer[] = stun.length ? [{ urls: stun }] : [];
    if (fixed) {
      iceServers.push({ urls: turn, ...fixed });
    } else if (turn.length && secret) {
      const username = `${Math.floor(now() / 1000) + 3600}:${peerId}`;
      iceServers.push({ urls: turn, username, credential: createHmac('sha1', secret).update(username).digest('base64') });
    }
    return { iceServers };
  };
}

/** Resumen sin secretos para el log de arranque (TS-10): ayuda a diagnosticar llamadas que no conectan. */
export function describeIce(source: NodeJS.ProcessEnv): { message: string; relay: boolean } {
  const count = (raw: string | undefined) => (raw ?? '').split(',').filter(value => value.trim()).length;
  const stun = count(source.ICE_STUN_URLS);
  const turn = count(source.ICE_TURN_URLS);
  const mode = !turn ? 'sin TURN: las llamadas entre redes restrictivas pueden fallar'
    : source.ICE_TURN_SECRET?.trim() ? 'credenciales temporales (coturn)' : 'credencial fija';
  return { message: `[ICE] STUN: ${stun} URL(s) · TURN: ${turn} URL(s) · ${mode}`, relay: turn > 0 };
}
