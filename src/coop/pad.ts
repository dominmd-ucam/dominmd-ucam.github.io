import './pad.css';
import { joinRoom, cleanCode, hasRelay, JoinError, type JoinFail, type Link, type HostMsg, type PadMsg } from './link';
import { GUEST_COLORS } from './colors';
import { gameSupport } from '../mode';

/** Mando táctil: joystick y botones que viajan al PC 10 veces por segundo (y al instante cuando cambian). */
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
const code = cleanCode(params.get('sala') ?? '');
const kind = params.get('enlace') === 'local' ? 'local' : 'peer';
const msg = $('msg'), go = $<HTMLButtonElement>('go'), solo = $<HTMLButtonElement>('solo'), nameIn = $<HTMLInputElement>('name');
const goLabel = go.innerHTML;

let color = GUEST_COLORS[Math.floor(Math.random() * GUEST_COLORS.length)];
try { nameIn.value = localStorage.getItem('pad-name') ?? ''; color = localStorage.getItem('pad-color') ?? color; } catch { /* ignorar */ }
const colors = $('colors');
for (const c of GUEST_COLORS) {
  const b = document.createElement('button');
  b.style.background = c; b.setAttribute('role', 'radio'); b.setAttribute('aria-label', c);
  b.setAttribute('aria-checked', String(c === color));
  b.addEventListener('click', () => { color = c; colors.querySelectorAll('button').forEach((o) => o.setAttribute('aria-checked', String(o === b))); });
  colors.append(b);
}
if (!code) { msg.textContent = 'Falta el código de sala: escanea el QR que sale en el PC.'; go.disabled = solo.disabled = true; }
const support = gameSupport();
if (!support.ok) { solo.disabled = true; solo.querySelector('small')!.textContent = support.reason ?? 'Este móvil no puede mover la isla 3D'; }

let link: Link<HostMsg, PadMsg> | null = null;
const st = { x: 0, y: 0, s: false, j: 0, k: 0, e: 0 };
let wantOut = false, timer = 0, lock: { release(): Promise<void> } | null = null;
const send = () => link?.send({ t: 'in', ...st });
const buzz = (ms: number) => navigator.vibrate?.(ms);

/** Qué decirle al invitado según lo que falló. Ya no se culpa al QR cuando el problema es la red. */
const ADVICE: Record<JoinFail, string> = {
  broker: 'El móvil no llega al servidor de enlace. Comprueba que tiene internet y vuelve a intentarlo.',
  missing: `La sala ${code} ya no está abierta en el PC. Abre «Invitar jugadores» en el PC y escanea el QR que salga.`,
  p2p: hasRelay
    ? 'El móvil encuentra la partida pero no consigue conectarse con el PC. Prueba con la misma wifi que el PC.'
    : 'El móvil encuentra la partida pero vuestras redes no dejan conectar directo (pasa con datos móviles). Conecta el móvil a la misma wifi que el PC y vuelve a intentarlo.',
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function connect() {
  go.disabled = true;
  // la conexión directa a veces falla a la primera; y si el PC estaba reconectando con el broker, la sala vuelve enseguida
  const tries = 3;
  for (let i = 1; ; i++) {
    msg.textContent = i === 1 ? 'Conectando con la isla…' : `Conectando con la isla… (intento ${i} de ${tries})`;
    try { link = await joinRoom(kind, code); break; }
    catch (e) {
      const why: JoinFail = e instanceof JoinError ? e.why : 'broker';
      if (i < tries && !wantOut) { await sleep(why === 'missing' ? 3000 : 1500); continue; }
      msg.textContent = ADVICE[why]; go.innerHTML = '<b>Reintentar</b><small>Usar de mando</small>'; go.disabled = false; return;
    }
  }
  go.innerHTML = goLabel;
  link.onMessage = (m) => {
    if (m.t === 'dentro') {
      $('join').hidden = true; $('ctrl').hidden = false;
      $('dot').style.background = m.color; $('who').textContent = `J${m.n + 1}`; $('state').textContent = 'En la isla'; buzz(60);
    } else if (m.t === 'lleno') { msg.textContent = 'La partida está llena (máximo 4 invitados).'; wantOut = true; }
    else if (m.t === 'fuera') { wantOut = true; msg.textContent = 'El anfitrión ha cerrado tu mando.'; }
    else if (m.t === 'estado') { $('crouch').classList.toggle('on', m.crouch); $<HTMLButtonElement>('act').disabled = !m.act; $('act').textContent = m.act || 'Coger'; $('state').textContent = m.swim ? 'Nadando' : m.crouch ? 'Agachado' : 'En la isla'; }
  };
  link.onClose = () => {
    link = null; clearInterval(timer);
    $('join').hidden = false; $('ctrl').hidden = true; go.disabled = false;
    if (!wantOut) { msg.textContent = 'Se perdió la conexión. Reintentando…'; setTimeout(() => { if (!link) void connect(); }, 2000); }
  };
  link.send({ t: 'hola', name: nameIn.value.trim() || 'Invitado', color });
  clearInterval(timer);
  timer = window.setInterval(send, 100);
}

const remember = () => { try { localStorage.setItem('pad-name', nameIn.value.trim()); localStorage.setItem('pad-color', color); } catch { /* ignorar */ } };
/* jugar en el propio móvil: se abre la isla completa, que entra en la sala como jugador con su pantalla (src/coop/guest.ts) */
solo.addEventListener('click', () => {
  remember();
  const u = new URL('./', location.href);
  u.searchParams.set('modo', '3d');
  u.searchParams.set('unirse', code);
  if (kind === 'local') u.searchParams.set('enlace', 'local');
  const forced = params.get('q'); // nivel de gráficos forzado (pruebas): pasa a la isla
  if (forced) u.searchParams.set('q', forced);
  location.href = u.href;
});
go.addEventListener('click', () => {
  remember();
  wantOut = false;
  void document.documentElement.requestFullscreen?.().catch(() => {});
  void (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen').then((l) => { lock = l; }).catch(() => {});
  void connect();
});
$('exit').addEventListener('click', () => { wantOut = true; link?.send({ t: 'adios' }); link?.close(); void lock?.release(); });
$('look').addEventListener('click', () => { link?.send({ t: 'look' }); buzz(20); });
addEventListener('pagehide', () => link?.send({ t: 'adios' }));

/* joystick: se toca en cualquier punto del recuadro y la base aparece bajo el dedo */
const stick = $('stick'), base = $('base'), knob = $('knob');
let sid = -1, ox = 0, oy = 0, runHeld = false;
const R = 60;
stick.addEventListener('pointerdown', (e) => {
  if (sid >= 0) return;
  sid = e.pointerId; stick.setPointerCapture(sid);
  const r = stick.getBoundingClientRect();
  ox = e.clientX; oy = e.clientY;
  base.style.left = `${ox - r.left}px`; base.style.top = `${oy - r.top}px`;
});
stick.addEventListener('pointermove', (e) => {
  if (e.pointerId !== sid) return;
  const dx = e.clientX - ox, dy = e.clientY - oy, len = Math.hypot(dx, dy), k = len > R ? R / len : 1;
  knob.style.transform = `translate(${dx * k}px, ${dy * k}px)`;
  st.x = (dx * k) / R; st.y = -(dy * k) / R;
  const over = len > R * 1.5;
  stick.classList.toggle('sprint', over);
  st.s = runHeld || over;
  send();
});
const release = (e: PointerEvent) => {
  if (e.pointerId !== sid) return;
  sid = -1; st.x = st.y = 0; st.s = runHeld;
  knob.style.transform = ''; base.style.left = base.style.top = ''; stick.classList.remove('sprint');
  send();
};
stick.addEventListener('pointerup', release);
stick.addEventListener('pointercancel', release);

const tap = (id: string, fn: () => void) => $(id).addEventListener('pointerdown', (e) => { e.preventDefault(); fn(); send(); });
tap('jump', () => { st.j++; buzz(25); });
tap('act', () => { st.e++; buzz(25); });
tap('crouch', () => { st.k++; buzz(15); });
const run = $('run');
run.addEventListener('pointerdown', (e) => { e.preventDefault(); runHeld = true; st.s = true; run.classList.add('on'); send(); });
for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) run.addEventListener(ev, () => { runHeld = false; st.s = false; run.classList.remove('on'); send(); });
addEventListener('contextmenu', (e) => e.preventDefault());
