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
| 0.8 | 2026-12-04 | Sprint 5 | Registro de conexiones entre pares: `webrtc:connection-state` (TS-10) |
| 0.9 | 2026-12-10 | Sprint 5 | Varios presentadores por sala: `presenters` en `media:states` y en el ack de `screen:start`/`screen:stop`; se retira `SCREEN_BUSY` (US-14) |
| 1.0 | 2026-12-11 | Sprint 5 | Reconexión sin cortar la llamada: espera de 20 s antes de anunciar la salida por caída de red, `previousPeerId` en `room:join`, `resumedFrom` en `room:peers` y evento `room:peer-replaced` (TS-10) |
| 1.0.1 | 2026-12-11 | Sprint 5 | Si la misma persona entra de nuevo sin `previousPeerId` (recarga), la salida de su conexión en espera se anuncia al instante (TS-10) |
| 1.1 | 2026-12-13 | Sprint 6 | Cuota por usuario en `chat:send` y ack `TOO_MANY_REQUESTS` (TS-11) |

### Conexión y acuses

El cliente envía el ID token de Firebase de su sesión en `auth.token` o mediante `Authorization: Bearer <token>`. El servidor verifica el token en el handshake. Si la sesión falta o es inválida, el cliente recibe `connect_error` con `err.data.code = 'UNAUTHENTICATED'`. Si el proveedor de autenticación está indisponible, recibe `SERVICE_UNAVAILABLE`.

Los eventos con ack devuelven `{ ok: true, data }` o `{ ok: false, error: { code, message, fields } }`.

| Evento | Emisor → destinatario | Datos |
|---|---|---|
| `ping` | Cliente → servidor | Sin payload. Ack con `{ serverTime, uid }` en `data`. |
| `pong` | Servidor → cliente que hizo ping | Se emite cuando `ping` llega sin función de ack. Lleva la misma respuesta que el ack. |

### TS-03 · Señalización WebRTC

La presencia sigue deduplicada por `uid`; para WebRTC, cada pestaña/dispositivo unido tiene un `peerId` efímero (su ID de Socket.IO). Al reconectar hay que descartar conexiones anteriores y usar el nuevo snapshot. El transporte multimedia no pasa por Socket.IO.

| Evento | Canal | Datos |
|---|---|---|
| `room:peers` | Servidor → socket que ingresa | `{ roomId, peers: [{ peerId, uid }] }`, incluido el socket propio. |
| `room:peer-joined` | Servidor → otros sockets | `{ roomId, peer: { peerId, uid } }` por cada conexión nueva. |
| `room:peer-left` | Servidor → otros sockets | `{ roomId, peerId }` por cambio de sala o desconexión. Cerrar ese RTCPeerConnection. Si la conexión se cayó por la red, llega después de la espera de reconexión (ver TS-10). |
| `room:peer-replaced` | Servidor → otros sockets | `{ roomId, previousPeerId, peer: { peerId, uid, media } }`. La misma persona volvió tras una caída de red con un socket nuevo. **No cerrar** el RTCPeerConnection: solo cambiar su clave de `previousPeerId` a `peer.peerId`. El audio y el video siguen sin cortes. |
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
| `room:join` (alias `join-room`) | Cliente | Servidor | ID o `{ roomId, previousPeerId? }`. Confirma el ingreso con ack después de validar la sala. `previousPeerId` es el `socket.id` que tenía el cliente antes de perder la conexión (también se acepta en `auth.previousPeerId` del handshake). |
| `room:leave` | Cliente | Servidor | `{ roomId }`; ack opcional `{ roomId, left }`. Es idempotente; cancela un ingreso pendiente para ese ID sin desconectar el socket. |
| `room:participants` | Servidor | Socket que ingresa o vuelve | `{ roomId, participants: [{ uid, name, avatar }] }`. Reemplaza la lista local. |
| `room:user-joined` | Servidor | Otros sockets de la sala | `{ roomId, participant: { uid, name, avatar } }` al entrar la primera conexión del usuario. |
| `room:user-left` | Servidor | Otros sockets de la sala | Mismo formato al salir la última conexión del usuario por salida explícita, desconexión o cambio de sala. |
| `room:updated` | Servidor | Sala | `{ roomId, name }`. Actualiza el nombre. |
| `room:deleted` | Servidor | Sala o socket que intenta volver | `{ roomId }`. Mostrar aviso, descartar la sala activa y volver al dashboard. |
| `room:error` | Servidor | Sala afectada o socket que intenta volver | `{ roomId, code }`. En caso de error al observar o recuperar la sala, permitir reintentar. |
| `chat:send` | Cliente unido | Servidor | `{ roomId, text, clientMessageId? }`. Ack con ID persistido o error. El límite es de 10 envíos válidos en una ventana de 10 segundos desde el primer envío, por usuario y compartido entre sus conexiones. El servidor responde `TOO_MANY_REQUESTS` al excederlo, sin guardar ni difundir el mensaje. |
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
y restablecer la red antes de 20 s. El otro recibe `room:peer-replaced` (o `room:peer-joined`
si el cliente no envió `previousPeerId`) y no ve ninguna salida. El cliente recuperado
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

La pantalla viaja por WebRTC como **una pista de video aparte de la cámara**. Al crear cada conexión entre pares, quien inicia reserva tres transceptores fijos (audio, cámara y pantalla); al presentar, el navegador pone la pantalla en su transceptor con `replaceTrack`, **sin renegociar**, y al terminar lo deja vacío. Por eso empezar o dejar de presentar no corta la llamada. El servidor reenvía `webrtc:offer`/`webrtc:answer` sin cambios, como siempre. Así, quien presenta puede tener la cámara encendida y los demás ven ambas. El servidor solo coordina **quién presenta**. Desde la versión 0.9 **varias personas pueden presentar a la vez**: el servidor guarda en memoria las presentaciones por sala y por `peerId` (una por conexión, en orden de inicio) y quita solo la de esa conexión cuando se detiene, sale de la sala, cambia de sala, se desconecta o la sala se elimina.

| Evento | Emisor → destinatario | Datos |
|---|---|---|
| `screen:start` | Cliente unido → servidor | `{ roomId }`. Conserva micrófono y cámara y marca `screenEnabled: true`. Ack `{ ok: true, data: { roomId, presenting: true, presenter, presenters } }`; `presenter` es la presentación propia. Repetirlo no cambia nada. |
| `screen:stop` | Cliente unido → servidor | `{ roomId }`. Ack `{ ok: true, data: { roomId, presenting: false, presenter, presenters } }`, donde `presenter` es la primera presentación que sigue en la sala o `null`. Es idempotente y no detiene la presentación de otra persona. |
| `screen:started` | Servidor → toda la sala, incluido quien presenta | `{ roomId, presenter: { peerId, uid, name, startedAt } }`. Agregar esa presentación a la vista y anunciar «<name> está presentando» en la región `aria-live`. |
| `screen:stopped` | Servidor → toda la sala | `{ roomId, presenter, reason }`. `reason` es `stopped` (lo detuvo desde la aplicación o el navegador) o `left` (salió o perdió la conexión). Quitar **solo** esa presentación (por `presenter.peerId`) y anunciarlo. |
| `media:states` | Servidor → socket que ingresa | Incluye `presenters: [{ peerId, uid, name, startedAt }]` (`[]` si nadie presenta) y `presenter` (el primero o `null`, por compatibilidad). La presencia del arreglo indica que la sala admite varias presentaciones. |

Publicar `media:state-changed` con `screenEnabled: true` o `false` equivale a `screen:start` o `screen:stop`, así que el fin desde el botón del navegador (evento `ended` de la pista) puede usar cualquiera de los dos. Cada cambio también se emite como `media:state-changed` con `screenEnabled`; `room:peer-media` lleva `media.screenEnabled` por conexión.

Errores del ack: `VALIDATION_ERROR` si falta el ID de sala y `FORBIDDEN` si el socket no está en ella. **`SCREEN_BUSY` ya no se emite** (existió en la versión 0.7, cuando solo se admitía un presentador). Cancelar el selector o no tener soporte (celular) se resuelve en el cliente: no se emite nada.

```ts
async function presentar() {
  // Si la persona cancela el selector, getDisplayMedia falla y la sala no cambia.
  const pantalla = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
  const pista = pantalla.getVideoTracks()[0];
  const ack = await socket.timeout(5000).emitWithAck('screen:start', { roomId });
  if (!ack.ok) { pista.stop(); return anunciar(ack.error.message); }
  await transceptorPantalla.sender.replaceTrack(pista); // canal propio, sin renegociar
  pista.onended = () => { transceptorPantalla.sender.replaceTrack(null); socket.emit('screen:stop', { roomId }); };
}
socket.on('media:states', ({ presenters }) => pintarPresentaciones(presenters));
socket.on('screen:started', ({ presenter }) => agregarPresentacion(presenter));
socket.on('screen:stopped', ({ presenter }) => quitarPresentacion(presenter.peerId));
```

Orden recomendado (el del ejemplo): abrir primero el selector y emitir `screen:start` solo cuando ya hay pista.

Pruebas: `tests/screen-share.test.ts` (inicio y fin para toda la sala, fin por estado de medios, varias presentaciones a la vez con cámara encendida, quitar solo el `peerId` que se detiene o se desconecta, llegada tardía, liberación al salir, cambiar de sala, desconectarse o eliminar la sala).

### TS-10 · Estabilidad y registro de conexiones

| Evento | Emisor → destinatario | Datos |
|---|---|---|
| `webrtc:connection-state` | Cliente unido → servidor | `{ roomId, peerId, state, candidateType?, restarts? }`. `state`: `connecting`, `connected`, `disconnected`, `failed` o `closed` (el `connectionState` del `RTCPeerConnection`). `candidateType`: `host`, `srflx`, `prflx` o `relay` (el del par ICE elegido). `restarts`: reinicios ICE hechos, 0 a 100. Ack `{ ok: true, data: { logged } }`. |

El servidor deja una línea en los logs de Render por cada reporte: `failed` como error, `disconnected` como advertencia y el resto como información. Por ejemplo: `[WebRTC] Conexión fallida: uid=… de=<peerId> para=<peerId> sala=8K4M9Q2T candidato=relay reinicios=1`. Solo acepta valores de listas cerradas (nada de texto libre) y como máximo 30 reportes por socket por minuto; los demás responden `logged: false`. Al arrancar también registra si hay TURN configurado (sin mostrar credenciales). Las señales que no encuentran destinatario no se registran: pasan normalmente cuando alguien sale durante la negociación.

```ts
pc.onconnectionstatechange = () => {
  socket.emit('webrtc:connection-state', { roomId, peerId: remoto, state: pc.connectionState, restarts });
};
```

Recuperación: si una conexión pasa a `failed`, el cliente que inició la oferta crea una nueva con `iceRestart: true` y pide otra vez `webrtc:config` si las credenciales TURN vencieron.

**Caída del socket sin cortar la llamada (versión 1.0).** El audio y el video viajan entre navegadores, no por el socket. Por eso una caída del socket no debe cerrar los RTCPeerConnection:

1. Si el socket se cae por la red (`transport close`, `transport error`, `ping timeout`), el servidor **espera 20 s** antes de emitir `room:peer-left`/`room:user-left`. Mientras tanto guarda su estado de medios y su presentación. Salir de la sala (`room:leave`), cerrar la pestaña o desconectar a propósito se anuncia al instante, como antes.
2. El cliente no cierra sus conexiones entre pares al perder el socket. Al reconectar envía `room:join` con `{ roomId, previousPeerId }` (su `socket.id` anterior).
3. Si llega a tiempo, el servidor responde `room:peers` con `resumedFrom: previousPeerId`, conserva su estado y su presentación con el peerId nuevo, y avisa a los demás `room:peer-replaced`. Nadie renegocia. Si la conexión anterior seguía medio abierta, el servidor la cierra sin anunciar salida.
4. Si no llega a tiempo, a los 20 s se anuncia su salida (`room:peer-left`, `screen:stopped` con `reason: 'left'` y `room:participant-updated` o `room:user-left`). Si la misma persona entra **sin** `previousPeerId` (recargó la página o abrió otra pestaña; Firefox a veces no alcanza a enviar `room:leave` al recargar), sus conexiones en espera en esa sala ya no van a volver: su salida se anuncia **al instante** y entra como conexión nueva (`room:peer-joined`). Así nadie sigue reproduciendo una conexión muerta. Sin `resumedFrom`, el cliente cierra sus conexiones anteriores y negocia de nuevo.

Solo se acepta `previousPeerId` del mismo usuario y la misma sala. Pruebas: `tests/reconnect.test.ts`. Protocolo de prueba de 10 minutos y script `npm run soak`: [PRUEBA_ESTABILIDAD.md](PRUEBA_ESTABILIDAD.md).
