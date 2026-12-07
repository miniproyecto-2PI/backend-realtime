// TS-10: reportes del navegador sobre cada conexión entre pares, para dejarlos en los logs.

export const CONNECTION_STATES = ['connecting', 'connected', 'disconnected', 'failed', 'closed'] as const;
export const CANDIDATE_TYPES = ['host', 'srflx', 'prflx', 'relay'] as const;

export interface ConnectionReport {
  peerId: string;
  state: typeof CONNECTION_STATES[number];
  candidateType?: typeof CANDIDATE_TYPES[number];
  restarts?: number;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/** Solo valores de listas cerradas: nada del cliente llega al log sin validar. */
export function parseConnectionReport(value: unknown): ConnectionReport | undefined {
  const body = record(value);
  if (!body) return;
  const { peerId, state, candidateType, restarts } = body;
  if (typeof peerId !== 'string' || !/^[\w-]{1,128}$/.test(peerId)) return;
  if (!CONNECTION_STATES.includes(state as ConnectionReport['state'])) return;
  if (candidateType !== undefined && !CANDIDATE_TYPES.includes(candidateType as NonNullable<ConnectionReport['candidateType']>)) return;
  if (restarts !== undefined && (!Number.isInteger(restarts) || (restarts as number) < 0 || (restarts as number) > 100)) return;
  return {
    peerId,
    state: state as ConnectionReport['state'],
    ...(candidateType ? { candidateType: candidateType as ConnectionReport['candidateType'] } : {}),
    ...(restarts !== undefined ? { restarts: restarts as number } : {}),
  };
}

/** Ventana fija por socket: evita que un cliente con fallas en bucle inunde los logs. */
export function createReportLimiter(limit = 30, windowMs = 60_000, now = Date.now) {
  let start = now();
  let count = 0;
  return () => {
    if (now() - start >= windowMs) {
      start = now();
      count = 0;
    }
    count += 1;
    return count <= limit;
  };
}
