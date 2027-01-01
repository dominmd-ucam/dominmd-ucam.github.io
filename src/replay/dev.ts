/**
 * Repetir errores: el juego graba siempre los últimos 60 s de entrada (src/replay/driver.ts).
 *  · F8 descarga esa grabación (repeticion-AAAA-MM-DD-HHMMSS.json) para adjuntarla a un aviso de error;
 *  · F9 abre una grabación y la repite paso a paso sin corregir nada: si las reglas o el mundo han cambiado desde que
 *    se grabó, el recuadro de abajo dice en qué paso se aparta y cuánto.
 */
import type { Driver } from './driver';
import { KEEP_SECONDS } from './driver';
import type { Recording, Replayer } from '../sim/replay';
import { t } from '../i18n';

export function installReplayKeys(driver: Driver, meta: () => Recording['meta'], onPlay: () => void) {
  const box = document.createElement('div');
  box.className = 'replay-box'; box.hidden = true;
  document.getElementById('game')?.appendChild(box);
  let run: Replayer | null = null, hideAt = 0;

  const say = (text: string, seconds = 0) => { box.textContent = text; box.hidden = false; hideAt = seconds ? performance.now() + seconds * 1000 : 0; };

  function save() {
    if (driver.auto) return;
    const rec = driver.recorder.export({ ...meta(), fecha: new Date().toISOString() });
    const name = `repeticion-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(rec)], { type: 'application/json' }));
    a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    say(t(`Guardados los últimos ${Math.round(rec.steps / rec.hz)} s (${name}). F9 para repetirlos.`, `Saved the last ${Math.round(rec.steps / rec.hz)} s (${name}). F9 to replay them.`), 5);
  }

  /** Repite una grabación sin corregir (para ver el error tal cual) y va diciendo el desvío. */
  function play(rec: Recording) {
    try { run = driver.play(rec, false); }
    catch (e) { say(String(e instanceof Error ? e.message : e), 6); return; }
    onPlay();
    const r = run;
    driver.onEnd = () => {
      say(r.firstDrift < 0
        ? t(`Repetición exacta: ${r.play.steps} pasos sin desvío.`, `Exact replay: ${r.play.steps} steps, no drift.`)
        : t(`Se aparta en el paso ${r.firstDrift} (${(r.firstDrift / 60).toFixed(1)} s); desvío máximo ${r.maxDrift.toFixed(2)} m.`, `Drifts at step ${r.firstDrift} (${(r.firstDrift / 60).toFixed(1)} s); max drift ${r.maxDrift.toFixed(2)} m.`), 8);
      console.info('repetición', { pasos: r.play.steps, primerDesvio: r.firstDrift, desvioMax: r.maxDrift, meta: r.play.rec.meta });
      run = null;
    };
  }

  function open() {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = 'application/json,.json';
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      try { play(JSON.parse(await f.text()) as Recording); }
      catch { say(t('Ese archivo no es una repetición.', 'That file is not a replay.'), 5); }
    };
    input.click();
  }

  addEventListener('keydown', (e) => {
    if (e.key === 'F8') { e.preventDefault(); save(); }
    else if (e.key === 'F9') { e.preventDefault(); if (run) driver.stop(); else open(); }
  });

  return {
    /** cada fotograma: el recuadro con el avance de la repetición */
    update() {
      if (run && driver.replay === run) say(t(`Repitiendo · paso ${run.i}/${run.play.steps} · desvío ${run.maxDrift.toFixed(2)} m · F9 para parar`, `Replaying · step ${run.i}/${run.play.steps} · drift ${run.maxDrift.toFixed(2)} m · F9 to stop`));
      else if (run) run = null;
      if (!run && hideAt && performance.now() > hideAt) { box.hidden = true; hideAt = 0; }
    },
    save, play,
    keep: KEEP_SECONDS,
  };
}
