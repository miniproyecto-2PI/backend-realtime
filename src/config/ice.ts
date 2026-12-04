import { createHmac } from 'node:crypto';

type IceServer = { urls: string[]; username?: string; credential?: string };
type IceConfig = { iceServers: IceServer[] };
const TURN_TTL_SECONDS = 3600;
const CACHE_MS = 55 * 60_000;
const STUN_URL = /^stuns?:[^\s/@?#]+$/i;
const TURN_URL = /^turns?:[^\s/@?#]+(?:\?transport=(?:udp|tcp))?$/i;

function urls(raw: string | undefined, pattern: RegExp, name: string): string[] {
  const values = (raw ?? '').split(',').map(value => value.trim()).filter(Boolean);
  if (values.some(value => !pattern.test(value))) throw new Error(`${name} contiene una URL ICE inválida.`);
  return values;
}

export function createIceConfig(source: NodeJS.ProcessEnv, now = Date.now) {
  const stun = urls(source.ICE_STUN_URLS, STUN_URL, 'ICE_STUN_URLS');
  const turn = urls(source.ICE_TURN_URLS, TURN_URL, 'ICE_TURN_URLS');
  const secret = source.ICE_TURN_SECRET;
  if (turn.length && !secret?.trim()) throw new Error('Falta ICE_TURN_SECRET para emitir credenciales TURN.');

  return (peerId: string): IceConfig => {
    const iceServers: IceServer[] = stun.length ? [{ urls: stun }] : [];
    if (turn.length && secret) {
      const username = `${Math.floor(now() / 1000) + TURN_TTL_SECONDS}:${peerId}`;
      iceServers.push({ urls: turn, username, credential: createHmac('sha1', secret).update(username).digest('base64') });
    }
    return { iceServers };
  };
}

function parseManagedIce(value: unknown): IceConfig {
  const entries = value && typeof value === 'object' && 'iceServers' in value ? value.iceServers : undefined;
  if (!Array.isArray(entries)) throw new Error('La respuesta TURN no incluye servidores ICE.');
  const iceServers: IceServer[] = [];
  let hasRelay = false;
  for (const entry of entries as unknown[]) {
    if (!entry || typeof entry !== 'object') continue;
    const { urls, username, credential } = entry as Record<string, unknown>;
    const list = (Array.isArray(urls) ? urls as unknown[] : [urls]).filter((url): url is string => typeof url === 'string');
    const stun = list.filter(url => STUN_URL.test(url));
    const turn = list.filter(url => TURN_URL.test(url));
    if (stun.length) iceServers.push({ urls: stun });
    if (turn.length && typeof username === 'string' && username && typeof credential === 'string' && credential) {
      iceServers.push({ urls: turn, username, credential });
      hasRelay = true;
    }
  }
  if (!hasRelay) throw new Error('La respuesta TURN no incluye un relay utilizable.');
  return { iceServers };
}

export function createIceProvider(source: NodeJS.ProcessEnv, request = fetch, now = Date.now) {
  const key = source.CLOUDFLARE_TURN_KEY_ID?.trim();
  const secret = source.CLOUDFLARE_TURN_KEY_SECRET?.trim();
  if (!key && !secret) {
    const local = createIceConfig(source, now);
    return (peerId: string) => async () => local(peerId);
  }
  if (!key || !secret) throw new Error('Configura CLOUDFLARE_TURN_KEY_ID y CLOUDFLARE_TURN_KEY_SECRET juntos.');
  if (!/^[a-zA-Z0-9_-]+$/.test(key)) throw new Error('CLOUDFLARE_TURN_KEY_ID no es válido.');
  if (source.ICE_TURN_URLS?.trim() || source.ICE_TURN_SECRET?.trim()) throw new Error('Configura un proveedor TURN a la vez.');
  const endpoint = `https://rtc.live.cloudflare.com/v1/turn/keys/${key}/credentials/generate-ice-servers`;
  const localStun = createIceConfig(source)('').iceServers;
  async function managed(): Promise<IceConfig> {
    const response = await request(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: TURN_TTL_SECONDS }),
      signal: AbortSignal.timeout(3500),
      redirect: 'error',
    });
    if (!response.ok) throw new Error('Cloudflare TURN no pudo emitir credenciales.');
    const parsed = parseManagedIce(await response.json());
    return { iceServers: [...localStun, ...parsed.iceServers] };
  }

  // Una instancia por socket: comparte solicitudes simultáneas y refresca antes del TTL.
  return (_peerId: string) => {
    let cached: Promise<IceConfig> | undefined;
    let refreshAt = 0;
    return () => {
      if (cached && (refreshAt === 0 || now() < refreshAt)) return cached;
      const requestedAt = now();
      refreshAt = 0;
      cached = managed().then(data => {
        refreshAt = requestedAt + CACHE_MS;
        return data;
      }).catch((error: unknown) => {
        cached = undefined;
        throw error;
      });
      return cached;
    };
  };
}
