// TS-10: sesión simulada de varias personas que alternan micrófono, cámara y pantalla.
// Comprueba la parte del servidor de tiempo real (señalización y estados); el video
// real entre navegadores se verifica con el protocolo manual de docs/PRUEBA_ESTABILIDAD.md.
import { io, ManagerOptions, Socket, SocketOptions } from 'socket.io-client';

interface Media { micEnabled: boolean; cameraEnabled: boolean; screenEnabled?: boolean }
type Ack = { ok: boolean; error?: { code: string; message: string } };

export interface SoakOptions {
  url: string;
  roomId: string;
  /** Un token por participante; se pide de nuevo en cada reconexión. */
  tokens: Array<() => Promise<string>>;
  durationMs: number;
  /** Cada cuánto alguien cambia micrófono o cámara. */
  stepMs?: number;
  /** Cada cuánto pasa la presentación a la siguiente persona. */
  presenterTurnMs?: number;
  pingEveryMs?: number;
  /** Solo pruebas: corta el transporte del primer participante a esta altura. */
  dropAfterMs?: number;
  clientOptions?: Partial<ManagerOptions & SocketOptions>;
  log?: (line: string) => void;
}

export interface SoakReport {
  participants: number;
  durationMs: number;
  toggles: number;
  screenTurns: number;
  ackErrors: string[];
  pings: { count: number; avgMs: number; maxMs: number };
  disconnects: number;
  reconnects: number;
  mismatches: string[];
  ok: boolean;
}

interface Person {
  socket: Socket;
  mine: Media;
  view: Map<string, Media>;
  presenter: string | null;
  joins: number;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const key = (media: Media | undefined) => media
  ? `${media.micEnabled ? 'mic' : '-'}/${media.cameraEnabled ? 'cam' : '-'}/${media.screenEnabled ? 'pantalla' : '-'}`
  : 'ausente';

export async function runSoakSession(options: SoakOptions): Promise<SoakReport> {
  const { url, roomId, tokens, durationMs, stepMs = 2000, presenterTurnMs = 60_000, pingEveryMs = 5000, log = () => {} } = options;
  const report: SoakReport = {
    participants: tokens.length, durationMs, toggles: 0, screenTurns: 0, ackErrors: [],
    pings: { count: 0, avgMs: 0, maxMs: 0 }, disconnects: 0, reconnects: 0, mismatches: [], ok: false,
  };
  let pingTotal = 0;
  const people: Person[] = [];

  const emit = async (person: Person, event: string, body: unknown, label: string) => {
    try {
      const ack = await person.socket.timeout(8000).emitWithAck(event, body) as Ack;
      if (!ack.ok) report.ackErrors.push(`${label}: ${ack.error?.code}`);
      return ack.ok;
    } catch {
      report.ackErrors.push(`${label}: sin respuesta en 8 s`);
      return false;
    }
  };

  for (const [index, token] of tokens.entries()) {
    const socket = io(url, {
      transports: ['websocket'], reconnection: true, autoConnect: false,
      auth: cb => { void token().then(value => cb({ token: value })); },
      ...options.clientOptions,
    });
    const person: Person = { socket, mine: { micEnabled: false, cameraEnabled: false }, view: new Map(), presenter: null, joins: 0 };
    people.push(person);
    socket.on('media:states', ({ states, presenter }: { states: Array<{ peerId: string; media: Media }>; presenter: { peerId: string } | null }) => {
      person.view = new Map(states.map(state => [state.peerId, state.media]));
      person.presenter = presenter?.peerId ?? null;
    });
    socket.on('room:peer-joined', ({ peer }: { peer: { peerId: string; media: Media } }) => person.view.set(peer.peerId, peer.media));
    socket.on('room:peer-left', ({ peerId }: { peerId: string }) => person.view.delete(peerId));
    socket.on('media:state-changed', ({ peerId, media }: { peerId: string; media: Media }) => person.view.set(peerId, media));
    socket.on('screen:started', ({ presenter }: { presenter: { peerId: string } }) => { person.presenter = presenter.peerId; });
    socket.on('screen:stopped', ({ presenter }: { presenter: { peerId: string } }) => {
      if (person.presenter === presenter.peerId) person.presenter = null;
    });
    socket.on('disconnect', reason => {
      report.disconnects += 1;
      log(`Participante ${index + 1} desconectado (${reason})`);
    });
    // Igual que el frontend: volver a la sala y publicar el estado real en cada conexión.
    socket.on('connect', () => {
      void (async () => {
        if (person.joins++ > 0) {
          report.reconnects += 1;
          log(`Participante ${index + 1} reconectado`);
        }
        if (await emit(person, 'room:join', { roomId }, `room:join ${index + 1}`)) {
          await emit(person, 'media:state-changed', { roomId, media: person.mine }, `estado ${index + 1}`);
        }
      })();
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', error => reject(new Error(`Participante ${index + 1}: ${error.message}`)));
      socket.connect();
    });
  }

  const started = Date.now();
  const timers: NodeJS.Timeout[] = [];
  let presenterIndex = -1;
  let step = 0;
  const toggle = () => {
    const person = people[step % people.length];
    const field = Math.floor(step / people.length) % 2 === 0 ? 'micEnabled' : 'cameraEnabled';
    step += 1;
    if (!person.socket.connected) return;
    person.mine = { ...person.mine, [field]: !person.mine[field] };
    report.toggles += 1;
    void emit(person, 'media:state-changed', { roomId, media: person.mine }, `cambio de ${field}`);
  };
  const rotate = async () => {
    const current = people[presenterIndex];
    if (current?.mine.screenEnabled) {
      current.mine = { ...current.mine, screenEnabled: false };
      // Si está caído, el servidor ya liberó la pantalla y al volver publicará el estado nuevo.
      if (current.socket.connected) await emit(current, 'screen:stop', { roomId }, 'screen:stop');
    }
    presenterIndex = (presenterIndex + 1) % people.length;
    const next = people[presenterIndex];
    if (!next.socket.connected) return;
    next.mine = { ...next.mine, screenEnabled: true };
    if (await emit(next, 'screen:start', { roomId }, 'screen:start')) report.screenTurns += 1;
  };
  const ping = () => {
    for (const person of people) {
      if (!person.socket.connected) continue;
      const sent = Date.now();
      person.socket.timeout(8000).emit('ping', (error: Error | null) => {
        if (error) return void report.ackErrors.push('ping sin respuesta en 8 s');
        const elapsed = Date.now() - sent;
        report.pings.count += 1;
        pingTotal += elapsed;
        report.pings.maxMs = Math.max(report.pings.maxMs, elapsed);
      });
    }
  };

  try {
    await sleep(300);
    await rotate();
    timers.push(setInterval(toggle, stepMs));
    timers.push(setInterval(() => void rotate(), presenterTurnMs));
    timers.push(setInterval(ping, pingEveryMs));
    timers.push(setInterval(() => log(`${Math.round((Date.now() - started) / 1000)} s · ${report.toggles} cambios · ` +
      `${report.screenTurns} turnos de pantalla · ${report.disconnects} caídas`), Math.max(10_000, durationMs / 10)));
    if (options.dropAfterMs !== undefined) {
      timers.push(setTimeout(() => people[0].socket.io.engine?.close(), options.dropAfterMs));
    }
    await sleep(durationMs);
  } finally {
    timers.forEach(timer => clearInterval(timer));
  }

  // Al final todos deben ver exactamente lo mismo que cada quien publicó.
  await sleep(1500);
  for (const [i, viewer] of people.entries()) {
    if (!viewer.socket.connected) {
      report.mismatches.push(`Participante ${i + 1} terminó desconectado`);
      continue;
    }
    for (const [j, other] of people.entries()) {
      const seen = viewer.view.get(other.socket.id ?? '');
      if (key(seen) !== key(other.mine)) {
        report.mismatches.push(`Participante ${i + 1} ve a ${j + 1} como ${key(seen)}, pero está ${key(other.mine)}`);
      }
    }
    const presenter = people.find(person => person.mine.screenEnabled)?.socket.id ?? null;
    if (viewer.presenter !== presenter) report.mismatches.push(`Participante ${i + 1} no ve al presentador correcto`);
  }
  for (const person of people) {
    person.socket.off('disconnect');
    person.socket.emit('room:leave', { roomId });
    person.socket.disconnect();
  }
  report.pings.avgMs = report.pings.count ? Math.round(pingTotal / report.pings.count) : 0;
  report.ok = report.ackErrors.length === 0 && report.mismatches.length === 0 && report.reconnects >= report.disconnects;
  return report;
}
