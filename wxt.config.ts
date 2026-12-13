import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';
import { API_HOST_PERMISSIONS, APP_NAME, TARGET_SITE_MATCHES } from './lib/constants';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  vite: () => ({
    plugins: [tailwindcss()],
  }),
  manifest: {
    name: APP_NAME,
    description: 'Fill job applications from your own profile and answer bank. You always click Submit.',
    permissions: ['storage', 'unlimitedStorage', 'sidePanel', 'offscreen', 'activeTab', 'scripting', 'tabs'],
    host_permissions: [...TARGET_SITE_MATCHES, ...API_HOST_PERMISSIONS],
    content_security_policy: {
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
    },
    action: { default_title: APP_NAME },
  },
});
