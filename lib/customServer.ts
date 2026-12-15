// Custom OpenAI-compatible servers (FreeLLMAPI, Ollama, LM Studio): which origins need a runtime permission.
import { DEFAULT_CUSTOM_BASE_URL } from './constants';

/** Hosts covered by the manifest's host_permissions (any port). */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

export type BaseUrlCheck = { ok: true; origin: string; needsPermission: boolean } | { ok: false; error: string };

/** Checks a custom base URL; `origin` is the match pattern to request when the host is not local. */
export function checkCustomBaseUrl(raw: string | undefined): BaseUrlCheck {
  const text = raw?.trim() || DEFAULT_CUSTOM_BASE_URL;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: `"${text}" is not a valid URL — it should look like ${DEFAULT_CUSTOM_BASE_URL}` };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: 'The base URL must start with http:// or https://' };
  }
  return { ok: true, origin: `${url.protocol}//${url.hostname}/*`, needsPermission: !LOCAL_HOSTS.has(url.hostname) };
}
