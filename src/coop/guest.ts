import './coop.css';
import * as THREE from 'three';
import type { Player, Controls } from '../player';
import { heightAt } from '../world/terrain';
import { GUEST_COLORS } from './colors';
import { joinRoom, cleanCode, JoinError, type JoinFail, type Link, type HostMsg, type PadMsg, type Mate } from './link';
import { Puppet, snapOf } from './puppet';
import { t as tl } from '../i18n';
import { afterReveal } from '../assets/loader';

/** Código de sala si esta pantalla entró por el QR para jugar en el propio móvil (`?unirse=CODIGO`). */
export function joinCode(): string {
  return cleanCode(new URLSearchParams(location.search).get('unirse') ?? '');
}

/** cada cuánto se manda al anfitrión cómo va nuestro personaje (15 veces por segundo) */
const SEND_MS = 66;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const ADVICE: Record<JoinFail, string> = {
  broker: tl('No se llega al servidor de enlace. Comprueba la conexión.', "Can't reach the link server. Check your connection."),
  missing: tl('La partida ya no está abierta. Pide al anfitrión que abra «Invitar» y escanea el QR nuevo.', 'The game is no longer open. Ask the host to open “Invite” and scan the new QR.'),
  p2p: tl('Se encuentra la partida pero no se puede conectar. Prueba en la misma wifi que el anfitrión.', 'The game was found but it can’t connect. Try the same wifi as the host.'),
};

/**
 * Invitado que juega en su propia pantalla: la isla entera corre en su móvil, con sus controles y su cámara.
 * Solo viaja por la red dónde está cada uno: este móvil cuenta al anfitrión cómo va su personaje y el anfitrión
 * le cuenta dónde están los demás (él y sus otros invitados), que aquí se dibujan como compañeros (`Puppet`).
 * Misiones, logros y puzles son de cada uno.
 */
export class CoopGuest {
  /** misma forma que Coop: aquí la cámara solo sigue a nuestro personaje */
  spread = 0;
  private code = joinCode();
  private kind: 'peer' | 'local' = new URLSearchParams(location.search).get('enlace') === 'local' ? 'local' : 'peer';
  private link: Link<HostMsg, PadMsg> | null = null;
  private mates = new Map<string, Puppet>();
  private chip = document.createElement('div');
  private sendT = 0;
  private lookT = 0;
  private look = '';
  private wantOut = false;
  private placed = false;
  private hostName = '';
  private name = 'Invitado';
  private color = GUEST_COLORS[0];

  constructor(private scene: THREE.Scene, private me: Player, private mine: Controls) {
    try {
      this.name = localStorage.getItem('pad-name')?.trim() || this.name;
      const c = localStorage.getItem('pad-color');
      if (c && GUEST_COLORS.includes(c)) this.color = c;
    } catch { /* sin almacenamiento */ }
    this.chip.className = 'coop-chip';
    this.chip.setAttribute('role', 'status');
    this.chip.innerHTML = '<i></i><span></span><button class="coop-chip-b" hidden></button><button class="coop-chip-x" aria-label="Salir de la partida" title="Salir de la partida">✕</button>';
    (this.chip.querySelector('i') as HTMLElement).style.background = this.color;
    document.getElementById('hud')?.append(this.chip);
    this.chip.querySelector('.coop-chip-x')!.addEventListener('click', () => this.leave());
    this.chip.querySelector('.coop-chip-b')!.addEventListener('click', () => void this.connect());
    addEventListener('pagehide', () => this.link?.send({ t: 'adios' }));
    this.say(tl('Cargando la isla…', 'Loading the island…'));
    // se conecta con la isla ya cargada: mientras carga, el hilo principal va tan ocupado (modelos, shaders)
    // que la conexión directa puede caducar en móviles lentos
    void afterReveal.then(() => this.connect());
  }

  /** personajes con física en esta pantalla, aparte del nuestro (para el agua que levantan): aquí ninguno */
  *runners(): Generator<Player> { /* los compañeros solo se dibujan */ }

  /** para el contador de la interfaz (no se usa en el invitado) */
  get count() { return this.mates.size; }

  private say(text: string, retry = false) {
    this.chip.querySelector('span')!.textContent = text;
    const b = this.chip.querySelector('.coop-chip-b') as HTMLButtonElement;
    b.hidden = !retry; b.textContent = tl('Reintentar', 'Retry');
  }

  private async connect() {
    if (this.link || !this.code) return;
    this.wantOut = false;
    const tries = 3;
    for (let i = 1; ; i++) {
      this.say(tl('Conectando con la partida…', 'Joining the game…') + (i > 1 ? ` (${i}/${tries})` : ''));
      try { this.link = await joinRoom(this.kind, this.code); break; }
      catch (e) {
        const why: JoinFail = e instanceof JoinError ? e.why : 'broker';
        console.warn(`coop: intento ${i} de unirse fallido (${why})`, e);
        if (i < tries && !this.wantOut) { await sleep(why === 'missing' ? 3000 : 1500); continue; }
        this.say(ADVICE[why], true); return;
      }
    }
    const link = this.link;
    link.onMessage = (m) => this.message(m);
    link.onClose = () => {
      if (this.link === link) this.link = null;
      this.clear();
      if (this.wantOut) return;
      this.say(tl('Se perdió la conexión. Reintentando…', 'Connection lost. Retrying…'));
      setTimeout(() => { if (!this.link && !this.wantOut) void this.connect(); }, 2000);
    };
    this.look = JSON.stringify(this.me.avatar?.getConfig() ?? null);
    link.send({ t: 'hola', name: this.name, color: this.color, solo: true, look: this.me.avatar?.getConfig() });
  }

  private message(m: HostMsg) {
    if (m.t === 'dentro') {
      this.color = m.color;
      (this.chip.querySelector('i') as HTMLElement).style.background = m.color;
      // la primera vez se aparece junto al anfitrión (al reconectar se sigue donde se estaba)
      if (!this.placed && m.at && m.at.every(Number.isFinite)) {
        this.placed = true;
        this.me.group.position.set(m.at[0], heightAt(m.at[0], m.at[1]), m.at[1]);
      }
      this.status();
      navigator.vibrate?.(60);
    } else if (m.t === 'lleno') { this.wantOut = true; this.say(tl('La partida está llena (máximo 4 invitados).', 'The game is full (4 guests max).'), true); }
    else if (m.t === 'fuera') { this.wantOut = true; this.clear(); this.say(tl('El anfitrión ha cerrado la partida.', 'The host closed the game.'), true); }
    else if (m.t === 'gente' && Array.isArray(m.list)) this.roster(m.list);
    else if (m.t === 'mundo' && Array.isArray(m.p)) {
      const now = performance.now();
      for (const row of m.p) {
        if (!Array.isArray(row) || row.length !== 8) continue;
        const [id, ...s] = row;
        if (s.every(Number.isFinite)) this.mates.get(String(id))?.push(s as Parameters<Puppet['push']>[0], now);
      }
    }
  }

  private roster(list: Mate[]) {
    const keep = new Set<string>();
    for (const m of list.slice(0, 8)) {
      const id = String(m.id), color = GUEST_COLORS.includes(m.color) || /^#[0-9a-f]{6}$/i.test(m.color) ? m.color : GUEST_COLORS[0];
      keep.add(id);
      let p = this.mates.get(id);
      if (!p) { p = new Puppet(this.scene, String(m.name ?? '').slice(0, 16) || tl('Jugador', 'Player'), color); this.mates.set(id, p); }
      p.setLook(m.cfg);
      if (id === 'h') this.hostName = p.name;
    }
    for (const [id, p] of this.mates) if (!keep.has(id)) { p.dispose(); this.mates.delete(id); }
    this.status();
  }

  private status() {
    if (!this.link) return;
    const others = this.mates.size;
    this.say(this.hostName ? tl(`Jugando con ${this.hostName}`, `Playing with ${this.hostName}`) + (others > 1 ? tl(` y ${others - 1} más`, ` and ${others - 1} more`) : '') : tl('En la partida', 'In the game'));
  }

  private clear() {
    for (const p of this.mates.values()) p.dispose();
    this.mates.clear();
  }

  /** Sale de la partida y sigue jugando solo en esta pantalla. */
  private leave() {
    this.wantOut = true;
    this.link?.send({ t: 'adios' });
    this.link?.close();
    this.link = null;
    this.clear();
    this.chip.remove();
    const u = new URL(location.href);
    u.searchParams.delete('unirse'); u.searchParams.delete('enlace');
    history.replaceState(null, '', u);
  }

  update(dt: number, t: number, _yaw: number) {
    const now = performance.now();
    for (const p of this.mates.values()) p.update(dt, t, now);
    const link = this.link;
    if (!link) return;
    if (now - this.sendT >= SEND_MS) {
      this.sendT = now;
      link.send({ t: 'yo', s: snapOf(this.me, this.mine.crouch, this.mine.sprint, now) });
    }
    // si cambia de personaje (selector o editor), los demás lo ven
    if (now - this.lookT > 1000) {
      this.lookT = now;
      const cfg = this.me.avatar?.getConfig() ?? null, look = JSON.stringify(cfg);
      if (look !== this.look) { this.look = look; link.send({ t: 'look', cfg }); }
    }
  }

  focus(pp: THREE.Vector3): THREE.Vector3 { return pp; }
}
