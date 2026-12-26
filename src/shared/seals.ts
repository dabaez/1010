// Seal lengths. T = (2048-bit modular squarings per second, measured with GMP
// on a fast desktop CPU by `rite-solver bench`) × the target time. Re-benchmark
// every year before the Day, add that year's row, and the year's T goes into
// its ledger.

import type { Lang } from './i18n';

/** Named by how long each takes to open: 1, 5, 50 and 1,000 years. */
export const SEALS = ['y1', 'y5', 'y50', 'y1000'] as const;
export type Seal = (typeof SEALS)[number];

export const SEAL_YEARS: Record<Seal, number> = { y1: 1, y5: 5, y50: 50, y1000: 1000 };

export const SEAL_LABELS: Record<Lang, Record<Seal, string>> = {
  es: { y1: '1 año', y5: '5 años', y50: '50 años', y1000: '1.000 años' },
  en: { y1: '1-year', y5: '5-year', y50: '50-year', y1000: '1,000-year' },
};

export interface SealTable {
  /** what was benchmarked, for the record */
  benchmark: { cpu: string; squaringsPerSecond: number; tool: string; date: string };
  /** decimal strings: T can exceed 2^53 */
  t: Record<Seal, string>;
}

export const SEAL_TABLES: Record<number, SealTable> = {
  2026: {
    benchmark: {
      cpu: 'AMD Ryzen 7 7800X3D',
      squaringsPerSecond: 1104905,
      tool: 'rite-solver bench (rug 1.30 / GMP), 20 s',
      date: '2026-10-03',
    },
    t: {
      y1: '34868142602589',
      y5: '174340713012943',
      y50: '1743407130129433',
      y1000: '34868142602588650',
    },
  },
};

/** The table for `year`, or the newest one before it if that year was never re-benchmarked. */
export function sealTableFor(year: number): SealTable {
  const years = Object.keys(SEAL_TABLES)
    .map(Number)
    .filter((y) => y <= year)
    .sort((a, b) => b - a);
  const y = years[0] ?? Math.min(...Object.keys(SEAL_TABLES).map(Number));
  return SEAL_TABLES[y]!;
}

export function isSeal(s: unknown): s is Seal {
  return typeof s === 'string' && (SEALS as readonly string[]).includes(s);
}
