// Greenhouse job boards (job-boards.greenhouse.io and the older boards.greenhouse.io, also embedded in company sites).
// Dropdowns are react-select comboboxes (lib/combo.ts). File boxes are labelled "Attach"; the real name is on the group.
import { cleanText, stripRequiredMarker, tidy, type SiteAdapter } from './types';

export const greenhouseAdapter: SiteAdapter = {
  id: 'greenhouse',
  match: (url) => /^(job-)?boards(\.eu)?\.greenhouse\.io$/.test(url.hostname),
  describe: (el) => {
    if (!(el instanceof HTMLInputElement) || el.type !== 'file') return undefined;
    const label = cleanText(el.closest('.file-upload, [role="group"], .field')?.querySelector('.upload-label, label:not(.visually-hidden)'));
    if (!label) return undefined;
    const { text, required } = stripRequiredMarker(label);
    return { label: text, required };
  },
  jobFrom: (doc) => {
    // "Job Application for Associate Backend Engineer at GitLab"
    const m = /^Job Application for (.+) at (.+)$/.exec(tidy(doc.title));
    const role = cleanText(doc.querySelector('.job__title h1, h1.app-title')) || m?.[1];
    const company = m?.[2] ?? cleanText(doc.querySelector('.company-name')).replace(/^at\s+/i, '');
    return { ...(company ? { company } : {}), ...(role ? { role } : {}) };
  },
  jdSelector: '.job__description, #content',
};
