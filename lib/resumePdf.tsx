// One-column ATS resume PDF (section 11.9): standard headings, Helvetica, selectable text; no tables, columns,
// images or icons. Load only from the side panel or dashboard, with a dynamic import (rule 10).
import { Document, Font, Page, StyleSheet, Text, View, pdf } from '@react-pdf/renderer';
import { TODO_MARKER } from './constants';
import type { Profile, TailoredResume } from './types';

// Never split words: "develop-ment" would break keyword search in an ATS.
Font.registerHyphenationCallback((word) => [word]);

const styles = StyleSheet.create({
  page: { fontFamily: 'Helvetica', fontSize: 10, lineHeight: 1.35, paddingVertical: 36, paddingHorizontal: 42, color: '#000000' },
  name: { fontFamily: 'Helvetica-Bold', fontSize: 18, lineHeight: 1.2 },
  contact: { fontSize: 9.5, marginTop: 2 },
  section: { marginTop: 9 },
  heading: { fontFamily: 'Helvetica-Bold', fontSize: 11.5, borderBottomWidth: 0.75, borderBottomColor: '#444444', paddingBottom: 1, marginBottom: 3 },
  entry: { marginBottom: 5 },
  bold: { fontFamily: 'Helvetica-Bold' },
  bullet: { paddingLeft: 10, textIndent: -8 },
});

// The characters the standard PDF fonts can show beyond Latin-1.
const EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');
const REPLACE: Record<string, string> = { '₹': 'INR ', '→': '->', '←': '<-', '≥': '>=', '≤': '<=', '≈': '~', '−': '-', '‑': '-', '‐': '-', '●': '•', '▪': '•', '\u200b': '' };

/** Text the standard fonts can draw: common symbols are written out, accents they lack are dropped. */
export function pdfSafe(text: string): string {
  return [...text]
    .map((c) => {
      if (REPLACE[c] !== undefined) return REPLACE[c];
      if (/\s/.test(c)) return ' ';
      const ok = (x: string) => (x >= ' ' && x <= '~') || (x >= '\u00a1' && x <= '\u00ff') || EXTRA.has(x);
      return ok(c) ? c : [...c.normalize('NFKD')].filter(ok).join('');
    })
    .join('')
    .replace(/ {2,}/g, ' ');
}

const known = (v: string | undefined): v is string => !!v?.trim() && v.trim().toUpperCase() !== TODO_MARKER;
const shortUrl = (u: string) => u.trim().replace(/^https?:\/\/(www\.)?/i, '').replace(/\/+$/, '');

/** Contact lines from the profile. Added here, on the computer, and never part of any AI request. */
export function contactLines(id: Profile['identity']): string[] {
  const place = [id.city, id.state].filter(known).map((s) => s.trim()).join(', ');
  const first = [id.email, id.phone].filter(known).map((s) => s.trim());
  const links = [id.linkedin, id.github, id.portfolio].filter(known).map(shortUrl);
  return [[...first, place].filter(Boolean).join(' | '), links.join(' | ')].filter(Boolean);
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      <Text style={styles.heading} minPresenceAhead={30}>
        {title}
      </Text>
      {children}
    </View>
  );
}

const Bullets = ({ items }: { items: string[] }) => items.map((b, i) => <Text key={i} style={styles.bullet}>{`• ${pdfSafe(b)}`}</Text>);

export function ResumeDocument({ resume: r, identity }: { resume: TailoredResume; identity: Profile['identity'] }) {
  const name = known(identity.fullName) ? pdfSafe(identity.fullName) : '';
  return (
    <Document title={name ? `${name} - Resume` : 'Resume'} {...(name ? { author: name } : {})}>
      <Page size="A4" style={styles.page}>
        {name ? <Text style={styles.name}>{name}</Text> : null}
        {contactLines(identity).map((l) => (
          <Text key={l} style={styles.contact}>
            {pdfSafe(l)}
          </Text>
        ))}
        {r.summary ? (
          <Section title="Summary">
            <Text>{pdfSafe(r.summary)}</Text>
          </Section>
        ) : null}
        {r.skills.length ? (
          <Section title="Skills">
            {r.skills.map((s) => (
              <Text key={s.group}>
                <Text style={styles.bold}>{pdfSafe(s.group)}: </Text>
                {pdfSafe(s.names.join(', '))}
              </Text>
            ))}
          </Section>
        ) : null}
        {r.experience.length ? (
          <Section title="Experience">
            {r.experience.map((e, i) => (
              <View key={i} style={styles.entry}>
                <Text style={styles.bold} minPresenceAhead={24}>
                  {pdfSafe([e.title, e.company].filter(Boolean).join(', '))}
                </Text>
                <Text>{pdfSafe([e.dates, e.mode].filter(Boolean).join(' | '))}</Text>
                <Bullets items={e.bullets} />
              </View>
            ))}
          </Section>
        ) : null}
        {r.projects.length ? (
          <Section title="Projects">
            {r.projects.map((p, i) => (
              <View key={i} style={styles.entry}>
                <Text style={styles.bold} minPresenceAhead={24}>
                  {pdfSafe(p.name)}
                </Text>
                {p.tech.length || p.link ? <Text>{pdfSafe([p.tech.join(', '), p.link ? shortUrl(p.link) : ''].filter(Boolean).join(' | '))}</Text> : null}
                <Bullets items={p.bullets} />
              </View>
            ))}
          </Section>
        ) : null}
        {r.education.length ? (
          <Section title="Education">
            {r.education.map((e, i) => (
              <View key={i} style={{ marginBottom: 3 }} wrap={false}>
                <Text style={styles.bold}>{pdfSafe(e.title)}</Text>
                <Text>{pdfSafe([e.place, e.dates, e.score].filter(Boolean).join(' | '))}</Text>
              </View>
            ))}
          </Section>
        ) : null}
        {r.certifications.length ? (
          <Section title="Certifications">
            {r.certifications.map((c) => (
              <Text key={c}>{pdfSafe(c)}</Text>
            ))}
          </Section>
        ) : null}
        {r.languages.length ? (
          <Section title="Languages">
            <Text>{pdfSafe(r.languages.join(', '))}</Text>
          </Section>
        ) : null}
      </Page>
    </Document>
  );
}

/** Page objects in the file; the PDF writer leaves their dictionaries uncompressed. */
export function countPages(bytes: Uint8Array): number {
  return (new TextDecoder('latin1').decode(bytes).match(/\/Type\s*\/Page(?![A-Za-z])/g) ?? []).length;
}

export async function renderResume(resume: TailoredResume, identity: Profile['identity']): Promise<{ blob: Blob; pageCount: number }> {
  const blob = await pdf(<ResumeDocument resume={resume} identity={identity} />).toBlob();
  return { blob, pageCount: countPages(new Uint8Array(await blob.arrayBuffer())) };
}
