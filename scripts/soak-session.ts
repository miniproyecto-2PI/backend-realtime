// TS-10: sesión de estabilidad de 4 personas contra el servidor publicado (o local).
// Uso: ver docs/PRUEBA_ESTABILIDAD.md. Las credenciales se leen del entorno; nunca del repositorio.
import 'dotenv/config';
import { runSoakSession } from './soak/session';

const env = (name: string, fallback?: string) => {
  const value = process.env[name]?.trim() || fallback;
  if (!value) throw new Error(`Falta la variable ${name} (ver docs/PRUEBA_ESTABILIDAD.md).`);
  return value;
};

async function signIn(apiKey: string, email: string, password: string): Promise<string> {
  const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }), signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Firebase rechazó el ingreso de ${email}.`);
  return ((await response.json()) as { idToken: string }).idToken;
}

function tokenSources(): Array<() => Promise<string>> {
  const fixed = process.env.SOAK_TOKENS?.split(',').map(token => token.trim()).filter(Boolean);
  if (fixed?.length) return fixed.map(token => async () => token);
  const apiKey = env('SOAK_FIREBASE_API_KEY');
  return env('SOAK_ACCOUNTS').split(';').map(entry => {
    const at = entry.indexOf(':');
    if (at < 1) throw new Error('SOAK_ACCOUNTS usa el formato correo:clave;correo:clave');
    const email = entry.slice(0, at).trim();
    const password = entry.slice(at + 1);
    return () => signIn(apiKey, email, password);
  });
}

async function main() {
  const minutes = Number(env('SOAK_MINUTES', '10'));
  const url = env('SOAK_URL', 'http://127.0.0.1:4000');
  const roomId = env('SOAK_ROOM_ID');
  const tokens = tokenSources();
  console.log(`TS-10 · ${tokens.length} participantes · sala ${roomId} · ${minutes} min · ${url}`);
  const report = await runSoakSession({
    url, roomId, tokens, durationMs: minutes * 60_000,
    log: line => console.log(`[${new Date().toISOString().slice(11, 19)}] ${line}`),
  });
  console.log('\nResultado de la sesión');
  console.table({
    Participantes: report.participants,
    'Duración (min)': minutes,
    'Cambios de micrófono/cámara': report.toggles,
    'Turnos de pantalla': report.screenTurns,
    'Latencia media (ms)': report.pings.avgMs,
    'Latencia máxima (ms)': report.pings.maxMs,
    Caídas: report.disconnects,
    Reconexiones: report.reconnects,
    'Errores de ack': report.ackErrors.length,
    'Estados distintos al final': report.mismatches.length,
  });
  [...report.ackErrors, ...report.mismatches].slice(0, 20).forEach(line => console.log('· ' + line));
  console.log(report.ok ? '\nSESIÓN ESTABLE' : '\nSESIÓN CON FALLAS');
  process.exitCode = report.ok ? 0 : 1;
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
