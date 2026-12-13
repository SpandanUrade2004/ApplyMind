// Saved pages are the server HTML without the site's JavaScript. This undoes what that JavaScript would
// do on load, so the scanner sees the page the way it looks live.
export function prepareFixtureHtml(site: string, html: string): string {
  if (site === 'googleForms') {
    // Google Forms ships text inputs as disabled + aria-disabled and enables them once its script runs.
    return html
      .replace(/(<(?:input|textarea)\b[^>]*?)\s+disabled(?:="[^"]*")?/gi, '$1')
      .replace(/(<(?:input|textarea)\b[^>]*?)\s+aria-disabled="true"/gi, '$1');
  }
  return html;
}
