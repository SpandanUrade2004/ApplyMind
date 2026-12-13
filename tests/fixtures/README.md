# Test fixtures

One folder per site (`internshala/`, `googleForms/`, ...).

- `synthetic-*.html` are hand-written pages that copy each site's widget structure. They are committed.
- Real application pages: open the form, use **Save Page As → Webpage, HTML only**, and save it into the
  site's folder with a name ending in `.local.html` (for example `internshala/data-science.local.html`).
  These are gitignored because a saved page can contain your name, email or phone.

The e2e tests (`tests/e2e/`) load every `*.html` in a site folder, including your `.local.html` pages.
