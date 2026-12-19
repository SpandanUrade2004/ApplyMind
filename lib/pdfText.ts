// Text from a PDF resume, read in the dashboard with pdfjs-dist (rule 10: never in content or background).
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = workerUrl;

interface Item {
  str: string;
  transform: number[];
  hasEOL?: boolean;
}

/** Page text with line breaks where the y position changes, so headers and bullets stay on their own lines. */
export async function pdfToText(data: ArrayBuffer): Promise<string> {
  const task = getDocument({ data });
  const pdf = await task.promise;
  const pages: string[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const content = await (await pdf.getPage(n)).getTextContent();
    let line = '';
    let lastY: number | undefined;
    const lines: string[] = [];
    for (const raw of content.items as unknown as Item[]) {
      if (typeof raw.str !== 'string') continue;
      const y = Math.round(raw.transform[5] ?? 0);
      if (lastY !== undefined && Math.abs(y - lastY) > 2) {
        lines.push(line.trim());
        line = '';
      }
      line += raw.str;
      if (raw.hasEOL) {
        lines.push(line.trim());
        line = '';
      }
      lastY = y;
    }
    if (line.trim()) lines.push(line.trim());
    pages.push(lines.filter(Boolean).join('\n'));
  }
  await task.destroy();
  return pages.join('\n\n');
}
