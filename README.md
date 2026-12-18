# ⚡ Salón de Estudio Colaborativo — Backend Realtime

Servidor de tiempo real en **Node.js + TypeScript** con **Socket.IO**: chat en vivo, presencia de sala y señalización WebRTC (audio, video y pantalla). Toda conexión exige el **ID token de Firebase** del usuario, verificado con **Firebase Admin SDK**. Se despliega en **Render** con Docker.

Forma parte de una arquitectura de 3 proyectos independientes: `FrontEnd` (Vercel), `BackEnd` (API REST) y `backend-realtime` (este repositorio).

| Sprint | Estado |
|---|---|
| 0 | Servidor Socket.IO base, health check, contrato de errores (TS-05) |
| 1 | **Handshake autenticado** con Firebase, CORS restringido, catálogo de eventos v0.1, pruebas y CI |
| 2 → 5 | Salas y chat (TS-02), presencia y reconexión (TS-09), señalización WebRTC (TS-03), estados de media |
| 6 | Límite de chat por usuario (TS-11) y [cierre técnico y despliegue](https://github.com/miniproyecto-2PI/BackEnd/blob/main/docs/sprint-6-cierre-tecnico.md) (TS-12) |

---

## 🏛️ Rol en la arquitectura

```
[ Frontend (React, Vercel) ]
        │  Socket.IO  ·  auth: { token: <ID token de Firebase> }
        ▼
┌──────────────────────────────────────────────┐
│ backend-realtime                              │
│  1. CORS: solo orígenes de CORS_ORIGIN        │
│  2. io.use(): verifica el ID token (Admin SDK)│ ➔ rechaza con connect_error UNAUTHENTICATED
│  3. Eventos: ping, join-room, …               │ ➔ acks { ok, data } / { ok:false, error }
└──────────────────────────────────────────────┘
```

---

## 📚 Catálogo de eventos

El [catálogo de eventos](docs/EVENTOS_TIEMPO_REAL.md) reúne los contratos de chat, presencia, reconexión, WebRTC y estados de medios.

El frontend presenta el ID token de Firebase de su sesión en el handshake. El siguiente ejemplo usa `obtenerIdToken()` como la función del cliente que devuelve el token vigente.

```ts
import { io } from 'socket.io-client';

const socket = io(import.meta.env.VITE_REALTIME_URL, {
  // función: se vuelve a llamar en cada reconexión, así el token siempre está vigente
  auth: async (cb) => cb({ token: await obtenerIdToken() }),
});
socket.on('connect_error', (err) => console.log(err.data?.code, err.data?.message));
```

---

## 📦 Requisitos

- **Node.js 20** o superior (la imagen Docker y la CI usan Node 20) y **npm 10** o superior.
- **Docker** (opcional).
- Credenciales del **mismo proyecto de Firebase** que usa el Backend API.

---

## 📂 Estructura

```bash
backend-realtime/
├── .github/workflows/ci.yml       # Lint, tipos, build, pruebas y docker build en cada PR
├── docs/EVENTOS_TIEMPO_REAL.md    # Catálogo de eventos (fuente única)
├── docs/PRUEBA_ESTABILIDAD.md     # TS-10: protocolo de 4 personas / 10 min y npm run soak
├── scripts/                       # seed:verify (TS-08) y soak (TS-10)
├── Dockerfile · render.yaml
├── eslint.config.mjs · vitest.config.ts · tsconfig.test.json
├── tests/                         # Vitest + socket.io-client + Supertest (sin Firebase)
└── src/
    ├── server.ts                  # Punto de entrada: listen y apagado controlado
    ├── realtime.ts                # createRealtimeServer(deps): Express + Socket.IO + auth
    ├── app.ts                     # Express: CORS, Swagger, health, 404
    ├── config/                    # env.ts, firebase.ts (Admin SDK, solo Auth), cors.ts
    ├── services/token.verifier.ts # Verificación del ID token (inyectable)
    ├── sockets/                   # authMiddleware.ts (handshake), socketHandler.ts (eventos)
    ├── docs/swagger.ts            # Swagger UI en /api/docs
    ├── middlewares/errorHandler.ts
    ├── routes/health.routes.ts
    └── types/                     # errors.types.ts, auth.types.ts
```

---

## 🔑 Variables de entorno

```bash
cp .env.example .env
```

| Variable | Obligatoria | Descripción |
|---|---|---|
| `NODE_ENV` · `PORT` · `HOST` | No | Por defecto `development` · `4000` · `0.0.0.0` (Render inyecta `PORT`) |
| `CORS_ORIGIN` | **Sí en producción** | Orígenes permitidos (HTTP y Socket.IO), separados por coma. `*` **no** se acepta; se admite `*` dentro de un segmento del host para previews de Vercel |
| `FIREBASE_SERVICE_ACCOUNT_KEY` | Una de las opciones | JSON de la cuenta de servicio en una línea (**recomendado en Render**) |
| `FIREBASE_PROJECT_ID` + `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY` | Una de las opciones | Credenciales por separado |
| `FIREBASE_SERVICE_ACCOUNT_PATH` | Una de las opciones | Ruta a un JSON local (ignorado por git) |
| `FIREBASE_AUTH_EMULATOR_HOST` | No | Emulador local de Firebase Auth |
| `FIRESTORE_EMULATOR_HOST` | Para pruebas con emulador | Dirección del emulador de Firestore si se ejecuta el flujo de salas y chat con datos de prueba |
| `ICE_STUN_URLS` | Según la red | URLs STUN separadas por coma |
| `ICE_TURN_URLS` | Para retransmisión entre redes restrictivas | URLs TURN separadas por coma |
| `ICE_TURN_SECRET` | Para coturn con credenciales temporales | Secreto compartido del relay. Usa este modo o el par de credenciales fijas |
| `ICE_TURN_USERNAME` + `ICE_TURN_PASSWORD` | Para TURN con credenciales fijas | Usuario y contraseña del relay, por ejemplo con ExpressTURN |

Sin credenciales el servidor arranca y `/health` responde, pero **todas** las conexiones Socket.IO se rechazan con `SERVICE_UNAVAILABLE`.

---

## 🚀 Ejecución local

```bash
npm install
npm run dev        # http://localhost:4000 con recarga automática
npm run build && npm start
curl http://localhost:4000/health
```

---

## 🐳 Docker

Para levantar los tres servicios, usa el Compose de BackEnd siguiendo la [guía de cierre técnico](https://github.com/miniproyecto-2PI/BackEnd/blob/main/docs/sprint-6-cierre-tecnico.md). Para ejecutar solo Realtime, desde este repositorio:

```bash
docker build -t backend-realtime .
docker run -p 4000:4000 --env-file .env backend-realtime
```

Con este comando usa las credenciales de Firebase como variables de entorno. Si eliges `FIREBASE_SERVICE_ACCOUNT_PATH`, monta el JSON como archivo de solo lectura y usa su ruta dentro del contenedor, como hace el Compose.

---

## 🧪 Pruebas, lint y CI

```bash
npm test             # Vitest: levanta Socket.IO real en un puerto libre
npm run test:watch
npm run lint
npm run typecheck    # tipos de src/ y tests/
```

Las pruebas no usan Firebase: inyectan un verificador de tokens en memoria ([tests/helpers.ts](tests/helpers.ts)).

| Archivo | Qué comprueba |
|---|---|
| `tests/handshake.test.ts` | Sin token, token alterado o vencido → `UNAUTHENTICATED`; token por `auth.token`, `auth()` o `Authorization: Bearer`; `socket.data.user`; `SERVICE_UNAVAILABLE` |
| `tests/events.test.ts` | `ping` (ack y `pong`), `join-room` válido e inválido con el formato de ack TS-05 |
| `tests/chat.test.ts` | Validación del mensaje, envío en la sala y límite compartido entre las conexiones de un usuario |
| `tests/http.test.ts` | Health, 404 TS-05, CORS de HTTP y del transporte de Socket.IO, Swagger |

**CI:** [.github/workflows/ci.yml](.github/workflows/ci.yml) corre `npm ci`, lint, typecheck, build, pruebas y `docker build` en cada pull request y push a `main`/`develop`.

---

## ☁️ Despliegue en Render

1. *New Web Service* conectado a `miniproyecto-2PI/backend-realtime`, runtime **Docker** (o usar `render.yaml`).
2. **Health Check Path:** `/health`.
3. Variables de entorno:
   - `NODE_ENV=production`, `HOST=0.0.0.0` (Render asigna `PORT`)
   - `CORS_ORIGIN` = URL del frontend en Vercel
   - `FIREBASE_SERVICE_ACCOUNT_KEY` = JSON de la cuenta de servicio (**mismo proyecto que el Backend API**)
   - `ICE_STUN_URLS` y configuración de TURN según la tabla de variables. Valida la llamada entre dos redes durante el cierre.

---

## 📖 Swagger

- **Swagger UI:** `/api/docs` (`/docs` y `/api-docs` redirigen aquí) · **JSON:** `/api/docs.json`.
- OpenAPI describe solo HTTP (health). La autenticación del handshake y los eventos se resumen en la descripción del Swagger y se documentan completos en [docs/EVENTOS_TIEMPO_REAL.md](docs/EVENTOS_TIEMPO_REAL.md).

---

## 🛡️ Contrato de errores (TS-05)

| Canal | Formato |
|---|---|
| HTTP | `{ "error": { "code", "message", "fields" } }` |
| Ack de eventos | `{ "ok": false, "error": { "code", "message", "fields" } }` · éxito: `{ "ok": true, "data": { … } }` |
| Handshake rechazado | `connect_error` con `err.data = { code: 'UNAUTHENTICATED' \| 'SERVICE_UNAVAILABLE', message, fields: null }` |

## TS-08 · Verificar los usuarios de demostración

Con Auth y Firestore Emulator iniciados y `npm run seed:reset` ejecutado en BackEnd, configura este servicio con el proyecto `demo-estudiemos`, `FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099` y `FIRESTORE_EMULATOR_HOST=127.0.0.1:8085`. En el `.env` local configura las mismas variables `SEED_A_EMAIL`, `SEED_A_PASSWORD`, `SEED_B_EMAIL`, `SEED_B_PASSWORD`, `SEED_C_EMAIL` y `SEED_C_PASSWORD` de la API.

Ejecuta `npm ci` y `npm run dev`. Desde otra terminal de este repositorio ejecuta **`npm run seed:verify`** con las salas libres. La verificación inicia sesión contra el emulador para cada usuario, une A y B a DEMB3333 y C a DEMA2222, comprueba los participantes y cierra los sockets. Puedes usar DEMC4444 para probar el historial de 120 mensajes mediante la API.

## TS-10 · Prueba de estabilidad

`npm run soak` simula 4 participantes durante 10 minutos contra el servidor publicado: alternan micrófono, cámara y pantalla, miden la latencia y al final comprueban que todos vean los mismos estados. Configuración, resultado esperado y el protocolo manual con video en **[docs/PRUEBA_ESTABILIDAD.md](docs/PRUEBA_ESTABILIDAD.md)**.
