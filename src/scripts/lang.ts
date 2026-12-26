// The language of the page this script runs in.

import { pathIn, translator, type Lang } from '../shared/i18n';

export const lang: Lang = document.documentElement.lang === 'en' ? 'en' : 'es';
export const t = translator(lang);
export const href = (path: string) => pathIn(lang, path);
