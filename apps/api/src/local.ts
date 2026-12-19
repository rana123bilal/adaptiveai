import { createLocalHandler } from './local/app';

// Explicit local development entrypoint. wrangler.jsonc deploys src/index.ts.
export default { fetch: createLocalHandler() };
