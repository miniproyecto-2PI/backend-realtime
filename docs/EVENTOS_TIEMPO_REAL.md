# Catálogo de eventos de tiempo real

| Versión | Fecha | Sprint | Cambios |
|---|---|---|---|
| 0.1 | 2026-11-11 | Sprint 1 | Handshake autenticado con Firebase, `ping`, `join-room`, `disconnect` |
| 0.2 | 2026-11-25 | Sprint 3 | Ingreso, presencia por usuario, recuperación de la sala, edición, eliminación y chat persistido |
| 0.3 | 2026-11-29 | Sprint 4 | Señalización WebRTC e ICE por conexión |
| 0.4 | 2026-11-29 | Sprint 4 | Estado de medios en presencia (US-09) |
| 0.5 | 2026-11-29 | Sprint 4 | Salida explícita de la sala (US-12) |
| 0.6 | 2026-12-04 | Sprint 5 | Control de estados AV: `media:state-changed` y `media:states` (US-13) |
| 0.7 | 2026-12-04 | Sprint 5 | Pantalla compartida: `screen:start`, `screen:stop`, `screen:started`, `screen:stopped` y código `SCREEN_BUSY` (US-14) |

### TS-03 · Señalización WebRTC

La presencia sigue deduplicada por `uid`; para WebRTC, cada pestaña/dispositivo unido tiene un `peerId` efímero (su ID de Socket.IO). Al reconectar hay que descartar conexiones anteriores y usar el nuevo snapshot. El transporte multimedia no pasa por Socket.IO.

| Evento | Canal | Datos |
|---|---|---|
| `room:peers` | Servidor → socket que ingresa | `{ roomId, peers: [{ peerId, uid }] }`, incluido el socket propio. |
| `room:peer-joined` | Servidor → otros sockets | `{ roomId, peer: { peerId, uid } }` por cada conexión nueva. |
| `room:peer-left` | Servidor → otros sockets | `{ roomId, peerId }` por cambio de sala o desconexión. Cerrar ese RTCPeerConnection. |
| `webrtc:config` | Socket unido → servidor | `{ roomId }`; ack con `{ iceServers }`. Si hay TURN devuelve la credencial de conexión que usa el navegador, no el secreto compartido de coturn. |
| `webrtc:offer`, `webrtc:answer` | Socket unido → servidor → destinatario | Entrada `{ roomId, to, description: { type, sdp } }`; salida `{ roomId, from, description }`. |
| `webrtc:ice-candidate` | Socket unido → servidor → destinatario | Entrada `{ roomId, to, candidate }`; salida `{ roomId, from, candidate }`. |

`to` y `from` son IDs de peer, no UIDs. El servidor deriva `from` del socket autenticado y comprueba que ambos pertenezcan a la sala. El ack confirma el enrutamiento, no que el navegador remoto procesó el mensaje. Se devuelve `FORBIDDEN` si no se puede enrutar y `VALIDATION_ERROR` si el payload no cumple el contrato. Límite de malla: **6 conexiones activas** por sala (una pestaña ocupa un lugar); el ingreso adicional devuelve `ROOM_FULL`.

`ICE_STUN_URLS` y `ICE_TURN_URLS` son listas separadas por comas. Sin TURN no se garantiza conectividad entre redes restrictivas.

**ExpressTURN Free.** En el servicio Realtime de Render, configurá `ICE_STUN_URLS` (ejemplo: `stun:stun.expressturn.com:3478`) y `ICE_TURN_URLS` con el host de relay indicado por el proveedor. Para el host Free documentado: `turn:free.expressturn.com:3478?transport=udp,turn:free.expressturn.com:3478?transport=tcp`. Guardá el usuario y la contraseña **del relay**, no los de tu cuenta del panel, como `ICE_TURN_USERNAME` e `ICE_TURN_PASSWORD`. Dejá vacío `ICE_TURN_SECRET`. El backend entrega al socket de la sala la credencial de conexión de TURN; no la incluyas en el repositorio, el bundle de Vite ni las capturas. Usá una credencial dedicada que puedas revocar. [Documentación de ExpressTURN](https://www.expressturn.com/blog/nextcloud-talk-turn-server-setup#step-3-add-a-turn-server).

**coturn.** Configurá `use-auth-secret` y compartí `static-auth-secret` con `ICE_TURN_SECRET` únicamente en los servidores, sin configurar `ICE_TURN_USERNAME` ni `ICE_TURN_PASSWORD`. Las credenciales generadas valen una hora; solicitá una configuración nueva para iniciar o reiniciar ICE si vencieron.

Después del despliegue, volvé a entrar a la sala y verificá una llamada entre Wi-Fi y datos móviles. Un par ICE seleccionado con un candidato `relay` es evidencia de que se usó TURN.

### TS-09 · Contrato de presencia y reconexión

Desde US-09, cada participante de presencia incluye `media: { micEnabled, cameraEnabled, screenEnabled? }`. Los valores iniciales son apagados; el servidor reúne el estado activo de las pestañas del mismo UID, sin consultar Firestore al silenciar. El autor de chat no incluye estado de medios.

| Evento | Canal | Datos |
|---|---|---|
| `room:media-state` | Socket unido → servidor | `{ roomId, media: { micEnabled, cameraEnabled, screenEnabled? } }`. Los valores deben ser booleanos. El servidor solo cambia el estado del emisor. |
| `room:peer-media` | Servidor → sala | `{ roomId, peerId, media }`. El snapshot `room:peers` y las entradas de peers también incluyen `media`. |
| `room:participant-updated` | Servidor → sala | `{ roomId, participant }`. Reemplaza el participante, sin anunciar una entrada o salida. |

| Evento | Emisor | Destinatario | Datos y efecto |
|---|---|---|---|
| `room:join` (alias `join-room`) | Cliente | Servidor | ID o `{ roomId }`. Confirma el ingreso con ack después de validar la sala. |
| `room:leave` | Cliente | Servidor | `{ roomId }`; ack opcional `{ roomId, left }`. Es idempotente; cancela un ingreso pendiente para ese ID sin desconectar el socket. |
| `room:participants` | Servidor | Socket que ingresa o vuelve | `{ roomId, participants: [{ uid, name, avatar }] }`. Reemplaza la lista local. |
| `room:user-joined` | Servidor | Otros sockets de la sala | `{ roomId, participant: { uid, name, avatar } }` al entrar la primera conexión del usuario. |
| `room:user-left` | Servidor | Otros sockets de la sala | Mismo formato al salir la última conexión del usuario por salida explícita, desconexión o cambio de sala. |
| `room:updated` | Servidor | Sala | `{ roomId, name }`. Actualiza el nombre. |
| `room:deleted` | Servidor | Sala o socket que intenta volver | `{ roomId }`. Mostrar aviso, descartar la sala activa y volver al dashboard. |
| `room:error` | Servidor | Sala afectada o socket que intenta volver | `{ roomId, code }`. En caso de error al observar o recuperar la sala, permitir reintentar. |
| `chat:send` | Cliente unido | Servidor | `{ roomId, text, clientMessageId? }`. Ack con ID persistido o error. |
| `chat:message` | Servidor | Sala, incluido el emisor | `{ id, roomId, text, author, createdAt }`. Autor con UID, nombre y avatar; hora ISO UTC. |

Para que el cliente vuelva automáticamente a la sala, incluir su ID actual junto al token en
la función `auth` de Socket.IO. En cada handshake el backend vuelve a verificar la sesión, la
existencia de la sala y el perfil. Este modo reemplaza el envío explícito de `room:join` en
el callback de conexión. Al cambiar de sala, actualizar el ID que lee la función `auth`.
Si la pantalla ya usa `room:join` en cada `connect`, puede conservar ese flujo.

```ts
const socket = io(url, {
  autoConnect: false,
  reconnection: true,
  auth: async cb => cb({ token: await obtenerIdToken(), roomId: salaActual() }),
});
socket.on('room:participants', ({ participants }) => reemplazarParticipantes(participants));
socket.on('room:deleted', () => volverAlDashboard());
socket.connect();
```

**Verificación:** abrir dos usuarios en la misma sala, interrumpir el transporte de uno
y restablecer la red. El otro recibe la salida y el nuevo ingreso. El cliente recuperado
recibe el listado actual sin duplicados. Con dos pestañas del mismo usuario se anuncia su
salida solo al cerrar la última. Si se eliminó la sala mientras estaba desconectado,
el intento automático recibe `room:deleted`. Las pruebas están en `tests/reconnect.test.ts`
y `tests/presence.test.ts`.

### US-13 · Control de estados de audio y video

El servidor guarda **en memoria** el estado de medios de cada conexión (`peerId`) mientras está en la sala. No escribe en Firestore. El estado se borra al salir con `room:leave`, al cambiar de sala o al desconectarse; si la persona vuelve, arranca apagado y su cliente vuelve a publicar el estado real de sus dispositivos.

| Evento | Emisor → destinatario | Datos |
|---|---|---|
| `media:state-changed` | Cliente unido → servidor | `{ roomId, media: { micEnabled, cameraEnabled, screenEnabled? } }`. Alias del evento anterior `room:media-state`; ambos hacen lo mismo. Ack `{ ok: true, data: { updated, media } }`; `updated` es `false` si el estado no cambió. |
| `media:state-changed` | Servidor → toda la sala, incluido el emisor | `{ roomId, peerId, uid, media }`. Se emite solo cuando el estado cambia. Pintar el ícono tachado en el recuadro de ese `peerId`. |
| `media:states` | Servidor → socket que ingresa | `{ roomId, states: [{ peerId, uid, media }] }`, incluida la conexión propia. Llega justo después de `room:peers` y antes de `room:participants`. Es el estado inicial para quien llega tarde. |

Por compatibilidad con el Sprint 4 se siguen emitiendo `room:peer-media` (mismos datos sin `uid`) y `room:participant-updated` (estado combinado de todas las pestañas del usuario). Un cliente nuevo puede escuchar solo `media:state-changed` y `media:states`.

Errores del ack: `VALIDATION_ERROR` si `media` no trae booleanos, `FORBIDDEN` si el socket no está en la sala. El servidor ignora cualquier `uid` o `peerId` del cuerpo: el emisor sale del token.

```ts
socket.on('media:states', ({ states }) => states.forEach(s => pintarEstado(s.peerId, s.media)));
socket.on('media:state-changed', ({ peerId, media }) => pintarEstado(peerId, media));
// Al presionar «Silenciar»:
socket.emit('media:state-changed', { roomId, media: { micEnabled: false, cameraEnabled } });
```

Pruebas: `tests/media-states.test.ts` (llegada tardía con estados mixtos, difusión solo a la sala, 10 cambios seguidos sin caída, limpieza al salir).

### US-14 · Compartir pantalla

El video de la pantalla viaja por WebRTC: el cliente cambia la pista de video de cada conexión con `replaceTrack`, sin renegociar. El servidor solo coordina **quién presenta**. Decisión de producto: **un presentador a la vez por sala**. El servidor guarda en memoria la conexión que presenta y la libera sola si esa conexión sale de la sala, cambia de sala, se desconecta o la sala se elimina.

| Evento | Emisor → destinatario | Datos |
|---|---|---|
| `screen:start` | Cliente unido → servidor | `{ roomId }`. Conserva micrófono y cámara y marca `screenEnabled: true`. Ack `{ ok: true, data: { roomId, presenting: true, presenter } }`. Repetirlo no cambia nada. |
| `screen:stop` | Cliente unido → servidor | `{ roomId }`. Ack `{ ok: true, data: { roomId, presenting: false, presenter } }`, donde `presenter` es quien presenta ahora o `null`. Es idempotente y no detiene la presentación de otra persona. |
| `screen:started` | Servidor → toda la sala, incluido quien presenta | `{ roomId, presenter: { peerId, uid, name, startedAt } }`. Mostrar lo compartido como vista principal y anunciar «<name> está presentando» en la región `aria-live`. |
| `screen:stopped` | Servidor → toda la sala | `{ roomId, presenter, reason }`. `reason` es `stopped` (lo detuvo desde la aplicación o el navegador) o `left` (salió o perdió la conexión). Volver a la cuadrícula normal y anunciarlo. |
| `media:states` | Servidor → socket que ingresa | Incluye `presenter` (o `null`) para quien llega durante una presentación. |

Publicar `media:state-changed` con `screenEnabled: true` o `false` equivale a `screen:start` o `screen:stop`, así que el fin desde el botón del navegador (evento `ended` de la pista) puede usar cualquiera de los dos. Cada cambio también se emite como `media:state-changed` con `screenEnabled`.

Errores del ack: `SCREEN_BUSY` («<name> ya está presentando. Espera a que termine para compartir tu pantalla.») si otra conexión presenta; en ese caso la sala no cambia. `VALIDATION_ERROR` si falta el ID de sala y `FORBIDDEN` si el socket no está en ella. Cancelar el selector o no tener soporte (celular) se resuelve en el cliente: no se emite nada.

```ts
async function presentar() {
  // Si la persona cancela el selector, getDisplayMedia falla y la sala no cambia.
  const pantalla = await navigator.mediaDevices.getDisplayMedia({ video: true });
  const pista = pantalla.getVideoTracks()[0];
  const ack = await socket.timeout(5000).emitWithAck('screen:start', { roomId });
  if (!ack.ok) { pista.stop(); return anunciar(ack.error.message); } // SCREEN_BUSY
  reemplazarVideo(pista);
  pista.onended = () => { restaurarCamara(); socket.emit('screen:stop', { roomId }); };
}
socket.on('screen:started', ({ presenter }) => anunciar(`${presenter.name} está presentando`));
socket.on('screen:stopped', ({ presenter }) => anunciar(`${presenter.name} dejó de presentar`));
```

Orden recomendado (el del ejemplo): abrir primero el selector y emitir `screen:start` solo cuando ya hay pista. Si el ack devuelve `SCREEN_BUSY`, detener la pista y mostrar el mensaje.

Pruebas: `tests/screen-share.test.ts` (inicio y fin para toda la sala, fin por estado de medios, un solo presentador, llegada tardía, liberación al salir, cambiar de sala, desconectarse o eliminar la sala).

Este documento es la fuente única para nombres de eventos, quién los emite y qué datos llevan. El frontend y el backend-realtime **deben** usar exactamente estos nombres. Cada evento nuevo de los sprints 2 a 5 (chat, presencia, WebRTC, estados de media) se agrega aquí antes de programarlo (TS-09).

---

## 1. Conexión y autenticación del handshake

El servidor rechaza cualquier conexión sin un **ID token de Firebase** válido. Debe ser del mismo proyecto de Firebase que usa el Backend API.

### Cómo se conecta el frontend

```ts
import { io } from 'socket.io-client';
import { getAuth } from 'firebase/auth';

const socket = io(import.meta.env.VITE_REALTIME_URL, {
  // Se pasa una función (no un objeto fijo): Socket.IO la vuelve a llamar en cada
  // reconexión, así el token siempre está vigente (los ID tokens vencen en 1 hora).
  auth: async (cb) => cb({ token: await getAuth().currentUser!.getIdToken() }),
});

socket.on('connect', () => console.log('Conectado', socket.id));
socket.on('connect_error', (err) => {
  // err.data sigue el contrato de errores TS-05
  console.log(err.data?.code, err.data?.message);
});
```

Como alternativa (clientes que no son navegador), el token puede ir en el encabezado `Authorization: Bearer <token>`.

### Resultado del handshake

| Caso | Resultado en el cliente |
|---|---|
| Token válido | Evento `connect`. El servidor guarda `socket.data.user = { uid, email, name, picture, signInProvider }` |
| Sin token | `connect_error` con `err.data = { code: 'UNAUTHENTICATED', message: 'Debes iniciar sesión para conectarte a la sala.', fields: null }` |
| Token inválido o alterado | `connect_error` con `code: 'UNAUTHENTICATED'` y "Tu sesión no es válida. Inicia sesión de nuevo." |
| Token vencido | `connect_error` con `code: 'UNAUTHENTICATED'` y "Tu sesión expiró. Inicia sesión de nuevo." |
| Firebase no responde o no está configurado | `connect_error` con `code: 'SERVICE_UNAVAILABLE'` |
| Origen no permitido (CORS) | El navegador bloquea la conexión. El origen debe estar en `CORS_ORIGIN` |

> Tras un `connect_error` por `UNAUTHENTICATED`, Socket.IO **no** reintenta solo. El frontend debe pedir a la persona que inicie sesión de nuevo (o refrescar el token y llamar `socket.connect()`).

---

## 2. Formato de las confirmaciones (ack)

Todo evento que acepta callback responde con el mismo formato (TS-05):

```jsonc
// Éxito
{ "ok": true, "data": { /* depende del evento */ } }

// Error
{ "ok": false, "error": { "code": "VALIDATION_ERROR", "message": "texto en español", "fields": { "campo": "mensaje" } } }
```

---

## 3. Eventos

### `ping`

| | |
|---|---|
| Emite | Cliente |
| Datos | Ninguno |
| Ack | `{ ok: true, data: { serverTime: string (ISO), uid: string } }` |
| Sin callback | El servidor emite `pong` al mismo socket con la misma respuesta |
| Uso | Diagnóstico de conexión y latencia |

```ts
socket.emit('ping', (res) => console.log(res.data.serverTime));
```

### `room:join` y presencia (US-08)

El cliente autenticado envía `{ roomId }`. También se admite el ID como cadena y el alias anterior `join-room`. El servidor recorta espacios y comprueba en Firestore que la sala exista y admita ingresos. Un intento fallido conserva la sala anterior.

| Evento | Destinatario | Datos |
|---|---|---|
| `room:participants` | Socket que ingresa | `{ roomId, participants: [{ uid, name, avatar }] }` |
| `room:user-joined` | Otros sockets de la sala | `{ roomId, participant: { uid, name, avatar } }` al entrar la primera conexión del usuario |
| `room:user-left` | Otros sockets de la sala | El mismo formato al salir la última conexión del usuario, por desconexión o cambio de sala |

El ack de ingreso tiene el formato `{ ok: true, data: { roomId, joined: true } }`. Los errores usan `{ ok: false, error: { code, message, fields } }`. Un ID inválido devuelve `VALIDATION_ERROR`, uno inexistente o en eliminación devuelve `ROOM_NOT_FOUND` y una consulta fallida devuelve `DATABASE_ERROR`.

En la vista de sala, registrar los listeners de presencia antes de conectar. El cliente conserva el ID de la ruta y solicita el ingreso en cada conexión, incluida la reconexión. Debe reemplazar su lista local al recibir `room:participants`. Ejemplo con un socket creado con `autoConnect: false` y el token de la sesión:

```ts
socket.on('connect', () => {
  socket.emit('room:join', { roomId }, (res) => {
    if (!res.ok) mostrarError(res.error.message);
  });
});
socket.connect();
```

---

## 4. Próximos eventos

Todos los eventos del backlog hasta el Sprint 5 (chat, presencia, señalización WebRTC, estados de medios y pantalla compartida) están implementados y descritos arriba. Un evento nuevo se agrega aquí antes de programarlo.

## US-07 · Cambios de una sala

Ambos servicios deben apuntar al mismo proyecto Firebase. Realtime observa el documento
`rooms/{roomId}` mientras el canal tiene clientes. Los eventos los emite el servidor
a los sockets autenticados que usaron `join-room` para esa sala.

| Evento | Datos | Acción del cliente |
|---|---|---|
| `room:updated` | `{ roomId, name }` | Mostrar el nombre persistido. Se envía al abrir el observador y cuando cambia el nombre. |
| `room:deleted` | `{ roomId }` | Mostrar «El anfitrión eliminó la sala» y volver al dashboard. El servidor retira a los clientes del canal después de emitir. |
| `room:error` | `{ roomId, code: 'DATABASE_ERROR' }` | Mostrar un error y permitir reintentar con `join-room` después de cerrar el observador. |

## US-10 · Mensajería instantánea

| Evento | Quién lo emite | Quién lo recibe | Datos |
|---|---|---|---|
| `chat:send` | Cliente autenticado y unido con `room:join` | Servidor | `{ roomId, text, clientMessageId? }` |
| `chat:message` | Servidor tras confirmar la escritura | Todos los sockets de la sala, incluido el emisor | `{ id, roomId, text, author: { uid, name, avatar }, createdAt }` |

El texto admite de 1 a 1000 puntos de código Unicode tras recortar espacios en los extremos. Conserva los saltos de línea interiores. El servidor obtiene el autor de la sesión y persiste su hora en Firestore como Timestamp en `rooms/{roomId}/messages/{id}`. El evento entrega la hora en formato ISO UTC.

El ack exitoso contiene `{ ok: true, data: { id } }`. La interfaz puede reconciliar el mensaje pendiente con el evento usando ese ID. Para reintentar un envío sin confirmación, reutilizar el mismo `clientMessageId` (por ejemplo, un UUID creado al redactar). En la misma sala y para el mismo autor, repetir el ID y texto devuelve el ID guardado sin volver a emitir; reutilizarlo con otro texto devuelve un error.

Los errores usan `{ ok: false, error: { code, message, fields } }`. Los códigos son `VALIDATION_ERROR` para datos inválidos, `FORBIDDEN` si el socket no pertenece al canal, `ROOM_NOT_FOUND` si la sala desapareció o está en eliminación y `DATABASE_ERROR` si falla la persistencia. Un handshake sin sesión ya se rechaza con `connect_error`.

```js
// Ejecutar después del ack exitoso de room:join.
socket.on('chat:message', message => console.log(message.author.name, message.text));
const draft = { roomId, text: 'Hola, grupo', clientMessageId: crypto.randomUUID() };
socket.timeout(5000).emit('chat:send', draft, (timeout, ack) => {
  if (timeout || !ack.ok) return console.log('Pendiente de reintento', draft);
  console.log('Guardado', ack.data.id);
});
```

## US-11 · Integración del historial y del chat en vivo

1. Registrar el listener de `chat:message` antes de solicitar `room:join`. Tras el ack de ingreso, pedir `GET /api/rooms/{id}/messages` a la API REST con el token de sesión. Conservar los eventos de la sala recibidos mientras llega la respuesta.
2. Leer `data.messages`, ya en orden cronológico. Cada entrada comparte con `chat:message` los campos `id`, `roomId`, `author`, `text` y `createdAt`. Combinar por ID dentro de la sala, incluyendo el mensaje propio. Para fechas iguales, respetar el orden por ID del historial.
3. Si `data.hasMore` es verdadero, usar `data.nextBefore` en `?before=...` para pedir la página anterior e insertarla al principio conservando la posición de lectura. El límite por defecto y máximo es 50.
4. Al cambiar de sala, descartar las respuestas pendientes de la sala anterior. Si falla la consulta, mantener activa la suscripción y permitir reintentar el cursor. Al reconectar, volver a unirse y reconciliar desde la página más reciente; si hicieron falta más de 50 mensajes, seguir paginando hasta encontrar un ID conocido o agotar el historial.
