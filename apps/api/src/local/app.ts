import { requireUser } from '../auth';
import { conversationsResponse } from '../conversations';
import { createHttpContext } from '../http';
import { dispatchRequest } from '../router';
import { isLoopbackUrl, type LocalEnv, readLocalConfig } from './config';
import { LocalRequestLimiter } from './limits';
import { generateLocalReply, localChatResponse, localHealthResponse, localRuntimeResponse } from './routes';

/** Each local Worker process owns one intentionally small, non-durable limiter. */
export function createLocalHandler() {
  const limiter = new LocalRequestLimiter();
  return async function handleLocalRequest(request: Request, env: LocalEnv): Promise<Response> {
    const http = createHttpContext(request);
    if (!isLoopbackUrl(request.url))
      return http.fail(403, 'LOCAL_ONLY', 'This endpoint is available only on loopback.');
    const origin = request.headers.get('Origin');
    if (origin && !isLoopbackUrl(origin))
      return http.fail(403, 'LOCAL_ONLY', 'This endpoint accepts only local browser origins.');

    const config = readLocalConfig(env);
    return dispatchRequest(request, http, config.allowedOrigins, {
      health: () => localHealthResponse(config, http),
      runtime: () => localRuntimeResponse(config, http),
      account: () => requireUser(request, config.supabase),
      conversations: (account, id) =>
        conversationsResponse(
          request,
          account,
          config.historyWriteKey,
          http,
          () => (config.available ? (input) => generateLocalReply(input, config, limiter) : undefined),
          id,
        ),
      chatPath: '/local/chat',
      chat: () => localChatResponse(request, config, http, limiter),
    });
  };
}
