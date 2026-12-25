import { createRequire } from 'node:module';
import path from 'node:path';
import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';
import { API_HOST_PERMISSIONS, OPTIONAL_HOST_PERMISSIONS, APP_NAME, FILL_COMMAND, TARGET_SITE_MATCHES } from './lib/constants';

// The ONNX runtime that Transformers.js uses (WebGPU build, JSEP variant) is copied into the extension under /ort/:
// extension CSP only allows scripts from the extension itself, so it cannot be loaded from a CDN (section 10).
const ORT_FILES = ['ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm'];
function ortDistDir(): string {
  const fromTransformers = createRequire(createRequire(import.meta.url).resolve('@huggingface/transformers'));
  return path.dirname(fromTransformers.resolve('onnxruntime-web/webgpu'));
}

/**
 * Public key that fixes the extension ID to EXTENSION_ID whatever folder it is loaded from. Without it Chrome derives
 * the ID from the folder path, and moving the folder loses the saved data. Not a secret: it is only the public half.
 * APPLYMIND_PATH_ID=1 builds without it, to open data saved under an old path-based ID once more.
 */
const EXTENSION_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEArzVk5LoqfjxCf00eJYvB6vUexV1Sorl9EQL8m+I8bEtfl8s8rxHiGHVnVMRH86ZhzrZq9hCIuzwq6NKflXIpJmoUAgaDB7hiTkb8q0LvCwcF9lxEcnOWp8MgoljbHT6YcFqgR+samiNRMXMnfg7PRF7FeqdbdjOT8lIX1FXGmpCdcTTx8vHAIu2VpL3gktek3T8U0HouZ/4R1R9s+13vu2zHCpTmfoFv3p/U3/EsWGZb94/zkjscNbovAHCnTRIXQpe7ldJQ+6qiMRxAZDCvGs7vqnl5tf8ukXc+vNUWzPiakwXZ/9zVJ5FjcKQWSLw5HkxQScOLv6M7GHJAxRdpPQIDAQAB';
// EXTENSION_ID: cmegflfinjgmlhpiogmnomokiijcjbfb

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  // Browser tests build into their own folder, so they never replace the build that is loaded in Chrome.
  ...(process.env.APPLYMIND_OUT ? { outDirTemplate: process.env.APPLYMIND_OUT } : {}),
  hooks: {
    'build:publicAssets': (_wxt, files) => {
      const dir = ortDistDir();
      for (const f of ORT_FILES) files.push({ absoluteSrc: path.join(dir, f), relativeDest: `ort/${f}` });
    },
  },
  vite: () => ({
    plugins: [tailwindcss()],
  }),
  manifest: {
    name: APP_NAME,
    ...(process.env.APPLYMIND_PATH_ID ? {} : { key: EXTENSION_KEY }),
    description: 'Fill job applications from your own profile and answer bank. You always click Submit.',
    permissions: ['storage', 'unlimitedStorage', 'sidePanel', 'offscreen', 'activeTab', 'scripting', 'tabs'],
    host_permissions: [...TARGET_SITE_MATCHES, ...API_HOST_PERMISSIONS],
    optional_host_permissions: [...OPTIONAL_HOST_PERMISSIONS],
    content_security_policy: {
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
    },
    action: { default_title: APP_NAME },
    commands: { [FILL_COMMAND]: { suggested_key: { default: 'Alt+Shift+F' }, description: 'Fill the form on this page' } },
  },
});
