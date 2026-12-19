import { handleHostedRequest } from './hosted/app';

export type { HostedEnv } from './hosted/config';
export { handleHostedRequest };

export default { fetch: handleHostedRequest };
