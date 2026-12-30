// Draws a PDF's pages for the resume preview (side panel's Resume tab, dashboard's Resumes page). Import dynamically: it brings pdfjs-dist along.
import { getDocument } from './pdfjs';

/** One canvas per page (the first `most` pages), sharp at `width` CSS pixels. */
export async function drawPdf(blob: Blob, width: number, most = Infinity): Promise<HTMLCanvasElement[]> {
  const task = getDocument({ data: await blob.arrayBuffer(), useSystemFonts: true });
  try {
    const pdf = await task.promise;
    const pages: HTMLCanvasElement[] = [];
    for (let n = 1; n <= Math.min(pdf.numPages, most); n++) {
      const page = await pdf.getPage(n);
      const scale = (width / page.getViewport({ scale: 1 }).width) * Math.max(2, window.devicePixelRatio);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      await page.render({ canvas, viewport }).promise;
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', `Page ${n} of ${pdf.numPages} of your resume`);
      pages.push(canvas);
    }
    return pages;
  } finally {
    await task.destroy();
  }
}
