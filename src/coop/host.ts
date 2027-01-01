import './coop.css';
import * as THREE from 'three';
import qrcode from 'qrcode-generator';
import { Player, type Controls } from '../player';
import { Avatar } from '../avatar/avatar';
import { randomConfig, type AvatarConfig } from '../avatar/config';
import type { Obstacle } from '../world/props';
import { applyDeadzone } from '../deadzone';
import { GUEST_COLORS } from './colors';
import { openRoom, newCode, cleanCode, hasRelay, type Link, type LinkKind, type PadMsg, type HostMsg, type Room, type Mate, type Snap } from './link';
import { Carrier, type CarryWorld } from '../world/carry';
import { Puppet, nameTag, snapOf } from './puppet';
import { visitorName } from '../net/api';
import { t as tl } from '../i18n';

const MAX_GUESTS = 4;
/** sin noticias del mando durante este tiempo, el invitado se va (el mando manda la entrada 10 veces por segundo) */
const TIMEOUT_MS = 6000;
/** cada cuánto se manda a quien juega en su pantalla dónde está cada uno (15 veces por segundo) */
const WORLD_MS = 66;
/** color del anfitrión en las pantallas de los demás */
const HOST_COLOR = '#ff7a59';

const QR_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><polygon points="3,3 10,3 10,10 3,10" fill="#0f3440"/><polygon points="5,5 8,5 8,8 5,8" fill="#fffaf0"/><polygon points="14,3 21,3 21,10 14,10" fill="#0f3440"/><polygon points="16,5 19,5 19,8 16,8" fill="#fffaf0"/><polygon points="3,14 10,14 10,21 3,21" fill="#0f3440"/><polygon points="5,16 8,16 8,19 5,19" fill="#fffaf0"/><polygon points="14,14 17,14 17,17 14,17" fill="#ff7a59"/><polygon points="18,18 21,18 21,21 18,21" fill="#ff7a59"/><polygon points="18,14 21,14 21,16 18,16" fill="#1fb5b0"/><polygon points="14,18 16,18 16,21 14,21" fill="#1fb5b0"/></svg>';

/** Entrada de un invitado: la última que mandó su mando. Cumple lo que Player lee de Input. */
class RemoteControls implements Controls {
  move = { x: 0, y: 0 };
  yaw = 0;
  crouch = false;
  sprint = false;
  roll = false;
  jump = false;
  /** pulsó coger o dejar (lo consume el bucle) */
  act = false;
  private j = 0; private k = 0; private e = 0;
  apply(m: Extract<PadMsg, { t: 'in' }>) {
    const len = Math.hypot(m.x, m.y), f = len > 1 ? 1 / len : 1;
    this.move.x = Number.isFinite(m.x) ? m.x * f : 0;
    this.move.y = Number.isFinite(m.y) ? m.y * f : 0;
    applyDeadzone(this.move);
    if (m.j !== this.j) { this.j = m.j; this.jump = true; }
    if (m.k !== this.k) {
      this.k = m.k;
      // como en el PC: agacharse corriendo es una voltereta
      if (!this.crouch && this.sprint) this.roll = true; else this.crouch = !this.crouch;
    }
    if (m.e !== undefined && m.e !== this.e) { this.e = m.e; this.act = true; }
    this.sprint = !!m.s && !this.crouch;
  }
  stop() { this.move.x = this.move.y = 0; this.sprint = false; }
}

interface Guest {
  link: Link<PadMsg, HostMsg>;
  n: number; name: string; color: string;
  /** mando: su personaje se mueve aquí con `player` y `controls`. En su pantalla (`solo`): aquí solo se dibuja con `puppet`. */
  solo: boolean;
  player: Player | null; controls: RemoteControls;
  puppet: Puppet | null;
  avatar: Avatar | null; tag: THREE.Sprite | null;
  /** su avatar, para enseñárselo a los que juegan en su pantalla */
  cfg: AvatarConfig | null;
  seen: number; lastState: string;
}

/**
 * Multijugador local con el móvil como mando: el PC abre una sala, enseña un QR con la dirección de mando.html
 * y cada móvil que entra hace aparecer un personaje nuevo junto al tuyo. Todos se ven en la misma pantalla.
 */
export class Coop {
  private guests = new Map<Link<PadMsg, HostMsg>, Guest>();
  private room: Room | null = null;
  private opening: Promise<void> | null = null;
  private kind: LinkKind = new URLSearchParams(location.search).get('enlace') === 'local' ? 'local' : 'peer';
  private panel = document.createElement('aside');
  private btn = document.createElement('button');
  private fp = new THREE.Vector3();
  private worldT = 0;
  private hostLook = '';
  private lookT = 0;
  /** distancia extra de cámara para que quepan todos */
  spread = 0;
  onChange: (n: number) => void = () => {};

  /** `me` es el jugador del anfitrión y `mine` su entrada (para contar a los demás si va agachado o esprintando). */
  constructor(private scene: THREE.Scene, private obstacles: Obstacle[], private me: Player, private mine: Controls, private carry: CarryWorld) {
    this.btn.className = 'hex';
    this.btn.id = 'coopBtn';
    this.btn.setAttribute('aria-label', 'Invitar jugadores');
    this.btn.title = 'Invitar jugadores con el móvil';
    this.btn.innerHTML = QR_ICON + '<b class="coop-n" hidden></b>';
    document.querySelector('.hud-btns')?.prepend(this.btn);
    this.btn.addEventListener('click', () => this.toggle());

    this.panel.id = 'coopPanel';
    this.panel.hidden = true;
    this.panel.setAttribute('aria-label', 'Invitar jugadores');
    this.panel.innerHTML = `
      <div class="coop-card facet">
        <button class="coop-x" aria-label="Cerrar">✕</button>
        <h2>Invita a jugar</h2>
        <p class="coop-sub">Escanea el código con el móvil y elige: usarlo de mando para jugar en esta pantalla, o jugar en el propio móvil con su cámara, en la misma isla.</p>
        <div class="coop-qr" aria-live="polite"><span>Abriendo la sala…</span></div>
        <p class="coop-code">Sala <b>·····</b></p>
        <div class="coop-row"><input class="coop-url" readonly aria-label="Dirección del mando"><button class="coop-copy">Copiar</button></div>
        <p class="coop-status" role="status"></p>
        <ul class="coop-list"></ul>
        <p class="coop-foot">Hasta ${MAX_GUESTS} invitados. El móvil necesita internet; los datos van directos entre el móvil y este dispositivo.${hasRelay ? '' : ' Para que conecte, ponlo en la misma wifi que este PC (con datos móviles no suele funcionar).'}</p>
      </div>`;
    document.getElementById('game')?.append(this.panel);
    this.panel.querySelector('.coop-x')!.addEventListener('click', () => this.toggle(false));
    this.panel.querySelector('.coop-copy')!.addEventListener('click', () => {
      const url = (this.panel.querySelector('.coop-url') as HTMLInputElement).value;
      void navigator.clipboard?.writeText(url).then(() => this.status('Dirección copiada'), () => this.status('No se pudo copiar'));
    });
    addEventListener('pagehide', () => { for (const g of this.guests.values()) g.link.send({ t: 'fuera' }); this.room?.close(); });
  }

  get open() { return !this.panel.hidden; }
  get count() { return this.guests.size; }
  /** personajes de los invitados (para el agua que levantan al correr) */
  *runners() { for (const g of this.guests.values()) if (g.player) yield g.player; }

  toggle(on = this.panel.hidden === true) {
    this.panel.hidden = !on;
    this.btn.classList.toggle('on', on);
    if (on) void this.start();
  }

  /** Abre la sala (una vez por página; el código se recuerda en la pestaña para que los mandos se reconecten tras recargar). */
  start(): Promise<void> {
    return (this.opening ??= (async () => {
      let code = '';
      try { code = cleanCode(sessionStorage.getItem('coop-room') ?? ''); } catch { /* sin almacenamiento */ }
      try {
        this.status(this.kind === 'local' ? 'Modo de prueba: mismo navegador' : 'Conectando con el servidor de enlace…');
        this.room = await openRoom(this.kind, code || newCode());
      } catch (e) {
        console.warn('coop: no se pudo abrir la sala', e);
        this.opening = null;
        this.qr(null);
        this.status('No se pudo abrir la sala. Comprueba la conexión y vuelve a pulsar el botón.', true);
        return;
      }
      try { sessionStorage.setItem('coop-room', this.room.code); } catch { /* ignorar */ }
      this.room.onJoin = (l) => this.join(l);
      this.room.onFail = () => this.status(hasRelay
        ? 'Un móvil ha encontrado la sala pero no ha podido conectarse. Prueba con el móvil en la misma wifi que este PC.'
        : 'Un móvil ha encontrado la sala pero no ha podido conectarse: con datos móviles no suele funcionar. Conéctalo a la misma wifi que este PC.', true);
      // la sala se perdió en el broker (otra pestaña cogió el código, sesión caducada): se abre otra con un QR nuevo
      this.room.onLost = () => {
        this.room = null; this.opening = null;
        try { sessionStorage.removeItem('coop-room'); } catch { /* ignorar */ }
        this.status('Se perdió la sala. Abriendo otra…', true);
        setTimeout(() => void this.start(), 1000);
      };
      const url = new URL('mando.html', location.href);
      url.search = ''; url.hash = '';
      url.searchParams.set('sala', this.room.code);
      if (this.kind === 'local') url.searchParams.set('enlace', 'local');
      this.qr(url.href);
      (this.panel.querySelector('.coop-url') as HTMLInputElement).value = url.href;
      this.panel.querySelector('.coop-code b')!.textContent = this.room.code;
      this.status('Lista. Esperando mandos…');
    })());
  }

  private qr(url: string | null) {
    const box = this.panel.querySelector('.coop-qr')!;
    if (!url) { box.innerHTML = '<span>Sin sala</span>'; return; }
    const q = qrcode(0, 'M');
    q.addData(url);
    q.make();
    box.innerHTML = q.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
    box.querySelector('svg')?.setAttribute('aria-label', 'Código QR del mando');
  }

  private status(text: string, error = false) {
    const s = this.panel.querySelector('.coop-status') as HTMLElement;
    s.textContent = text;
    s.classList.toggle('err', error);
  }

  private join(link: Link<PadMsg, HostMsg>) {
    link.onMessage = (m) => this.message(link, m);
    link.onClose = () => this.leave(link);
  }

  private message(link: Link<PadMsg, HostMsg>, m: PadMsg) {
    const g = this.guests.get(link);
    if (g) g.seen = performance.now();
    if (m.t === 'hola') {
      if (g) return;
      if (this.guests.size >= MAX_GUESTS) { link.send({ t: 'lleno' }); setTimeout(() => link.close(), 300); return; }
      this.add(link, String(m.name ?? '').trim().slice(0, 16) || 'Invitado', m.color, m.solo === true, m.look);
    } else if (!g) return;
    else if (m.t === 'in') { if (!g.solo) g.controls.apply(m); }
    else if (m.t === 'yo') { if (g.puppet && Array.isArray(m.s) && m.s.length === 7 && m.s.every(Number.isFinite)) g.puppet.push(m.s, performance.now()); }
    else if (m.t === 'look') {
      if (!g.solo) void this.dress(g);
      else if (g.puppet) { g.puppet.setLook(m.cfg); g.cfg = m.cfg as AvatarConfig; this.roster(); }
    } else if (m.t === 'adios') link.close();
  }

  private add(link: Link<PadMsg, HostMsg>, name: string, wanted: string, solo: boolean, look: unknown) {
    const used = new Set([...this.guests.values()].map((g) => g.color));
    const color = GUEST_COLORS.includes(wanted) && !used.has(wanted) ? wanted : GUEST_COLORS.find((c) => !used.has(c)) ?? GUEST_COLORS[0];
    let n = 1;
    while ([...this.guests.values()].some((g) => g.n === n)) n++;
    const at = this.spawnPoint();
    const g: Guest = { link, n, name, color, solo, player: null, controls: new RemoteControls(), puppet: null, avatar: null, tag: null, cfg: null, seen: performance.now(), lastState: '' };
    if (solo) {
      // juega en su pantalla: aquí solo se dibuja lo que cuenta su móvil
      g.puppet = new Puppet(this.scene, name, color);
      g.puppet.setLook(look);
      g.cfg = look as AvatarConfig;
    } else {
      g.player = new Player(this.obstacles, at);
      g.player.carrier = new Carrier(this.carry, g.player);
      g.tag = nameTag(name, color);
      g.player.group.add(g.tag);
      this.scene.add(g.player.group);
    }
    this.guests.set(link, g);
    link.send({ t: 'dentro', n, color, at });
    if (!solo) void this.dress(g);
    this.refresh();
    this.roster();
    this.status(solo ? `¡${name} se ha unido desde su móvil!` : `¡${name} se ha unido!`);
  }

  /** Avatar modular con ropa al azar del color del invitado (mientras carga se ve el muñeco de respaldo). */
  private async dress(g: Guest) {
    if (!g.player) return;
    const cfg = randomConfig();
    cfg.parts.Outfit = null;
    cfg.parts.Top ??= 0;
    cfg.colors.Top = g.color;
    g.cfg = cfg;
    this.roster();
    try {
      if (!g.avatar) {
        const a = await Avatar.create();
        if (!this.guests.has(g.link)) return; // se fue mientras cargaba
        g.avatar = a;
        await a.apply(cfg);
        g.player!.attachAvatar(a);
      } else await g.avatar.apply(cfg);
    } catch (e) { console.warn('coop: avatar del invitado no disponible', e); }
  }

  /** Junto al anfitrión, en un hueco libre de obstáculos (si no, en su mismo sitio, que seguro que lo está). */
  private spawnPoint(): [number, number] {
    const p = this.me.group.position;
    for (let i = 0; i < 12; i++) {
      const a = this.guests.size * 1.3 + i * 0.9, r = 1.6 + (i > 5 ? 1 : 0);
      const x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r;
      if (this.obstacles.every((o) => Math.hypot(x - o.x, z - o.z) > o.r + 0.5)) return [x, z];
    }
    return [p.x, p.z];
  }

  private leave(link: Link<PadMsg, HostMsg>) {
    const g = this.guests.get(link);
    if (!g) return;
    this.guests.delete(link);
    if (g.player) { g.player.carrier?.leave(); this.scene.remove(g.player.group); }
    if (g.tag) (g.tag.material as THREE.SpriteMaterial).map?.dispose();
    g.puppet?.dispose();
    this.refresh();
    this.roster();
    this.status(`${g.name} ha salido`);
  }

  private kick(g: Guest) {
    g.link.send({ t: 'fuera' });
    setTimeout(() => g.link.close(), 200);
    this.leave(g.link);
  }

  private refresh() {
    const list = this.panel.querySelector('.coop-list')!;
    list.replaceChildren(...[...this.guests.values()].map((g) => {
      const li = document.createElement('li');
      li.innerHTML = `<i style="background:${g.color}"></i><span></span><button>Echar</button>`;
      li.querySelector('span')!.textContent = `J${g.n + 1} · ${g.name}${g.solo ? ' · 📱 en su móvil' : ''}`;
      li.querySelector('button')!.addEventListener('click', () => this.kick(g));
      return li;
    }));
    const badge = this.btn.querySelector('.coop-n') as HTMLElement;
    badge.hidden = this.guests.size === 0;
    badge.textContent = String(this.guests.size);
    this.onChange(this.guests.size);
  }

  /** Mueve a los invitados. `yaw` es el giro de la cámara: todos ven la misma pantalla, así que "arriba" es lo mismo para todos. */
  update(dt: number, t: number, yaw: number) {
    const now = performance.now();
    for (const g of this.guests.values()) {
      if (now - g.seen > TIMEOUT_MS) { g.link.close(); continue; }
      if (g.puppet) { g.puppet.update(dt, t, now); continue; }
      if (!g.player) continue;
      if (now - g.seen > 1000) g.controls.stop(); // el mando se ha dormido: que no siga andando solo
      g.controls.yaw = yaw;
      g.player.update(dt, g.controls, t);
      const can = g.player.carrier?.action() ?? null;
      if (g.controls.act) { g.controls.act = false; can?.run(); }
      const act = can?.label ?? '', state = `${g.controls.crouch ? 1 : 0}${g.player.swimming ? 1 : 0}${act}`;
      if (state !== g.lastState) { g.lastState = state; g.link.send({ t: 'estado', crouch: g.controls.crouch, swim: g.player.swimming, act }); }
    }
    this.broadcast(now);
  }

  /** ¿Hay alguien jugando en su propia pantalla? (solo entonces se manda el mundo) */
  private get soloCount() { let n = 0; for (const g of this.guests.values()) if (g.solo) n++; return n; }

  /** Cuenta a quienes juegan en su pantalla dónde está cada uno (menos ellos mismos). */
  private broadcast(now: number) {
    if (!this.soloCount || now - this.worldT < WORLD_MS) return;
    this.worldT = now;
    // el avatar del anfitrión puede cambiar (selector, editor): se mira de vez en cuando
    if (now - this.lookT > 1000) {
      this.lookT = now;
      const look = JSON.stringify(this.me.avatar?.getConfig() ?? null);
      if (look !== this.hostLook) { this.hostLook = look; this.roster(); }
    }
    const rows: [string, ...Snap][] = [['h', ...snapOf(this.me, this.mine.crouch, this.mine.sprint, now)]];
    for (const g of this.guests.values()) if (g.player) rows.push(['g' + g.n, ...snapOf(g.player, g.controls.crouch, g.controls.sprint, now)]);
    for (const g of this.guests.values()) {
      if (!g.solo) continue;
      // lo que ya trae su instantánea se reenvía tal cual (con la hora de su móvil no sirve: se pone la nuestra)
      const others = rows.slice();
      for (const o of this.guests.values()) if (o.solo && o !== g && o.puppet) { const s = o.puppet.snap(now); if (s) others.push(['g' + o.n, ...s]); }
      g.link.send({ t: 'mundo', p: others });
    }
  }

  /** Manda a quienes juegan en su pantalla la lista de jugadores (nombre, color y avatar). */
  private roster() {
    if (!this.soloCount) return;
    const list: Mate[] = [{ id: 'h', name: visitorName() || tl('Anfitrión', 'Host'), color: HOST_COLOR, cfg: this.me.avatar?.getConfig() }];
    for (const g of this.guests.values()) list.push({ id: 'g' + g.n, name: g.name, color: g.color, cfg: g.cfg ?? undefined });
    for (const g of this.guests.values()) if (g.solo) g.link.send({ t: 'gente', list: list.filter((m) => m.id !== 'g' + g.n) });
  }

  /** Punto al que mira la cámara: el centro del grupo (o el anfitrión si juega solo). Actualiza `spread`. */
  focus(pp: THREE.Vector3): THREE.Vector3 {
    if (!this.guests.size) { this.spread += (0 - this.spread) * 0.1; return this.fp.copy(pp); }
    // quien juega en su propia pantalla tiene su cámara: esta solo sigue a los mandos
    const here = [...this.guests.values()].filter((g) => g.player).map((g) => g.player!.group.position);
    if (!here.length) { this.spread += (0 - this.spread) * 0.1; return this.fp.copy(pp); }
    let x = pp.x, y = pp.y, z = pp.z, n = 1;
    for (const p of here) { x += p.x; y += p.y; z += p.z; n++; }
    x /= n; y /= n; z /= n;
    let far = 0;
    for (const p of here) far = Math.max(far, Math.hypot(p.x - x, p.z - z));
    far = Math.max(far, Math.hypot(pp.x - x, pp.z - z));
    this.spread += (Math.min(16, far * 1.1) - this.spread) * 0.1;
    // el anfitrión manda: la cámara se queda a medio camino entre él y el centro del grupo
    return this.fp.set((x + pp.x) / 2, (y + pp.y) / 2, (z + pp.z) / 2);
  }
}
