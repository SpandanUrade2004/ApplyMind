import { createRequire } from 'node:module';
import path from 'node:path';
import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';
import { API_HOST_PERMISSIONS, OPTIONAL_HOST_PERMISSIONS, APP_NAME, TARGET_SITE_MATCHES } from './lib/constants';

// The ONNX runtime that Transformers.js uses (WebGPU build, JSEP variant) is copied into the extension under /ort/:
// extension CSP only allows scripts from the extension itself, so it cannot be loaded from a CDN (section 10).
const ORT_FILES = ['ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm'];
function ortDistDir(): string {
  const fromTransformers = createRequire(createRequire(import.meta.url).resolve('@huggingface/transformers'));
  return path.dirname(fromTransformers.resolve('onnxruntime-web/webgpu'));
}

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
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
    description: 'Fill job applications from your own profile and answer bank. You always click Submit.',
    permissions: ['storage', 'unlimitedStorage', 'sidePanel', 'offscreen', 'activeTab', 'scripting', 'tabs'],
    host_permissions: [...TARGET_SITE_MATCHES, ...API_HOST_PERMISSIONS],
    optional_host_permissions: [...OPTIONAL_HOST_PERMISSIONS],
    content_security_policy: {
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
    },
    action: { default_title: APP_NAME },
  },
});
