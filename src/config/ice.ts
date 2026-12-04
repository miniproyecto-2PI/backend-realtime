import { createHmac } from 'node:crypto';

type IceServer = { urls: string[]; username?: string; credential?: string };
export type IceSummary = { stunServers: number; turn: 'ninguno' | 'estatico' | 'temporal' | 'invalido' };

// Sin STUN el navegador solo publica candidatos locales (mDNS) y dos redes distintas nunca se conectan.
export const DEFAULT_STUN_URLS = 'stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302';

const text = (value: string | undefined) => value?.trim() || undefined;

function urls(raw: string | undefined, pattern: RegExp, name: string): string[] {
  const values = (raw ?? '').split(',').map(value => value.trim()).filter(Boolean);
  if (values.some(value => !pattern.test(value))) throw new Error(`${name} contiene una URL ICE inválida.`);
  return values;
}

export function createIceConfig(source: NodeJS.ProcessEnv, now = Date.now) {
  // STUN_SERVER_URL es el nombre que documentaba el README del Sprint 1; se acepta para no perder esa configuración.
  const stun = urls(text(source.ICE_STUN_URLS) ?? text(source.STUN_SERVER_URL) ?? DEFAULT_STUN_URLS,
    /^stuns?:[^\s/@?#]+$/i, 'ICE_STUN_URLS');
  const turn = urls(source.ICE_TURN_URLS, /^turns?:[^\s/@?#]+(?:\?transport=(?:udp|tcp))?$/i, 'ICE_TURN_URLS');
  const secret = text(source.ICE_TURN_SECRET);
  const username = text(source.ICE_TURN_USERNAME);
  const credential = text(source.ICE_TURN_CREDENTIAL);

  if (secret && (username || credential)) {
    throw new Error('Usa ICE_TURN_SECRET o ICE_TURN_USERNAME/ICE_TURN_CREDENTIAL, no ambos.');
  }
  if (Boolean(username) !== Boolean(credential)) {
    throw new Error('ICE_TURN_USERNAME e ICE_TURN_CREDENTIAL se configuran juntos.');
  }
  if (!turn.length && (secret || username)) throw new Error('Falta ICE_TURN_URLS para usar las credenciales TURN.');
  if (turn.length && !secret && !username) {
    throw new Error('Falta ICE_TURN_SECRET (coturn) o ICE_TURN_USERNAME/ICE_TURN_CREDENTIAL (proveedor con usuario fijo).');
  }

  const summary: IceSummary = {
    stunServers: stun.length,
    turn: !turn.length ? 'ninguno' : secret ? 'temporal' : 'estatico',
  };

  const forPeer = (peerId: string): { iceServers: IceServer[] } => {
    const iceServers: IceServer[] = stun.length ? [{ urls: stun }] : [];
    if (turn.length && secret) {
      // coturn con use-auth-secret: credencial temporal de una hora, nunca el secreto.
      const user = `${Math.floor(now() / 1000) + 3600}:${peerId}`;
      iceServers.push({ urls: turn, username: user, credential: createHmac('sha1', secret).update(user).digest('base64') });
    } else if (turn.length && username && credential) {
      // Proveedores como ExpressTURN entregan un usuario y contraseña fijos por cuenta.
      iceServers.push({ urls: turn, username, credential });
    }
    return { iceServers };
  };
  return Object.assign(forPeer, { summary });
}

/** Resumen sin credenciales para /health y los logs de arranque. */
export function summarizeIce(source: NodeJS.ProcessEnv): IceSummary {
  try {
    return createIceConfig(source).summary;
  } catch {
    return { stunServers: 0, turn: 'invalido' };
  }
}
