// Content script (all frames on target sites). Week 2 adds the scanner, filler and edit tracker.
// Never import React, pdfjs-dist or @react-pdf/renderer here (rule 10).
import { defineContentScript } from 'wxt/utils/define-content-script';
import { TARGET_SITE_MATCHES } from '@/lib/constants';
import { debug } from '@/lib/debug';

export default defineContentScript({
  matches: [...TARGET_SITE_MATCHES],
  allFrames: true,
  runAt: 'document_idle',
  main() {
    debug('content script ready', location.host);
  },
});
