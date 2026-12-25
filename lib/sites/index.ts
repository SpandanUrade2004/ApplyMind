import { ashbyAdapter } from './ashby';
import { googleFormsAdapter } from './googleForms';
import { greenhouseAdapter } from './greenhouse';
import { internshalaAdapter } from './internshala';
import { leverAdapter } from './lever';
import type { SiteAdapter } from './types';

export const SITE_ADAPTERS: SiteAdapter[] = [internshalaAdapter, googleFormsAdapter, greenhouseAdapter, leverAdapter, ashbyAdapter];

export function pickAdapter(href: string): SiteAdapter | undefined {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return undefined;
  }
  return SITE_ADAPTERS.find((a) => a.match(url));
}

/** Site key used for per-site settings: the hostname, plus /forms for Google Forms. */
export function siteKey(href: string): string {
  try {
    const url = new URL(href);
    return url.hostname === 'docs.google.com' && url.pathname.startsWith('/forms') ? 'docs.google.com/forms' : url.hostname;
  } catch {
    return href;
  }
}

export type { SiteAdapter } from './types';
