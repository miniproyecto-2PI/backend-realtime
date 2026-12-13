/**
 * Especificación OpenAPI del servidor de tiempo real (servida en /api/docs).
 *
 * OpenAPI solo describe HTTP: los eventos de Socket.IO se resumen aquí y se
 * documentan completos en docs/EVENTOS_TIEMPO_REAL.md (catálogo versionado, TS-09).
 */

const ERROR_CODES = [
  'VALIDATION_ERROR',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'PROFILE_INCOMPLETE',
  'NOT_FOUND',
  'ROOM_NOT_FOUND',
  'ROOM_FULL',
  'JOIN_CANCELLED',
  'DATABASE_ERROR',
  'TOO_MANY_REQUESTS',
  'SERVICE_UNAVAILABLE',
  'INTERNAL',
];

const errorPayloadSchema = {
  type: 'object',
  required: ['code', 'message'],
  properties: {
    code: { type: 'string', enum: ERROR_CODES, example: 'VALIDATION_ERROR' },
    message: { type: 'string', example: 'El identificador de sala es obligatorio.' },
    fields: {
      type: 'object',
      nullable: true,
      additionalProperties: { type: 'string' },
      example: { roomId: 'Debe proporcionar un ID de sala válido.' },
    },
  },
};

const healthResponse = {
  '200': {
    description: 'Servicio en funcionamiento',
    content: { 'application/json': { schema: { $ref: '#/components/schemas/RealtimeHealthResponse' } } },
  },
};

export const swaggerSpec = {
  openapi: '3.0.3',
  info: {
    title: 'Salón de Estudio Colaborativo - Backend Realtime',
    version: '1.5.1',
    description: `
Servidor de **tiempo real** del MiniProyecto 2 (Node.js + TypeScript + Socket.IO): chat, presencia de sala y señalización WebRTC.

### 🔐 Autenticación del handshake (TS-02)
Toda conexión Socket.IO exige el **ID token de Firebase** del usuario (el mismo proyecto que usa la API):

\`\`\`js
import { io } from 'socket.io-client';
const socket = io(VITE_REALTIME_URL, {
  // función: se vuelve a llamar en cada reconexión, así el token siempre está vigente
  auth: async (cb) => cb({ token: await obtenerIdToken() }),
});
socket.on('connect_error', (err) => console.log(err.data?.code, err.data?.message));
\`\`\`

Sin token, o con un token inválido o vencido, la conexión se rechaza y el cliente recibe \`connect_error\` con
\`err.data = { code: 'UNAUTHENTICATED', message, fields: null }\` (o \`SERVICE_UNAVAILABLE\` si Firebase no responde).

### Eventos disponibles
| Evento | Emite | Datos | Ack |
|---|---|---|---|
| \`ping\` | cliente | — | \`{ ok: true, data: { serverTime, uid } }\`; sin ack, el servidor responde el mismo cuerpo con el evento \`pong\` |
| \`room:join\` (alias \`join-room\`) | cliente | \`roomId: string\` o \`{ roomId, previousPeerId? }\` | \`{ ok: true, data: { roomId, joined } }\` o \`VALIDATION_ERROR\`, \`ROOM_NOT_FOUND\`, \`ROOM_FULL\`, \`DATABASE_ERROR\` o \`JOIN_CANCELLED\` (otro ingreso reemplazó a este) |
| \`room:updated\`, \`room:deleted\`, \`room:error\` | servidor | \`{ roomId, name }\`, \`{ roomId }\`, \`{ roomId, code }\` | — |
| \`chat:send\` | cliente unido | \`{ roomId, text, clientMessageId? }\` | \`{ ok: true, data: { id } }\`, \`VALIDATION_ERROR\`, \`FORBIDDEN\`, \`DATABASE_ERROR\` o \`TOO_MANY_REQUESTS\` al exceder 10 envíos en 10 segundos por usuario |
| \`chat:message\` | servidor | \`{ id, roomId, text, author: { uid, name, avatar }, createdAt }\` | — |
| \`room:peers\`, \`room:peer-joined\`, \`room:peer-left\` | servidor | \`{ roomId, peers }\`, \`{ roomId, peer }\`, \`{ roomId, peerId }\` | — |
| \`room:peer-replaced\` | servidor | \`{ roomId, previousPeerId, peer: { peerId, uid, media } }\`: la misma persona volvió tras una caída de red; conservar su RTCPeerConnection y cambiar solo el peerId | — |
| \`webrtc:config\` | cliente | \`{ roomId }\` | \`{ iceServers }\`, para miembros de sala |
| \`webrtc:offer\`, \`webrtc:answer\` | ambos | \`{ roomId, to, description }\` → \`{ roomId, from, description }\` | \`{ delivered: true }\` o error |
| \`webrtc:ice-candidate\` | ambos | \`{ roomId, to, candidate }\` → \`{ roomId, from, candidate }\` | \`{ delivered: true }\` o error |

Las señales solo se enrutan entre peers de la misma sala autenticada. Capacidad: 6 conexiones; el siguiente ingreso devuelve \`ROOM_FULL\`.

Para TURN se puede usar **ExpressTURN Free** con \`ICE_TURN_USERNAME\` y \`ICE_TURN_PASSWORD\`, o **coturn** con \`ICE_TURN_SECRET\`. En ambos casos se configura \`ICE_TURN_URLS\`. No se mezclan los modos y el formato de \`webrtc:config\` no cambia.

Consulta el [catálogo completo de eventos](https://github.com/miniproyecto-2PI/backend-realtime/blob/main/docs/EVENTOS_TIEMPO_REAL.md).

**US-07 / TS-09:** el servidor observa la sala en Firestore mientras tenga conexiones. Si se edita, avisa \`room:updated\` con el nombre nuevo; si se elimina, avisa \`room:deleted\` y saca a todos de la sala. Si falla la base de datos, emite \`room:error\` con \`code: 'DATABASE_ERROR'\`. Al reconectar con \`auth.roomId\`, el socket recibe \`room:deleted\` si la sala ya no existe o \`room:error\` con el código del fallo.

**US-10:** \`chat:send\` exige estar unido a la sala; el texto va de 1 a 1000 caracteres y \`clientMessageId\` (UUID, opcional) evita duplicados al reintentar. El mensaje se guarda en Firestore y luego se difunde a toda la sala, incluido el emisor, como \`chat:message\`, en el orden de llegada. El historial (US-11) se consulta en la API REST.

**US-09:** \`room:participants\`, \`room:user-joined\` y \`room:user-left\` identifican al participante por UID, nombre y avatar. Incluyen \`media: { micEnabled, cameraEnabled, screenEnabled? }\`. El cliente publica su estado mediante \`room:media-state\`; el servidor notifica \`room:peer-media\` (por socket) y \`room:participant-updated\` (por usuario).

**US-13:** \`media:state-changed\` (cliente → servidor, alias de \`room:media-state\`) publica \`{ roomId, media }\`; el servidor lo reenvía a toda la sala como \`{ roomId, peerId, uid, media }\` solo si cambió. Quien entra recibe \`media:states\` con \`{ roomId, states: [{ peerId, uid, media }] }\` para ver los estados desde el primer momento.

**US-14:** \`screen:start\` y \`screen:stop\` reciben \`{ roomId }\`. Varias personas pueden presentar a la vez (una presentación por conexión). El servidor avisa a todos con \`screen:started\` \`{ roomId, presenter: { peerId, uid, name, startedAt } }\` y \`screen:stopped\` \`{ roomId, presenter, reason: 'stopped' | 'left' }\`; al detener o salir solo se quita ese \`peerId\`. Quien llega tarde recibe \`presenters\` (lista, vacía si nadie presenta) y \`presenter\` (el primero, por compatibilidad) en \`media:states\`.

**TS-10:** \`webrtc:connection-state\` \`{ roomId, peerId, state, candidateType?, restarts? }\` deja en los logs cada conexión entre pares fallida, interrumpida o establecida (máximo 30 reportes por minuto por socket). \`/health\` informa salas activas y presentaciones en curso. Si un socket se cae por la red, el servidor espera **20 s** antes de anunciar su salida; si vuelve con \`previousPeerId\` en \`room:join\`, recibe \`room:peers\` con \`resumedFrom\` y los demás \`room:peer-replaced\`, así la llamada no se corta. Si entra de nuevo sin \`previousPeerId\` (recargó la página), la salida de la conexión anterior se anuncia al instante.

**US-12:** \`room:leave\` recibe \`{ roomId }\` y confirma \`{ roomId, left }\`. Al salir o cerrar la conexión se emite \`room:peer-left\`; si no quedan pestañas del usuario, también \`room:user-left\` con su nombre.

### Contrato de errores (TS-05)
HTTP: \`{ error: { code, message, fields } }\`. Acks de Socket.IO: \`{ ok: false, error: { code, message, fields } }\`.
`,
    contact: { name: 'Equipo de Desarrollo MiniProyecto 2' },
  },
  servers: [{ url: '/', description: 'Servidor actual (relativo)' }],
  tags: [
    { name: 'Salud y Monitoreo (Health)', description: 'Estado del servidor y clientes conectados' },
    {
      name: 'Eventos Socket.IO (Tiempo Real)',
      description: 'Ver la descripción general y docs/EVENTOS_TIEMPO_REAL.md',
    },
  ],
  components: {
    schemas: {
      StandardErrorResponse: {
        type: 'object',
        required: ['error'],
        properties: { error: errorPayloadSchema },
      },
      HandshakeError: {
        type: 'object',
        description:
          'Valor de `err.data` en el evento `connect_error` del cliente cuando se rechaza el handshake.',
        properties: {
          code: { type: 'string', enum: ['UNAUTHENTICATED', 'SERVICE_UNAVAILABLE'], example: 'UNAUTHENTICATED' },
          message: { type: 'string', example: 'Debes iniciar sesión para conectarte a la sala.' },
          fields: { type: 'object', nullable: true, example: null },
        },
      },
      RealtimeHealthResponse: {
        type: 'object',
        properties: {
          success: { type: 'boolean', example: true },
          status: { type: 'string', example: 'UP' },
          service: { type: 'string', example: 'backend-realtime' },
          description: { type: 'string', example: 'Servidor de Tiempo Real (Socket.IO & WebRTC Signaling)' },
          environment: { type: 'string', example: 'production' },
          activeSockets: { type: 'number', example: 5 },
          activeRooms: { type: 'number', example: 2, description: 'Salas con al menos una conexión (TS-10)' },
          presenting: { type: 'number', example: 1, description: 'Conexiones compartiendo pantalla (US-14)' },
          uptimeSeconds: { type: 'number', example: 340 },
          timestamp: { type: 'string', format: 'date-time', example: '2026-11-06T11:00:00.000Z' },
          version: { type: 'string', example: '1.0.0' },
        },
      },
      SocketAckSuccess: {
        type: 'object',
        properties: {
          ok: { type: 'boolean', example: true },
          data: { type: 'object', example: { roomId: 'ABCD234567', joined: true } },
        },
      },
      SocketAckError: {
        type: 'object',
        properties: {
          ok: { type: 'boolean', example: false },
          error: errorPayloadSchema,
        },
      },
    },
  },
  paths: {
    '/health': {
      get: {
        tags: ['Salud y Monitoreo (Health)'],
        summary: 'Estado del servidor de tiempo real',
        description: 'Estado del servicio y cantidad de clientes Socket.IO conectados. Lo usa Render como health check.',
        responses: healthResponse,
      },
    },
    '/api/health': {
      get: {
        tags: ['Salud y Monitoreo (Health)'],
        summary: 'Alias de /health bajo el prefijo /api',
        responses: healthResponse,
      },
    },
  },
};
