# TS-10 · Prueba de estabilidad de la llamada

Objetivo: demostrar que una sala aguanta **4 personas durante 10 minutos** alternando micrófono, cámara y pantalla sin caídas, y que todos ven los mismos estados. Se hace en dos partes: una automática (servidor) y una manual con video (navegadores reales).

## 1. Prueba automática del servidor (`npm run soak`)

Simula 4 participantes contra el servidor publicado. Cada 2 s alguien cambia micrófono o cámara, cada minuto la pantalla pasa a la siguiente persona y cada 5 s se mide la latencia. Al final comprueba que los 4 ven exactamente el estado que publicó cada uno y quién presenta.

1. Crea 4 cuentas de prueba en la aplicación publicada (no uses cuentas reales) y una sala. Copia su ID.
2. En tu `.env` local (nunca en el repositorio) define:

   ```bash
   SOAK_URL=https://<realtime>.onrender.com
   SOAK_ROOM_ID=ABCD2345
   SOAK_MINUTES=10
   SOAK_FIREBASE_API_KEY=<la misma clave pública de VITE_FIREBASE_API_KEY>
   SOAK_ACCOUNTS=correo1:clave1;correo2:clave2;correo3:clave3;correo4:clave4
   ```

   Como alternativa a las cuentas, `SOAK_TOKENS=<idToken1>,<idToken2>,…` (vencen en 1 hora).
3. Ejecuta `npm run soak`. Cada minuto imprime el avance y al final una tabla:

   | Dato | Qué esperar |
   |---|---|
   | Cambios de micrófono/cámara | ≈ 300 en 10 min |
   | Turnos de pantalla | 10 |
   | Latencia media / máxima | Media < 300 ms en Render Free |
   | Caídas / Reconexiones | 0 / 0, o las mismas cantidades si hubo un corte de red |
   | Errores de ack · Estados distintos al final | 0 · 0 |

   Termina con `SESIÓN ESTABLE` (código de salida 0) o `SESIÓN CON FALLAS` y la lista de diferencias. Guarda la salida como evidencia (`S5_BE_prueba-estabilidad.txt`).

En CI corre la misma sesión en versión corta (`tests/stability.test.ts`), incluido un corte de red a mitad de la prueba.

> Render Free duerme el servicio tras 15 min sin tráfico: abre `/health` un minuto antes para despertarlo.

## 2. Sesión manual con video (evidencia S5-C07)

Participantes: 4 personas en **al menos 3 dispositivos distintos** (por ejemplo, 2 computadores y 2 celulares), idealmente una de ellas con datos móviles para probar TURN.

| Minuto | Acción | Qué se verifica |
|---|---|---|
| 0–1 | Entran los 4 a la misma sala. | Todos se ven y se escuchan. |
| 1–3 | Cada persona silencia y reactiva el micrófono 3 veces, luego la cámara 3 veces. | Los demás ven el ícono tachado al instante; la llamada no se corta. |
| 3–4 | La persona 4 sale y vuelve a entrar mientras la 1 tiene el micrófono silenciado. | Al volver, la 4 ve el micrófono de la 1 tachado desde el primer momento (llegada tardía). |
| 4–8 | La pantalla pasa por los 4 (1 min cada uno). Una vez se detiene desde la aplicación y otra desde el botón del navegador. | Todos ven la pantalla y, si quien presenta tiene la cámara encendida, también su cámara. |
| 8–9 | Dos personas presentan al mismo tiempo; luego una de ellas deja de presentar. | Todos ven las dos pantallas; al terminar una, la otra sigue visible. |
| 9–10 | Quien presenta cierra la pestaña. | La presentación termina sola para los demás. |

Durante la sesión, una persona deja abierto `https://<realtime>.onrender.com/health` y lo recarga: `activeSockets`, `activeRooms` y `presenting` deben cuadrar con lo que pasa en la sala. Al final, revisa los logs de Render del servicio realtime y busca líneas `[WebRTC] Conexión fallida` o `Conexión interrumpida`. Si aparece alguna, abre un issue con la hora, la sala y los dispositivos.

Graba la pantalla de una de las personas con el reloj visible. Nombre sugerido: `S5_BE_sesion-4-personas-10min.mp4`.

## 3. Qué hace el servidor para que la llamada no se caiga

- Solo difunde un estado si cambió, así que alternar muchas veces no genera tráfico de más.
- El estado y la presentación viven en memoria por conexión. Se borran solos al salir, cambiar de sala, desconectarse o eliminar la sala: nunca queda una presentación colgada.
- Si se cae el socket, Socket.IO reconecta, el cliente vuelve a la sala y publica su estado; los demás lo ven de nuevo.
- Cada conexión entre pares que falla queda en los logs (`webrtc:connection-state`) con el tipo de candidato ICE, para saber si faltó TURN.
- Límite de 6 conexiones por sala (`ROOM_FULL`), para que la malla P2P no sature los celulares.
