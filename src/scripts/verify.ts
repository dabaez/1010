// Re-checks a drand round from the visitor's own browser: fetches it from a
// drand relay (not from us), verifies the BLS signature against the League of
// Entropy's public key, and compares the randomness with what we published.

import { DRAND_CHAIN, DRAND_RELAYS } from '../shared/beacon';
import { fmt } from './api';
import { t } from './lang';

export async function verifyDrandInBrowser(round: number, expectedRandomness: string): Promise<string> {
  const { fetchBeacon, HttpCachingChain, HttpChainClient } = await import('drand-client');
  const opts = {
    disableBeaconVerification: false,
    noCache: false,
    chainVerificationParams: { chainHash: DRAND_CHAIN.hash, publicKey: DRAND_CHAIN.publicKey },
  };
  let lastError: unknown = null;
  for (const relay of DRAND_RELAYS) {
    try {
      const client = new HttpChainClient(new HttpCachingChain(`${relay}/${DRAND_CHAIN.hash}`, opts), opts);
      const beacon = await fetchBeacon(client, round);
      if (beacon.randomness.toLowerCase() !== expectedRandomness.toLowerCase()) {
        throw new Error(t(`MISMATCH: drand dice ${beacon.randomness} para la ronda ${round}`, `MISMATCH: drand says ${beacon.randomness} for round ${round}`));
      }
      return t(
        `Verificado en tu navegador: la ronda ${fmt(round)} está firmada por drand y coincide.`,
        `Verified in your browser: round ${fmt(round)} is signed by drand and matches.`,
      );
    } catch (e) {
      if (String((e as Error).message).startsWith('MISMATCH')) throw e;
      lastError = e;
    }
  }
  throw lastError ?? new Error(t('ningún relay de drand respondió', 'no drand relay answered'));
}
