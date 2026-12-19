import { meResponse } from './auth';
import { type Env, readConfig } from './config';
import { createHttpContext } from './http';
import { dispatchRequest } from './router';
import { demoChatResponse, healthResponse, runtimeResponse } from './routes';

/** CORS is a browser boundary, not authentication. The demo remains mock-only. */
export async function handleRequest(request: Request, env: Env): Promise<Response> {
  const config = readConfig(env);
  const http = createHttpContext(request);
  return dispatchRequest(request, http, config.allowedOrigins, {
    health: () => healthResponse(config, http),
    runtime: () => runtimeResponse(config, http),
    me: () => meResponse(request, config.supabase, http),
    chatPath: '/demo/chat',
    chat: () => demoChatResponse(request, config, http),
  });
}
