// pnpm test:models --provider gemini --model <model id> [--base-url http://localhost:3001/v1]
// The key comes from the TEST_API_KEY environment variable only, never from an argument (shell history).
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== '--'),
  options: { provider: { type: 'string', default: 'gemini' }, model: { type: 'string' }, 'base-url': { type: 'string' } },
});
if (!values.model) {
  console.error('Usage: pnpm test:models --provider gemini --model <model id> [--base-url <custom server URL>]');
  process.exit(2);
}
const r = spawnSync('pnpm', ['exec', 'vitest', 'run', 'tests/model-cases/models.live.test.ts'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    MODEL_PROBE: '1',
    TEST_PROVIDER: values.provider,
    TEST_MODEL: values.model,
    ...(values['base-url'] ? { TEST_BASE_URL: values['base-url'] } : {}),
  },
});
process.exit(r.status ?? 1);
