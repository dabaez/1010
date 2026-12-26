// Renders one year of the archive, and lists of guestbook entries. Used by
// the archive, each year's page, and the guestbook page.

import { drandRoundUrl } from '../shared/beacon';
import { SEAL_LABELS, isSeal } from '../shared/seals';
import { base64ToBytes } from '../shared/timelock';
import { el, fmt, moveEl, tallyEl, utc } from './api';
import { href, lang, t } from './lang';
import { verifyDrandInBrowser } from './verify';

export interface Entry {
  id: number;
  year: number;
  seal: string;
  name: string | null;
  n_hex: string;
  t: string;
  iv_b64: string;
  ciphertext_b64: string;
  created_at: string;
}

interface BeaconView {
  committed_drand_round: number;
  source: string | null;
  randomness: string | null;
  proof: Record<string, unknown> | null;
}

export interface YearFull {
  year: number;
  window: { opens_at: string; closes_at: string };
  closed_at: string | null;
  number: { decimal: string; hex: string } | null;
  bit: number | null;
  beacon: { number: BeaconView; tiebreak: BeaconView & { derivation: { choices: string[]; index: number } | null } };
  tower: {
    number: number;
    move: string;
    tally: Record<string, number>;
    decided_by: string;
    state_before: string;
    state_after: string;
    optimal_remaining: number;
  } | null;
  seals: { benchmark: { cpu: string; squaringsPerSecond: number }; t: Record<string, string> };
  entries: Entry[];
}

export interface YearSummary {
  year: number;
  closed: boolean;
  number: { decimal: string; hex: string } | null;
  bit: number | null;
  move: string | null;
  decided_by: string | null;
  guestbook_count: number;
}

const DECIDED: Record<string, string> = {
  votes: t('por votación', 'by vote'),
  tiebreak: t('por desempate', 'by tiebreak'),
  no_votes: t('sin votos; eligió la baliza', 'no votes; the beacon chose'),
};

function sealName(seal: string): string {
  return isSeal(seal) ? SEAL_LABELS[lang][seal] : seal;
}

const messages = (n: number) => `${fmt(n)} ${n === 1 ? t('mensaje', 'message') : t('mensajes', 'messages')}`;

const date = (iso: string) =>
  new Date(iso).toLocaleDateString(t('es', 'en-GB'), { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });

/**
 * Bytes the server cannot check are shown in hex, not as the base64 they are
 * stored in: anyone can pick base64 that spells words, but 0–9 and a–f say
 * almost nothing.
 */
const b64ToHex = (b64: string) => Array.from(base64ToBytes(b64), (b) => b.toString(16).padStart(2, '0')).join('');

/** The sealed message itself: unreadable, shown in hex. Click to see all of it. */
function cipherText(b64: string): HTMLElement {
  const p = el('p', { class: 'entry-cipher', title: t('Texto cifrado, en hexadecimal (clic para verlo entero)', 'Ciphertext, in hexadecimal (click to see all of it)') }, b64ToHex(b64));
  p.addEventListener('click', () => p.classList.toggle('expanded'));
  return p;
}

/** The sealed entries of a year, newest last. */
export function renderEntries(entries: Entry[]): HTMLElement {
  if (!entries.length) return el('p', { class: 'dim' }, t('Nadie selló un mensaje este año.', 'Nobody sealed a message this year.'));
  return el(
    'ol',
    { class: 'entries' },
    ...entries.map((e) => {
      return el(
        'li',
        { class: 'entry', id: `mensaje-${e.id}` },
        el('span', { class: 'entry-num mono' }, `#${e.id}`),
        el('span', { class: e.name ? 'entry-name' : 'entry-name anon' }, e.name ?? t('Anónimo', 'Anonymous')),
        el('span', { class: 'entry-meta' }, t(`sello de ${sealName(e.seal)}`, `${sealName(e.seal)} seal`)),
        cipherText(e.ciphertext_b64),
        el(
          'details',
          { class: 'entry-puzzle' },
          el('summary', {}, t('el resto del acertijo', 'the rest of the puzzle')),
          el('p', { class: 'hex' }, `N = ${e.n_hex}`),
          el('p', { class: 'hex' }, `T = ${e.t}`),
          el('p', { class: 'hex' }, `iv = ${b64ToHex(e.iv_b64)}`),
        ),
      );
    }),
  );
}

function verifyButton(round: number, randomness: string): Node[] {
  const out = el('p', { class: 'small dim', 'aria-live': 'polite' });
  const btn = el('button', { type: 'button' }, t('Verificar', 'Verify'));
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    out.className = 'small dim';
    out.textContent = t('Verificando…', 'Verifying…');
    try {
      out.textContent = await verifyDrandInBrowser(round, randomness);
      out.className = 'small success';
    } catch (e) {
      out.textContent = t('No se pudo verificar', 'Could not verify') + `: ${(e as Error).message}`;
      out.className = 'small error';
      btn.disabled = false;
    }
  });
  return [el('p', {}, btn), out];
}

/** One year: its Number, its move, its guestbook, and the technical record. */
export function renderYear(y: YearFull): HTMLElement {
  const parts: Node[] = [
    el('header', { class: 'year-head' }, el('h2', {}, t('El Día de', 'The Day of') + ` ${y.year}`), el('span', { class: 'dim' }, y.closed_at ? t('cerrado', 'closed') : t('abierto', 'open'))),
  ];

  // The Number and the Bit
  if (y.number) {
    parts.push(
      el(
        'div',
        { class: 'year-number' },
        el('div', {}, el('p', { class: 'eyebrow' }, t('El Número', 'The Number')), el('p', { class: 'big-number' }, fmt(y.number.decimal)), el('p', { class: 'hex' }, y.number.hex)),
        el('div', {}, el('p', { class: 'eyebrow' }, t('El Bit', 'The Bit')), el('p', { class: 'big-number' }, String(y.bit))),
      ),
    );
    if (y.beacon.number.source === 'drand' && y.beacon.number.randomness) {
      parts.push(...verifyButton(y.beacon.number.committed_drand_round, y.beacon.number.randomness));
    }
  } else {
    parts.push(el('p', { class: 'dim' }, t('El Número aún no se ha sorteado.', 'The Number has not been drawn yet.')));
  }

  // The move
  if (y.tower) {
    parts.push(
      el('h3', {}, t('La Torre', 'The Tower')),
      el(
        'p',
        {},
        t('Movimiento ', 'Move '),
        el('strong', { class: 'mono' }, moveEl(y.tower.move)),
        `, ${DECIDED[y.tower.decided_by] ?? y.tower.decided_by}. `,
        el('span', { class: 'mono small dim' }, tallyEl(y.tower.tally)),
      ),
    );
  } else if (!y.closed_at) {
    parts.push(el('h3', {}, t('La Torre', 'The Tower')), el('p', { class: 'dim' }, t('Los votos están sellados hasta el cierre.', 'The votes are sealed until closing.')));
  }

  // The guestbook, front and center
  parts.push(
    el('h3', {}, `${t('Libro de visitas', 'Guestbook')} · ${messages(y.entries.length)}`),
    renderEntries(y.entries),
  );

  // The technical record, for whoever wants to check it
  const facts = el('dl', { class: 'facts' });
  const row = (k: string, ...v: (Node | string)[]) => facts.append(el('dt', {}, k), el('dd', {}, ...v));
  row(t('Ventana', 'Window'), `${utc(y.window.opens_at)} ${t('hasta', 'to')} ${utc(y.window.closes_at)}`);
  const nb = y.beacon.number;
  row(
    t('Ronda del Número', 'Round of the Number'),
    el('a', { href: drandRoundUrl(nb.committed_drand_round) }, fmt(nb.committed_drand_round)),
    nb.source === 'nist' ? t(' (drand no respondió; se usó la baliza del NIST)', ' (drand did not answer; the NIST beacon was used)') : nb.source === 'fake' ? t(' (falsa, desarrollo)', ' (fake, development)') : '',
  );
  if (nb.randomness) {
    row(t('Aleatoriedad', 'Randomness'), el('span', { class: 'hex' }, nb.randomness));
    row(t('Derivación', 'Derivation'), t('Número: los primeros 8 bytes, como entero sin signo de 64 bits. Bit: el bit más bajo del último byte.', 'Number: the first 8 bytes, as an unsigned 64-bit integer. Bit: the lowest bit of the last byte.'));
  }
  const tb = y.beacon.tiebreak;
  row(t('Ronda de desempate', 'Tiebreak round'), el('a', { href: drandRoundUrl(tb.committed_drand_round) }, fmt(tb.committed_drand_round)));
  if (tb.derivation) {
    row(
      t('Desempate', 'Tiebreak'),
      t('número', 'number') + ` mod ${tb.derivation.choices.length} = ${tb.derivation.index}; ${t('de', 'from')} `,
      ...tb.derivation.choices.flatMap((c, i) => [i ? ', ' : '', el('span', { class: 'mono' }, moveEl(c))]),
      t(' salió ', ' came '),
      el('span', { class: 'mono' }, moveEl(tb.derivation.choices[tb.derivation.index]!)),
    );
  }
  if (y.tower) row(t('Estado de la torre', 'State of the tower'), el('span', { class: 'mono' }, `${y.tower.state_before} → ${y.tower.state_after}`));
  row(
    t('Sellos', 'Seals'),
    el('span', { class: 'mono small' }, Object.entries(y.seals.t).map(([k, v]) => `${sealName(k)} T=${fmt(v)}`).join(' · ')),
    ` (${fmt(y.seals.benchmark.squaringsPerSecond)} ${t('cuadrados/s en', 'squarings/s on')} ${y.seals.benchmark.cpu})`,
  );
  if (y.closed_at) row(t('Registro', 'Ledger'), el('a', { href: `/api/ledger/${y.year}.json` }, `${y.year}.json`));
  parts.push(el('details', { class: 'technical' }, el('summary', {}, t('Detalles técnicos', 'Technical details')), facts));

  return el('section', { class: 'panel year', id: `y${y.year}` }, ...parts);
}

/** A line per year, linking to its page. */
export function renderYearList(years: YearSummary[]): HTMLElement {
  return el(
    'ol',
    { class: 'year-list' },
    ...years.map((y) =>
      el(
        'li',
        {},
        el(
          'a',
          { href: href(`/archive/${y.year}/`) },
          el('strong', {}, String(y.year)),
          el('span', { class: 'mono' }, y.number ? fmt(y.number.decimal) : '—'),
          el('span', { class: 'mono' }, y.move ? moveEl(y.move) : y.closed ? '—' : t('abierto', 'open')),
          el('span', {}, messages(y.guestbook_count)),
        ),
      ),
    ),
  );
}
