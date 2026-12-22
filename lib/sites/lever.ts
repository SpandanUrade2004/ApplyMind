// Lever job sites (jobs.lever.co). Every question is an .application-question with its text in .application-label;
// the controls only have generated names. "Current location" is a city search that empties itself unless a result is picked.
import { cleanText, stripRequiredMarker, tidy, type SiteAdapter } from './types';

export const leverAdapter: SiteAdapter = {
  id: 'lever',
  match: (url) => /^jobs(\.eu)?\.lever\.co$/.test(url.hostname),
  describe: (el) => {
    const q = el.closest('.application-question');
    const label = cleanText(q?.querySelector('.application-label .text') ?? q?.querySelector('.application-label'));
    if (!label) return undefined;
    const { text, required } = stripRequiredMarker(label);
    return { label: text, required };
  },
  typeahead: (el) => (el.matches('input.location-input') ? '.dropdown-results .dropdown-location' : undefined),
  jobFrom: (doc) => {
    // "Palantir Technologies - Administrative Business Partner"
    const role = cleanText(doc.querySelector('.posting-header h2'));
    const title = tidy(doc.title);
    const company = role && title.endsWith(` - ${role}`) ? title.slice(0, -role.length - 3) : cleanLogo(doc);
    return { ...(company ? { company } : {}), ...(role ? { role } : {}) };
  },
};

const cleanLogo = (doc: Document) => tidy(doc.querySelector('.main-header-logo img')?.getAttribute('alt') ?? '').replace(/\s+logo$/i, '');
