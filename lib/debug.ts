// Dev-only logging (section 20). Never pass profile data, prompts or keys to this in production paths.
const DEV = import.meta.env.DEV;

export function debug(...args: unknown[]): void {
  if (DEV) console.debug('[ApplyMind]', ...args);
}
