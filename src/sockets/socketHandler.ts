import { Server as SocketIOServer, Socket } from 'socket.io';
import { AppError, ErrorPayload } from '../types/errors.types';
import { parseChatInput, saveMessage } from '../services/chat.service';
import { SocketData } from '../types/auth.types';
import { WatchRoom, watchRoom } from '../services/room.watch';
import { LookupEntry, lookupEntry, Participant } from '../services/room.entry';
import { createIceProvider } from '../config/ice';
import { parseRoomId, parseRoomPayload, parseSignal, signalEvents } from './signaling';
import { combineMedia, MEDIA_OFF, MediaState, parseMediaState } from './mediaState';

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
  const iceProvider = createIceProvider(process.env);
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
  io.of('/').adapter.on('delete-room', (id: string) => {
    observers.get(id)?.();
    observers.delete(id);
  });

  io.on('connection', (socket: Socket) => {
    const { uid } = (socket.data as SocketData).user;
    const getIceConfig = iceProvider(socket.id);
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
    socket.on('room:media-state', (payload: unknown, ack?: (response: SocketAckResponse) => void) => {
      const reply = typeof ack === 'function' ? ack : undefined;
      const roomId = parseRoomPayload(payload);
      const media = parseMediaState(payload && typeof payload === 'object' && 'media' in payload ? payload.media : undefined);
      if (!roomId || !media) return reply?.(createSocketError('VALIDATION_ERROR', 'Estado de medios inválido.'));
      const channel = 'room:' + roomId;
      if (!socket.rooms.has(channel)) return reply?.(createSocketError('FORBIDDEN', 'Únete primero a la sala.'));
      const previous = peerMedia(socket);
      if (media.micEnabled !== previous.micEnabled || media.cameraEnabled !== previous.cameraEnabled ||
          Boolean(media.screenEnabled) !== Boolean(previous.screenEnabled)) {
        socket.data.media = media;
        namespace.to(channel).emit('room:peer-media', { roomId, peerId: socket.id, media });
        namespace.to(channel).emit('room:participant-updated', { roomId, participant: participants(channel).get(uid) });
      }
      reply?.(createSocketSuccess({ updated: true }));
    });
    socket.on('webrtc:config', async (payload: unknown, ack?: (response: SocketAckResponse) => void) => {
      if (typeof ack !== 'function') return;
      const roomId = parseRoomPayload(payload);
      if (!roomId) return ack(createSocketError('VALIDATION_ERROR', 'ID de sala inválido.'));
      const channel = 'room:' + roomId;
      if (!socket.rooms.has(channel)) return ack(createSocketError('FORBIDDEN', 'Únete primero a la sala.'));
      try {
        const config = await getIceConfig();
        if (!socket.rooms.has(channel)) return ack(createSocketError('FORBIDDEN', 'Ya no estás en la sala.'));
        ack(createSocketSuccess(config));
      } catch {
        console.warn('[WebRTC] No se pudieron emitir credenciales TURN.');
        ack(createSocketError('SERVICE_UNAVAILABLE', 'No se pudo obtener la configuración ICE.'));
      }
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
