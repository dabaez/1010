// The two languages of the site. Spanish lives at the root and English under
// /en/. Both texts are written side by side where they are used:
// t('El templo', 'The temple').

export type Lang = 'es' | 'en';

/** getStaticPaths for pages under src/pages/[...lang]/: one page per language. */
export const langPaths = () => [{ params: { lang: undefined } }, { params: { lang: 'en' } }];

export const langOfPath = (path: string): Lang => (/^\/en(\/|$)/.test(path) ? 'en' : 'es');

export const translator =
  (lang: Lang) =>
  (es: string, en: string): string =>
    lang === 'en' ? en : es;

/** A site path such as /tower/ in the given language. */
export const pathIn = (lang: Lang, path: string): string => (lang === 'en' ? `/en${path}` : path);

/** The same page in the other language. */
export const otherPath = (path: string): string =>
  langOfPath(path) === 'en' ? path.slice(3) || '/' : `/en${path}`;
