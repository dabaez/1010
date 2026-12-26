// The web server: a JSON API under /api, and the built Astro site for
// everything else. Outside the Day every write answers 423 Locked.

import { getConnInfo } from '@hono/node-server/conninfo';
import { Hono, type Context } from 'hono';
import { isRitualOpen, currentOrNextWindow, nextUnopenedWindow, windowFor } from '../shared/calendar';
import { pathIn } from '../shared/i18n';
import { isSeal, SEAL_YEARS, SEALS } from '../shared/seals';
import { MAX_CIPHERTEXT_BYTES, MAX_NAME_CHARS, MODULUS_BITS } from '../shared/timelock';
import { OPTIMAL_TOTAL, distanceToGoal, isComplete, legalMoves, moveName } from '../shared/tower';
import type { Captcha } from './captcha';
import { voterHash } from './identity';
import { LIMITS, RateLimiter } from './ratelimit';
import { entriesFor, entryById, entryCount, ledgerFor, towerHistory, yearFull, yearSummaries, yearView } from './records';
import {
  addEntry,
  castVote,
  commitments,
  ensureOpened,
  getYear,
  hasSigned,
  isProgrammingOver,
  latestYear,
  movesMade,
  myVote,
  sealTableOf,
  tick,
  towerState,
  yearSecret,
  type RiteContext,
} from './rite';
import { serveStatic } from './static';
import { ledgerJson } from './ledger';

export interface AppDeps {
  rite: RiteContext;
  captcha: Captcha;
  publicDir: string;
  siteUrl: string;
  trustProxy: boolean;
  limiter?: RateLimiter;
}

export function clientIp(c: Context, trustProxy: boolean): string {
  if (trustProxy) {
    const real = c.req.header('x-real-ip') ?? c.req.header('x-forwarded-for')?.split(',')[0];
    if (real) return real.trim();
  }
  try {
    return getConnInfo(c).remote.address ?? 'unknown';
  } catch {
    return 'unknown'; // app.request() in tests has no socket
  }
}

type Phase = 'sealed' | 'open' | 'closing' | 'over';

/**
 * The optional public name on a guestbook entry: trimmed, NFC, at most
 * MAX_NAME_CHARS. null when absent; false when unacceptable.
 */
export function cleanName(v: unknown): string | null | false {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') return false;
  const s = v.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  // Control characters, and bidi overrides that could disguise the name.
  if (/[\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(s)) return false;
  return [...s].length <= MAX_NAME_CHARS ? s : false;
}

export function createApp(deps: AppDeps) {
  const { rite } = deps;
  const limiter = deps.limiter ?? new RateLimiter();
  const app = new Hono();

  // Rate limits, then the lazy jobs: the first request after a boundary
  // opens or closes the Rite.
  app.use('*', async (c, next) => {
    const ip = clientIp(c, deps.trustProxy);
    if (!limiter.allow('read', ip, LIMITS.read)) return c.json({ error: 'demasiadas solicitudes; espera un momento' }, 429);
    if (c.req.method === 'POST' && !limiter.allow('write', ip, LIMITS.write)) {
      return c.json({ error: 'demasiadas solicitudes; espera un momento' }, 429);
    }
    ensureOpened(rite);
    void tick(rite);
    await next();
  });

  app.use('/api/*', async (c, next) => {
    await next();
    if (!c.res.headers.has('cache-control')) c.res.headers.set('cache-control', 'no-store');
  });

  function phase(now: Date): Phase {
    if (isProgrammingOver(rite)) return 'over';
    if (isRitualOpen(now)) return 'open';
    const last = latestYear(rite.db);
    if (last && !last.closed_at && now.getTime() >= windowFor(last.year).closesAt) return 'closing';
    return 'sealed';
  }

  function identity(c: Context, year: number): string | null {
    const secret = yearSecret(rite.db, year);
    if (!secret) return null;
    return voterHash(secret, clientIp(c, deps.trustProxy), c.req.header('user-agent') ?? '');
  }

  // ---------------------------------------------------------------- reads

  app.get('/api/state', (c) => {
    const now = rite.now();
    const p = phase(now);
    const state = towerState(rite);
    const window = currentOrNextWindow(now);
    const latest = latestYear(rite.db);
    const open = p === 'open';
    const voter = open ? identity(c, window.year) : null;
    const table = sealTableOf(rite.db, window.year);
    const shown = latest ? yearView(latest, undefined, -1, entryCount(rite.db, latest.year)) : null;

    return c.json({
      serverNow: now.toISOString(),
      phase: p,
      window: {
        year: window.year,
        opensAt: new Date(window.opensAt).toISOString(),
        closesAt: new Date(window.closesAt).toISOString(),
      },
      commitments: commitments(window.year),
      tower: {
        state,
        movesMade: movesMade(rite.db),
        optimalRemaining: distanceToGoal(state),
        optimalTotal: OPTIMAL_TOTAL,
        complete: isComplete(state),
        // The ballot: legal moves only, alphabetical, never marked optimal.
        ballot: open ? legalMoves(state).map(moveName).sort() : [],
      },
      // The latest year that opened: its Number and Bit, once revealed.
      year: shown && {
        year: shown.year,
        number: shown.number,
        bit: shown.bit,
        source: shown.beacon.number.source,
        round: shown.beacon.number.committed_drand_round,
        randomness: shown.beacon.number.randomness,
        guestbookCount: shown.guestbook_count,
        closed: !!shown.closed_at,
      },
      you: open && voter ? { vote: myVote(rite, window.year, voter), signed: hasSigned(rite, window.year, voter) } : null,
      captcha: deps.captcha.siteKey ? { provider: 'turnstile', siteKey: deps.captcha.siteKey } : null,
      seals: Object.fromEntries(SEALS.map((s) => [s, { t: table.t[s], years: SEAL_YEARS[s] }])),
      sealBenchmark: table.benchmark,
    });
  });

  app.get('/api/tower', (c) => {
    const state = towerState(rite);
    return c.json({
      state,
      movesMade: movesMade(rite.db),
      optimalRemaining: distanceToGoal(state),
      complete: isComplete(state),
      history: towerHistory(rite.db),
    });
  });

  // The archive: the latest year in full, a line for every year, and the
  // round already fixed for the next Number.
  app.get('/api/archive', (c) => {
    const latest = latestYear(rite.db);
    return c.json({
      latest: latest ? yearFull(rite.db, latest.year) : null,
      years: yearSummaries(rite.db),
      next: commitments(nextUnopenedWindow(rite.now()).year),
    });
  });

  app.get('/api/archive/:year{[0-9]+}', (c) => {
    const y = yearFull(rite.db, Number(c.req.param('year')));
    return y ? c.json(y) : c.json({ error: 'ese año no existe' }, 404);
  });

  app.get('/api/guestbook', (c) => {
    const year = Number(c.req.query('year') ?? latestYear(rite.db)?.year);
    if (!Number.isInteger(year)) return c.json({ year: null, entries: [] });
    return c.json({ year, entries: entriesFor(rite.db, year) });
  });

  app.get('/api/guestbook/:id{[0-9]+}', (c) => {
    const e = entryById(rite.db, Number(c.req.param('id')));
    return e ? c.json(e) : c.json({ error: 'no existe ese mensaje' }, 404);
  });

  app.get('/api/ledger/:file{[0-9]+\\.json}', (c) => {
    const year = Number(c.req.param('file').replace('.json', ''));
    const row = getYear(rite.db, year);
    if (!row?.closed_at) return c.json({ error: 'ese año no está cerrado' }, 404);
    return c.body(ledgerJson(ledgerFor(rite.db, year, deps.siteUrl)), 200, {
      'content-type': 'application/json; charset=utf-8',
    });
  });

  // ---------------------------------------------------------------- writes

  async function guardWrite(c: Context): Promise<
    { ok: true; year: number; voter: string; body: Record<string, unknown> } | { ok: false; res: Response }
  > {
    const now = rite.now();
    if (!isRitualOpen(now) || isProgrammingOver(rite)) {
      return {
        ok: false,
        res: c.json({ error: 'El templo está sellado. Vuelve el Día.', opensAt: new Date(currentOrNextWindow(now).opensAt).toISOString() }, 423),
      };
    }
    const year = windowFor(now.getUTCFullYear()).year;
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') return { ok: false, res: c.json({ error: 'se esperaba un cuerpo JSON' }, 400) };
    const ip = clientIp(c, deps.trustProxy);
    if (!(await deps.captcha.verify(body.captcha, ip))) {
      return { ok: false, res: c.json({ error: 'el captcha no pasó; inténtalo de nuevo' }, 403) };
    }
    const voter = identity(c, year);
    if (!voter) return { ok: false, res: c.json({ error: 'el Rito aún se está abriendo; inténtalo en un momento' }, 503) };
    return { ok: true, year, voter, body };
  }

  app.post('/api/vote', async (c) => {
    const g = await guardWrite(c);
    if (!g.ok) return g.res;
    const r = castVote(rite, g.year, g.voter, String(g.body.move ?? ''), rite.now());
    if (!r.ok) return c.json({ error: r.error }, r.status);
    return c.json({ ok: true, message: 'Tu voto queda sellado hasta el cierre.' });
  });

  app.post('/api/guestbook', async (c) => {
    const g = await guardWrite(c);
    if (!g.ok) return g.res;
    const { seal, n_hex, t, iv_b64, ciphertext_b64 } = g.body;
    const name = cleanName(g.body.name);
    if (name === false) return c.json({ error: `el nombre puede tener hasta ${MAX_NAME_CHARS} caracteres` }, 400);
    if (!isSeal(seal)) return c.json({ error: 'elige un sello: 1, 5, 50 o 1.000 años' }, 400);
    if (String(t) !== sealTableOf(rite.db, g.year).t[seal]) return c.json({ error: `T no coincide con el sello ${seal} de ${g.year}` }, 400);
    if (typeof n_hex !== 'string' || !/^[0-9a-f]+$/.test(n_hex) || BigInt('0x' + n_hex).toString(2).length !== MODULUS_BITS) {
      return c.json({ error: `N debe ser un número de ${MODULUS_BITS} bits en hexadecimal en minúsculas` }, 400);
    }
    const iv = typeof iv_b64 === 'string' ? Buffer.from(iv_b64, 'base64') : null;
    if (!iv || iv.length !== 12 || iv.toString('base64') !== iv_b64) return c.json({ error: 'el iv debe ser de 12 bytes en base64' }, 400);
    const ct = typeof ciphertext_b64 === 'string' ? Buffer.from(ciphertext_b64, 'base64') : null;
    if (!ct || ct.toString('base64') !== ciphertext_b64 || ct.length < 17 || ct.length > MAX_CIPHERTEXT_BYTES) {
      return c.json({ error: 'el texto cifrado no es base64 válido de un mensaje sellado de hasta 1.000 caracteres' }, 400);
    }
    const r = addEntry(rite, g.year, g.voter, { seal, name, n_hex, t: String(t), iv_b64, ciphertext_b64 }, rite.now());
    if (!r.ok) return c.json({ error: r.error }, r.status);
    return c.json({ ok: true, id: r.id });
  });

  app.all('/api/*', (c) => c.json({ error: 'no encontrado' }, 404));

  // ---------------------------------------------------------------- pages

  for (const lang of ['es', 'en'] as const) {
    const at = (path: string) => pathIn(lang, path);
    // When the tower is complete the site permanently becomes the final page.
    app.get(at('/'), async (c, next) => {
      if (isProgrammingOver(rite)) return serveStatic(c, deps.publicDir, at('/end/'));
      await next();
    });
    app.get(at('/end'), (c) => c.redirect(at('/end/'), 301));
    // Every year's archive page is the same static page; it reads the year from the URL.
    app.get(at('/archive/:year{[0-9]+}'), (c) => c.redirect(at(`/archive/${c.req.param('year')}/`), 301));
    app.get(at('/archive/:year{[0-9]+}/'), (c) => serveStatic(c, deps.publicDir, at('/archive/year/')));
    app.get(at('/end/'), async (c, next) => {
      if (!isProgrammingOver(rite)) return c.redirect(at('/'), 302);
      await next();
    });
  }
  app.get('*', (c) => serveStatic(c, deps.publicDir, c.req.path));

  return app;
}
