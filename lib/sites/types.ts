// A site adapter overrides label extraction and option discovery for one site's custom widgets (section 8.1).
export interface FieldDescription {
  label?: string;
  helperText?: string;
  required?: boolean;
}

export interface SiteAdapter {
  id: string;
  match: (url: URL) => boolean;
  /** Label / helper text for a control, or undefined to use generic extraction. */
  describe?: (el: Element) => FieldDescription | undefined;
  /** Key used to group ARIA checkboxes that belong to one question. */
  checkboxGroupKey?: (el: Element) => Element | undefined;
  /** Selectors for the company and role this form is for (application log). */
  job?: { company?: string; role?: string };
  /** For sites where the names need more than a selector (e.g. only in the page title). */
  jobFrom?: (doc: Document) => { company?: string; role?: string };
  /** Selector for the suggestions of a search box that only accepts a pick from its list. */
  typeahead?: (el: Element) => string | undefined;
  /** Selector for the main JD text on job pages (used from week 7). */
  jdSelector?: string;
}

/** Visible text of an element with form controls and our own markers removed, whitespace collapsed. */
export function cleanText(el: Element | null | undefined): string {
  if (!el) return '';
  const clone = el.cloneNode(true) as Element;
  clone
    .querySelectorAll('input, select, textarea, button, script, style, [role="listbox"], [role="radiogroup"], [aria-hidden="true"]')
    .forEach((n) => n.remove());
  return tidy(clone.textContent ?? '');
}

export function tidy(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Strips trailing required markers ("*", "(required)") from label text. */
export function stripRequiredMarker(label: string): { text: string; required: boolean } {
  const required = /[*✱]\s*$|\(\s*required\s*\)\s*$/i.test(label);
  return { text: label.replace(/(\s*[*✱]|\s*\(\s*required\s*\))+\s*$/i, '').trim(), required };
}
