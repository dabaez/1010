// The shrine page: countdown by the server's clock, the opening ceremony,
// the ballot and the guestbook form (shared with their own pages), and the
// Number.

import { drandRoundUrl } from '../shared/beacon';
import { applyMove, parseMove } from '../shared/tower';
import { $, el, fetchState, fmt, pad, serverNow, splitDuration, utc, type StateResponse } from './api';
import { createBallot, type Ballot } from './ballot';
import { createGuestbookForm, type GuestbookForm } from './gb-form';
import { t } from './lang';
import { drawTower } from './tower-draw';
import { verifyDrandInBrowser } from './verify';

let state: StateResponse | null = null;
let ballot: Ballot;
let gbForm: GuestbookForm;
let shownNumber: string | null = null;
let rolling: number | null = null;
let refreshing = false;
let lastBoundaryRefresh = 0;

export function mountHome(): void {
  ballot = createBallot({ refresh, onSelect: () => state && renderTower(state) });
  gbForm = createGuestbookForm(refresh);
  void refresh();
  setInterval(tickClock, 250);
  setInterval(() => void refresh(), 30_000);
}

async function refresh(): Promise<void> {
  if (refreshing) return;
  refreshing = true;
  try {
    state = await fetchState();
    render();
  } catch {
    $('#hero-sub').textContent = t('El templo guarda silencio un momento. Reintentando…', 'The temple is silent for a moment. Trying again…');
    setTimeout(() => void refresh(), 5_000);
  } finally {
    refreshing = false;
  }
  // Watch closely while something is about to happen.
  if (state && ((state.phase === 'open' && !state.year?.number) || state.phase === 'closing')) {
    setTimeout(() => void refresh(), 1_500);
  }
}

// ------------------------------------------------------------------ clock

function countdownTarget(s: StateResponse): number | null {
  if (s.phase === 'sealed') return Date.parse(s.window.opensAt);
  if (s.phase === 'open') return Date.parse(s.window.closesAt);
  return null;
}

function tickClock(): void {
  if (!state) return;
  const target = countdownTarget(state);
  const remaining = target === null ? 0 : target - serverNow();
  const { d, h, m, s } = splitDuration(remaining);
  const set = (u: string, v: string) => {
    const e = document.querySelector<HTMLElement>(`#countdown [data-u="${u}"]`);
    if (e && e.textContent !== v) e.textContent = v;
  };
  set('d', pad(d));
  set('h', pad(h));
  set('m', pad(m));
  set('s', pad(s));
  // A boundary has passed by the server's clock: ask the server, which opens
  // or closes the Rite on that very request.
  if (target !== null && remaining <= 0 && Date.now() - lastBoundaryRefresh > 1_000) {
    lastBoundaryRefresh = Date.now();
    void refresh();
  }
}

// ------------------------------------------------------------------ render

function render(): void {
  const s = state!;
  document.querySelectorAll('[data-year]').forEach((e) => (e.textContent = String(s.window.year)));
  renderHero(s);
  renderTower(s);
  renderGuestbook(s);
  renderNumber(s);
  tickClock();
}

function renderHero(s: StateResponse): void {
  const hero = $('#hero');
  hero.dataset.phase = s.phase;
  const eyebrow = $('#hero-eyebrow');
  const title = $('#hero-title');
  const sub = $('#hero-sub');
  const ceremony = $('#ceremony');
  const countdown = $('#countdown');
  const thisYear = s.year && s.year.year === s.window.year ? s.year : null;

  if (s.phase === 'sealed') {
    eyebrow.textContent = t('El Día de', 'The Day of') + ` ${s.window.year}`;
    title.textContent = t('El templo está sellado.', 'The temple is sealed.');
    sub.innerHTML = '';
    sub.append(t('Abre el ', 'It opens on '), el('strong', {}, utc(s.window.opensAt)), '.');
    ceremony.hidden = true;
    countdown.hidden = false;
  } else if (s.phase === 'open') {
    eyebrow.textContent = t(`El Día de ${s.window.year} · abierto`, `The Day of ${s.window.year} · open`);
    title.textContent = t('El Rito está abierto.', 'The Rite is open.');
    sub.innerHTML = '';
    sub.append(t('Cierra el ', 'It closes on '), el('strong', {}, utc(s.window.closesAt)), '.');
    ceremony.hidden = false;
    countdown.hidden = false;
    renderCeremony(thisYear);
  } else if (s.phase === 'closing') {
    eyebrow.textContent = t(`El Día de ${s.year?.year ?? ''} · cerrado`, `The Day of ${s.year?.year ?? ''} · closed`);
    title.textContent = t('El Rito ha cerrado.', 'The Rite has closed.');
    sub.textContent = t('Se están contando los votos y haciendo el movimiento…', 'The votes are being counted and the move is being made…');
    ceremony.hidden = !s.year?.number;
    countdown.hidden = true;
    renderCeremony(s.year);
  } else {
    // The server serves the final page at / once the tower is complete.
    location.reload();
  }
}

function renderCeremony(y: StateResponse['year']): void {
  const dec = $('#number-dec');
  const hex = $('#number-hex');
  const bit = $('#bit');
  const source = $('#ceremony-source');
  if (!y) return;
  if (!y.number) {
    // The draw: digits churn until the round arrives.
    dec.classList.add('drawing');
    hex.textContent = '0x················';
    bit.textContent = '·';
    source.textContent = t(`Sacando de la ronda ${fmt(y.round)} de drand…`, `Drawing from drand round ${fmt(y.round)}…`);
    if (rolling === null) {
      rolling = window.setInterval(() => {
        let digits = '';
        for (let i = 0; i < 20; i++) digits += Math.floor(Math.random() * 10);
        dec.textContent = fmt(digits);
      }, 70);
    }
    return;
  }
  const value = y.number.decimal;
  const fresh = shownNumber === null && rolling !== null;
  if (rolling !== null) {
    clearInterval(rolling);
    rolling = null;
  }
  if (shownNumber !== value) {
    shownNumber = value;
    dec.classList.remove('drawing');
    if (fresh) settleDigits(dec, fmt(value));
    else dec.textContent = fmt(value);
  }
  hex.textContent = y.number.hex;
  bit.textContent = String(y.bit);
  source.innerHTML = '';
  source.append(
    y.source === 'drand' ? t('De la ronda de drand ', 'From drand round ') : y.source === 'nist' ? t('De la baliza del NIST (drand no respondía); ronda comprometida ', 'From the NIST beacon (drand was not answering); committed round ') : t('De la ronda ', 'From round '),
    el('a', { href: drandRoundUrl(y.round) }, fmt(y.round)),
    '.',
  );
}

/** The opening ceremony's reveal: digits settle left to right. */
function settleDigits(target: HTMLElement, final: string): void {
  const chars = [...final];
  let settled = 0;
  const timer = setInterval(() => {
    settled++;
    target.textContent = chars
      .map((c, i) => (i < settled || !/\d/.test(c) ? c : String(Math.floor(Math.random() * 10))))
      .join('');
    if (settled >= chars.length) clearInterval(timer);
  }, 90);
}

function renderTower(s: StateResponse): void {
  const svg = document.querySelector<SVGSVGElement>('#tower-svg')!;
  const move = ballot.selected();
  drawTower(svg, s.tower.state, { preview: move ? applyMove(s.tower.state, parseMove(move)!) : null });
  $('#moves-made').textContent = fmt(s.tower.movesMade);
  $('#optimal-remaining').textContent = fmt(s.tower.optimalRemaining);
  ballot.render(s);
}

function renderGuestbook(s: StateResponse): void {
  const count = s.year && s.year.year === s.window.year ? s.year.guestbookCount : 0;
  $('#gb-count').textContent = fmt(count);
  $('#gb-count-label').textContent = count === 1 ? t('mensaje sellado', 'sealed message') : t('mensajes sellados', 'sealed messages');
  $('#gb-closed').hidden = s.phase === 'open';
  gbForm.render(s);
}

// ------------------------------------------------------------------ number panel

function renderNumber(s: StateResponse): void {
  const box = $('#number-details');
  const y = s.year;
  const key = `${y?.year}:${y?.number?.decimal}:${s.commitments.year}`;
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  const parts: Node[] = [];
  if (y?.number && y.randomness) {
    const dl = el('dl');
    const row = (k: string, ...v: (Node | string)[]) => dl.append(el('dt', {}, k), el('dd', {}, ...v));
    row(t('Año', 'Year'), String(y.year));
    row(t('Número', 'Number'), el('span', { class: 'mono' }, fmt(y.number.decimal)));
    row('Bit', el('span', { class: 'mono' }, String(y.bit)));
    if (y.source === 'nist') row(t('Fuente', 'Source'), t('baliza del NIST (drand no respondió)', 'NIST beacon (drand did not answer)'));
    else row(t('Ronda de drand', 'drand round'), el('a', { href: drandRoundUrl(y.round) }, fmt(y.round)));
    parts.push(dl);
    if (y.source === 'drand') {
      const out = el('p', { class: 'small dim', 'aria-live': 'polite' });
      const btn = el('button', { type: 'button' }, t('Verificar', 'Verify'));
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        out.className = 'small dim';
        out.textContent = t('Verificando…', 'Verifying…');
        try {
          out.textContent = await verifyDrandInBrowser(y.round, y.randomness!);
          out.className = 'small success';
        } catch (e) {
          out.textContent = t('No se pudo verificar', 'Could not verify') + `: ${(e as Error).message}`;
          out.className = 'small error';
          btn.disabled = false;
        }
      });
      parts.push(el('p', {}, btn), out);
    }
  }
  const c = s.commitments;
  if (!y || y.year !== c.year) {
    parts.push(
      el(
        'p',
        {},
        t(`El Número de ${c.year} saldrá de la ronda `, `The Number of ${c.year} will come from drand round `),
        el('a', { href: drandRoundUrl(c.numberRound) }, fmt(c.numberRound)),
        t(' de drand.', '.'),
      ),
    );
  }
  box.replaceChildren(...parts);
}
