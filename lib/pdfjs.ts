// pdfjs-dist with its bundled worker. Heavy: reach it only through a dynamic import, from the dashboard or side panel (rule 10).
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = workerUrl;

export { getDocument };
