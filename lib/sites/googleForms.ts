// Google Forms: every question is a [role=listitem] with a [role=heading] title. Choices are ARIA widgets:
// [role=radiogroup] > [role=radio], [role=checkbox] lists, and [role=listbox] dropdowns with [role=option].
import { cleanText, stripRequiredMarker, tidy, type SiteAdapter } from './types';

function question(el: Element): Element | null {
  return el.closest('[role="listitem"]');
}

export const googleFormsAdapter: SiteAdapter = {
  id: 'googleForms',
  match: (url) => url.hostname === 'docs.google.com' && url.pathname.startsWith('/forms'),
  describe: (el) => {
    const q = question(el);
    const heading = q?.querySelector('[role="heading"]');
    if (!heading) return undefined;
    const { text, required } = stripRequiredMarker(cleanText(heading));
    // The description sits right after the heading block, when present.
    const headingBlock = heading.parentElement;
    const desc = headingBlock?.nextElementSibling;
    const helperText = desc && !desc.querySelector('input, textarea, [role]') ? tidy(desc.textContent ?? '') : '';
    return {
      label: text,
      ...(helperText ? { helperText } : {}),
      required: required || heading.querySelector('[aria-label="Required question"]') !== null,
    };
  },
  // The form's title is the best local hint of what it is for ("Data Analyst Intern — Application").
  job: { role: '[role="heading"][aria-level="1"]' },
  checkboxGroupKey: (el) => question(el) ?? undefined,
};
