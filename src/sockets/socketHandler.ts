import { Server as SocketIOServer, Socket } from 'socket.io';
import { AppError, ErrorPayload } from '../types/errors.types';
import { parseChatInput, saveMessage } from '../services/chat.service';
import { SocketData } from '../types/auth.types';
import { WatchRoom, watchRoom } from '../services/room.watch';
import { LookupEntry, lookupEntry, Participant } from '../services/room.entry';
import { createIceConfig, describeIce } from '../config/ice';
import { createReportLimiter, parseConnectionReport } from './diagnostics';
import { parseRoomId, parseRoomPayload, parseSignal, signalEvents } from './signaling';
import { combineMedia, MEDIA_OFF, MediaState, parseMediaState, Presenter, sameMedia } from './mediaState';

// Catálogo de eventos: docs/EVENTOS_TIEMPO_REAL.md

let ioInstance: SocketIOServer | null = null;

export interface SocketAckResponse<T = unknown> {
  ok: boolean;
  data?: T;
  error?: ErrorPayload;
}

export function createSocketError(
  code: string,
  message: string,
  fields: Record<string, string> | null = null
): SocketAckResponse {
  return { ok: false, error: { code, message, fields } };
}

export function createSocketSuccess<T>(data: T): SocketAckResponse<T> {
  return { ok: true, data };
}

/**
 * Registra los eventos. Toda conexión que llega aquí ya pasó por el middleware de
 * autenticación del handshake: socket.data.user siempre existe.
 */
export function initSocketHandlers(io: SocketIOServer, observe: WatchRoom = watchRoom, lookup: LookupEntry = lookupEntry, persist = saveMessage): void {
  ioInstance = io;
  const iceConfig = createIceConfig(process.env);
  const ice = describeIce(process.env);
  (ice.relay ? console.log : console.warn)(ice.message);
  const namespace = io.of('/');

  // Un observador por canal ocupado. Socket.IO elimina el canal al salir el último socket.
  const observers = new Map<string, () => void>();
  const pendingChat = new Map<string, Promise<void>>();
  type PresentParticipant = Participant & { media: MediaState };
  function peerMedia(peer: Socket): MediaState {
    return (peer.data.media as MediaState | undefined) ?? MEDIA_OFF;
  }
  function participants(channel: string, exclude?: string) {
    const users = new Map<string, PresentParticipant>();
    for (const socketId of io.of('/').adapter.rooms.get(channel) ?? []) {
      if (socketId === exclude) continue;
      const peer = namespace.sockets.get(socketId);
      const person: Participant | undefined = peer?.data.participant;
      if (peer && person) {
        users.set(person.uid, { ...person, media: combineMedia(users.get(person.uid)?.media ?? MEDIA_OFF, peerMedia(peer)) });
      }
    }
    return users;
  }
  // US-14: varios presentadores por sala, uno por conexión (peerId), en orden de inicio.
  const presenters = new Map<string, Map<string, Presenter>>();
  const presentersOf = (channel: string): Presenter[] => [...(presenters.get(channel)?.values() ?? [])];
  function removePresenter(channel: string, peerId: string): Presenter | undefined {
    const room = presenters.get(channel);
    const presenter = room?.get(peerId);
    if (!room || !presenter) return;
    room.delete(peerId);
    if (!room.size) presenters.delete(channel);
    return presenter;
  }
  // Se quita solo a esa conexión con cualquier salida del canal: room:leave, cambio de sala, desconexión o sala eliminada.
  namespace.adapter.on('leave-room', (channel: string, socketId: string) => {
    const presenter = removePresenter(channel, socketId);
    if (presenter) namespace.to(channel).emit('screen:stopped', { roomId: channel.slice(5), presenter, reason: 'left' });
  });
  io.of('/').adapter.on('delete-room', (id: string) => {
    observers.get(id)?.();
    observers.delete(id);
    presenters.delete(id);
  });

  io.on('connection', (socket: Socket) => {
    const { uid } = (socket.data as SocketData).user;
    console.log(`[Socket.IO] Cliente conectado: ${socket.id} uid=${uid} (Total: ${io.engine.clientsCount})`);

    // Evento ping con respuesta estándar
    socket.on('ping', (callback?: (response: SocketAckResponse) => void) => {
      const response = createSocketSuccess({ serverTime: new Date().toISOString(), uid });
      if (typeof callback === 'function') {
        callback(response);
      } else {
        socket.emit('pong', response);
      }
    });

    // El observador comparte los cambios persistidos entre los participantes del canal.
    let attempt = 0;
    let joiningRoom: string | undefined;
    function announceDeparture(channel: string) {
      socket.to(channel).emit('room:peer-left', { roomId: channel.slice(5), peerId: socket.id });
      const roomId = channel.slice(5);
      const remaining = participants(channel, socket.id).get(uid);
      if (remaining) {
        socket.to(channel).emit('room:participant-updated', { roomId, participant: remaining });
      } else {
        socket.to(channel).emit('room:user-left', { roomId, participant: { ...socket.data.participant, media: peerMedia(socket) } });
      }
    }
    const join = async (payload: unknown, ack?: (response: SocketAckResponse) => void) => {
      const sequence = ++attempt;
      const callback = typeof ack === 'function' ? ack : undefined;
      const roomId = payload && typeof payload === 'object' && 'roomId' in payload ? payload.roomId : payload;
      const id = parseRoomId(roomId);
      joiningRoom = id;
      if (!id) {
        callback?.(
          createSocketError('VALIDATION_ERROR', 'El identificador de sala es obligatorio.', {
            roomId: 'Escribe el ID de 8 caracteres de la sala.',
          })
        );
        return;
      }

      const channel = 'room:' + id;
      let person: Participant | null;
      try {
        person = await lookup(id, (socket.data as SocketData).user);
      } catch {
        if (socket.connected && sequence === attempt) {
          callback?.(createSocketError('DATABASE_ERROR', 'No pudimos consultar la sala.'));
        } else {
          callback?.(createSocketError('JOIN_CANCELLED', 'La solicitud de ingreso fue reemplazada.'));
        }
        return;
      }
      if (!socket.connected || sequence !== attempt) {
        callback?.(createSocketError('JOIN_CANCELLED', 'La solicitud de ingreso fue reemplazada.'));
        return;
      }
      if (!person) {
        callback?.(createSocketError('ROOM_NOT_FOUND', 'No encontramos una sala con ese ID. Revisa que esté bien escrito.'));
        return;
      }
      const alreadyJoined = socket.rooms.has(channel);
      if (!alreadyJoined && (namespace.adapter.rooms.get(channel)?.size ?? 0) >= 6) {
        callback?.(createSocketError('ROOM_FULL', 'La sala alcanzó el máximo de 6 conexiones.'));
        return;
      }
      if (!observers.has(channel)) {
        try {
          let previous: string | undefined;
          const stop = observe(id, name => {
            if (name === null) {
              io.to(channel).emit('room:deleted', { roomId: id });
              io.in(channel).socketsLeave(channel);
            } else if (previous !== name) {
              previous = name;
              io.to(channel).emit('room:updated', { roomId: id, name });
            }
          }, error => {
            console.error('[Firestore] Error al observar sala', id, error.message);
            io.to(channel).emit('room:error', { roomId: id, code: 'DATABASE_ERROR' });
            io.in(channel).socketsLeave(channel);
          });
          observers.set(channel, stop);
        } catch {
          callback?.(createSocketError('DATABASE_ERROR', 'No pudimos observar la sala.'));
          return;
        }
      }
      for (const current of socket.rooms) {
        if (current.startsWith('room:') && current !== channel) {
          announceDeparture(current);
          socket.leave(current);
        }
      }
      const alreadyPresent = participants(channel).has(uid);
      socket.data.participant = person;
      if (!alreadyJoined) socket.data.media = MEDIA_OFF;
      socket.join(channel);
      const peers = [...(namespace.adapter.rooms.get(channel) ?? [])].flatMap(peerId => {
        const peer = namespace.sockets.get(peerId);
        return peer ? [{ peerId, uid: (peer.data as SocketData).user.uid, media: peerMedia(peer) }] : [];
      });
      socket.emit('room:peers', { roomId: id, peers });
      // US-13: estado real de cada conexión para quien llega tarde, antes de la presencia.
      // `presenter` (el primero) se conserva para clientes anteriores; `presenters` habilita el modo múltiple.
      const presenting = presentersOf(channel);
      socket.emit('media:states', { roomId: id, states: peers, presenter: presenting[0] ?? null, presenters: presenting });
      if (!alreadyJoined) socket.to(channel).emit('room:peer-joined', { roomId: id, peer: { peerId: socket.id, uid, media: peerMedia(socket) } });
      const people = participants(channel);
      socket.emit('room:participants', { roomId: id, participants: [...people.values()] });
      if (!alreadyPresent) socket.to(channel).emit('room:user-joined', { roomId: id, participant: people.get(uid) });
      console.log(`[Socket.IO] uid=${uid} (${socket.id}) se unió a la sala: ${id}`);
      callback?.(createSocketSuccess({ roomId: id, joined: true }));
    };
    socket.on('room:join', join);
    socket.on('join-room', join);
    socket.on('room:leave', (payload: unknown, ack?: (response: SocketAckResponse) => void) => {
      const reply = typeof ack === 'function' ? ack : undefined;
      const roomId = parseRoomPayload(payload);
      if (!roomId) return reply?.(createSocketError('VALIDATION_ERROR', 'ID de sala inválido.'));
      if (joiningRoom === roomId) {
        attempt += 1;
        joiningRoom = undefined;
      }
      const channel = 'room:' + roomId;
      const left = socket.rooms.has(channel);
      if (left) {
        announceDeparture(channel);
        socket.leave(channel);
        delete socket.data.participant;
        delete socket.data.media;
      }
      reply?.(createSocketSuccess({ roomId, left }));
    });
    // US-13: el estado vive en memoria por conexión; se borra al salir o desconectarse.
    const updateMedia = (payload: unknown, ack?: (response: SocketAckResponse) => void) => {
      const reply = typeof ack === 'function' ? ack : undefined;
      const roomId = parseRoomPayload(payload);
      const media = parseMediaState(payload && typeof payload === 'object' && 'media' in payload ? payload.media : undefined);
      if (!roomId || !media) return reply?.(createSocketError('VALIDATION_ERROR', 'Estado de medios inválido.'));
      const channel = 'room:' + roomId;
      if (!socket.rooms.has(channel)) return reply?.(createSocketError('FORBIDDEN', 'Únete primero a la sala.'));
      const changed = !sameMedia(media, peerMedia(socket));
      if (changed) {
        socket.data.media = media;
        namespace.to(channel).emit('room:peer-media', { roomId, peerId: socket.id, media });
        namespace.to(channel).emit('media:state-changed', { roomId, peerId: socket.id, uid, media });
        namespace.to(channel).emit('room:participant-updated', { roomId, participant: participants(channel).get(uid) });
      }
      const room = presenters.get(channel) ?? new Map<string, Presenter>();
      if (media.screenEnabled && !room.has(socket.id)) {
        const name = (socket.data.participant as Participant | undefined)?.name ?? 'Participante';
        const started: Presenter = { peerId: socket.id, uid, name, startedAt: new Date().toISOString() };
        presenters.set(channel, room.set(socket.id, started));
        namespace.to(channel).emit('screen:started', { roomId, presenter: started });
        console.log(`[Socket.IO] uid=${uid} (${socket.id}) empezó a presentar en la sala: ${roomId} (${room.size} presentando)`);
      } else if (!media.screenEnabled) {
        const presenter = removePresenter(channel, socket.id);
        if (presenter) {
          namespace.to(channel).emit('screen:stopped', { roomId, presenter, reason: 'stopped' });
          console.log(`[Socket.IO] uid=${uid} (${socket.id}) dejó de presentar en la sala: ${roomId}`);
        }
      }
      reply?.(createSocketSuccess({ updated: changed, media }));
    };
    socket.on('room:media-state', updateMedia);
    socket.on('media:state-changed', updateMedia);
    // US-14: atajos para iniciar o detener la presentación sin conocer el resto del estado.
    for (const [event, screenEnabled] of [['screen:start', true], ['screen:stop', false]] as const) {
      socket.on(event, (payload: unknown, ack?: (response: SocketAckResponse) => void) => {
        const reply = typeof ack === 'function' ? ack : undefined;
        const roomId = parseRoomPayload(payload);
        if (!roomId) return reply?.(createSocketError('VALIDATION_ERROR', 'ID de sala inválido.'));
        updateMedia({ roomId, media: { ...peerMedia(socket), screenEnabled } }, response => {
          if (!response.ok) return reply?.(response);
          const presenting = presentersOf('room:' + roomId);
          const own = presenting.find(item => item.peerId === socket.id);
          // `presenter` es la presentación propia o, si no presenta, la primera de la sala (compatibilidad).
          reply?.(createSocketSuccess({ roomId, presenting: Boolean(own), presenter: own ?? presenting[0] ?? null, presenters: presenting }));
        });
      });
    }
    socket.on('webrtc:config', (payload: unknown, ack?: (response: SocketAckResponse) => void) => {
      if (typeof ack !== 'function') return;
      const roomId = parseRoomPayload(payload);
      if (!roomId) return ack(createSocketError('VALIDATION_ERROR', 'ID de sala inválido.'));
      if (!socket.rooms.has('room:' + roomId)) return ack(createSocketError('FORBIDDEN', 'Únete primero a la sala.'));
      ack(createSocketSuccess(iceConfig(socket.id)));
    });
    for (const event of signalEvents) {
      socket.on(event, (payload: unknown, ack?: (response: SocketAckResponse) => void) => {
        const reply = typeof ack === 'function' ? ack : undefined;
        const signal = parseSignal(event, payload);
        if (!signal) return reply?.(createSocketError('VALIDATION_ERROR', 'Señal WebRTC inválida.'));
        const { roomId, to, payload: message } = signal;
        const channel = 'room:' + roomId;
        const target = namespace.sockets.get(to);
        if (!socket.rooms.has(channel) || target === socket || !target?.rooms.has(channel)) {
          return reply?.(createSocketError('FORBIDDEN', 'El destinatario no está disponible en esta sala.'));
        }
        target.emit(event, { roomId, from: socket.id, ...message });
        reply?.(createSocketSuccess({ delivered: true }));
      });
    }
    // TS-10: el navegador informa cómo va cada conexión entre pares para dejarlo en los logs.
    const allowReport = createReportLimiter();
    socket.on('webrtc:connection-state', (payload: unknown, ack?: (response: SocketAckResponse) => void) => {
      const reply = typeof ack === 'function' ? ack : undefined;
      const roomId = parseRoomPayload(payload);
      const report = parseConnectionReport(payload);
      if (!roomId || !report) return reply?.(createSocketError('VALIDATION_ERROR', 'Reporte de conexión inválido.'));
      if (!socket.rooms.has('room:' + roomId)) return reply?.(createSocketError('FORBIDDEN', 'Únete primero a la sala.'));
      if (!allowReport()) return reply?.(createSocketSuccess({ logged: false }));
      const detail = `uid=${uid} de=${socket.id} para=${report.peerId} sala=${roomId}` +
        (report.candidateType ? ` candidato=${report.candidateType}` : '') +
        (report.restarts !== undefined ? ` reinicios=${report.restarts}` : '');
      if (report.state === 'failed') console.error(`[WebRTC] Conexión fallida: ${detail}`);
      else if (report.state === 'disconnected') console.warn(`[WebRTC] Conexión interrumpida: ${detail}`);
      else console.log(`[WebRTC] Conexión ${report.state === 'connected' ? 'establecida' : report.state}: ${detail}`);
      reply?.(createSocketSuccess({ logged: true }));
    });
    const requestedRoom: unknown = socket.handshake.auth.roomId;
    if (requestedRoom !== undefined) {
      const roomId = typeof requestedRoom === 'string' ? requestedRoom.trim() : '';
      void join(roomId, ({ error }) => {
        if (!error || !socket.connected || error.code === 'JOIN_CANCELLED') return;
        if (error.code === 'ROOM_NOT_FOUND') {
          socket.emit('room:deleted', { roomId });
        } else {
          socket.emit('room:error', { roomId, code: error.code });
        }
      });
    }
    socket.on('chat:send', async (payload: unknown, ack?: (response: SocketAckResponse) => void) => {
      const reply = typeof ack === 'function' ? ack : undefined;
      try {
        const input = parseChatInput(payload);
        const channel = 'room:' + input.roomId;
        const author: Participant | undefined = socket.data.participant;
        if (!author || author.uid !== uid || !socket.rooms.has(channel)) {
          reply?.(createSocketError('FORBIDDEN', 'Únete a la sala antes de enviar mensajes.'));
          return;
        }
        // Cada sala conserva el orden de recepción aunque Firestore tarde en confirmar.
        const write = (pendingChat.get(channel) ?? Promise.resolve()).then(async () => {
          if (!socket.rooms.has(channel)) throw new AppError('El socket salió de la sala.', 403, 'FORBIDDEN');
          const result = await persist(input, author);
          if (result.message) io.to(channel).emit('chat:message', result.message);
          reply?.(createSocketSuccess({ id: result.id }));
        });
        const next = write.catch(() => {});
        pendingChat.set(channel, next);
        try {
          await write;
        } finally {
          if (pendingChat.get(channel) === next) pendingChat.delete(channel);
        }
      } catch (error) {
        reply?.(error instanceof AppError
          ? createSocketError(error.code, error.message, error.fields)
          : createSocketError('DATABASE_ERROR', 'No se pudo guardar el mensaje. Reintenta.'));
      }
    });
    socket.on('disconnecting', () => {
      for (const channel of socket.rooms) {
        if (channel.startsWith('room:')) announceDeparture(channel);
      }
    });

    socket.on('disconnect', (reason) => {
      console.log(`[Socket.IO] Cliente desconectado: ${socket.id} uid=${uid} (Razón: ${reason})`);
    });
  });
}

export function getActiveClientsCount(): number {
  return ioInstance ? ioInstance.engine.clientsCount : 0;
}

/** TS-10: salas con gente y presentaciones activas, para vigilar las pruebas de estabilidad. */
export function getRoomStats(): { activeRooms: number; presenting: number } {
  if (!ioInstance) return { activeRooms: 0, presenting: 0 };
  const rooms = [...ioInstance.of('/').adapter.rooms.keys()].filter(id => id.startsWith('room:'));
  let presenting = 0;
  for (const id of rooms) {
    for (const socketId of ioInstance.of('/').adapter.rooms.get(id) ?? []) {
      if ((ioInstance.of('/').sockets.get(socketId)?.data.media as MediaState | undefined)?.screenEnabled) presenting += 1;
    }
  }
  return { activeRooms: rooms.length, presenting };
}
