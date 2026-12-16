// Internshala application form: cover letter is a Quill editor (contenteditable .ql-editor), availability is a
// native radio group, and assessment questions are textareas inside question containers.
// Selectors are best-effort until real saved pages land in tests/fixtures/internshala/.
import { cleanText, stripRequiredMarker, type SiteAdapter } from './types';

const CONTAINERS = '.form-group, .assessment_question, .additional_question, .question-container, .question_container, .form-field';
const HEADINGS = 'label, .question-heading, .assessment_question_heading, .question_heading, .heading, h3, h4';
const CONTROLS = 'input:not([type="hidden"]), select, textarea, [contenteditable="true"], [contenteditable=""]';

export const internshalaAdapter: SiteAdapter = {
  id: 'internshala',
  match: (url) => url.hostname === 'internshala.com' || url.hostname.endsWith('.internshala.com'),
  describe: (el) => {
    const box = el.closest(CONTAINERS);
    if (!box) return undefined;
    // Only use the container heading when the container holds one question
    // (a radio group counts as one question).
    const isRadio = el instanceof HTMLInputElement && el.type === 'radio';
    const others = Array.from(box.querySelectorAll(CONTROLS)).filter(
      (c) => !(c instanceof HTMLInputElement && c.type === 'radio'),
    );
    if (isRadio ? others.length > 0 : others.length > 1) return undefined;
    const heading = box.querySelector(HEADINGS);
    const raw = cleanText(heading);
    if (!raw) return undefined;
    const { text, required } = stripRequiredMarker(raw);
    return { label: text, required };
  },
  job: { company: '.easy_apply_meta .company-name', role: '.easy_apply_meta .job-internship-name' },
  jdSelector: '.internship_details, .detail_view',
};
