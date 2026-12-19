import { requireUser } from './auth';
import { type Env, readConfig } from './config';
import { conversationsResponse } from './conversations';
import { createHttpContext } from './http';
import { dispatchRequest } from './router';
import { demoChatResponse, generateMockReply, healthResponse, runtimeResponse } from './routes';

/** CORS is a browser boundary, not authentication. The demo remains mock-only. */
export async function handleRequest(request: Request, env: Env): Promise<Response> {
  const config = readConfig(env);
  const http = createHttpContext(request);
  return dispatchRequest(request, http, config.allowedOrigins, {
    health: () => healthResponse(config, http),
    runtime: () => runtimeResponse(config, http),
    account: () => requireUser(request, config.supabase),
    conversations: (account, id) =>
      conversationsResponse(
        request,
        account,
        config.historyWriteKey,
        http,
        () => (config.demoEnabled ? generateMockReply : undefined),
        id,
      ),
    chatPath: '/demo/chat',
    chat: () => demoChatResponse(request, config, http),
  });
}
