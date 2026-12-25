// Ashby job boards (jobs.ashbyhq.com). Every question is an .ashby-application-form-field-entry (or a fieldset) with its
// text in .ashby-application-form-question-title. Yes / No questions are toggle buttons; lists and city search are
// comboboxes that open as you type; dates are a text box with a calendar (MM/DD/YYYY).
import { cleanText, stripRequiredMarker, tidy, type SiteAdapter } from './types';

const ENTRY = '[data-field-path], .ashby-application-form-field-entry';

export const ashbyAdapter: SiteAdapter = {
  id: 'ashby',
  match: (url) => url.hostname === 'jobs.ashbyhq.com',
  describe: (el) => {
    const entry = el.closest(ENTRY);
    if (!entry && el.matches('input[type="file"]')) return { label: 'Autofill from resume (optional)' };
    const title = entry?.querySelector('.ashby-application-form-question-title');
    const raw = cleanText(title);
    if (!raw) return undefined;
    const { text, required } = stripRequiredMarker(raw);
    const about = cleanText(entry!.querySelector('.ashby-application-form-question-description'));
    const helperText = [about, el.matches('.ashby-application-form-input-date') ? 'MM/DD/YYYY' : ''].filter(Boolean).join(' ');
    return { label: text, ...(helperText ? { helperText } : {}), required: required || /(^|\s)_required_/.test(title!.className) };
  },
  jobFrom: (doc) => {
    // "Applied AI Engineer @ Netic"
    const role = cleanText(doc.querySelector('.ashby-job-posting-heading'));
    const m = /^(.+) @ (.+)$/.exec(tidy(doc.title));
    return { ...(m?.[2] ? { company: m[2] } : {}), ...(role || m?.[1] ? { role: role || m![1]! } : {}) };
  },
};
