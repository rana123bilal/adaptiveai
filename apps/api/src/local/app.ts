import { API_PREFIX } from '@adaptiveai/shared';
import { checkOrigin, createHttpContext, preflightResponse, RequestError } from '../http';
import { GeminiProviderError } from '../providers/gemini';
import { isLoopbackUrl, readLocalConfig, type LocalEnv } from './config';
import { LocalRequestLimiter } from './limits';
import { localChatResponse, localHealthResponse, localRuntimeResponse } from './routes';

/** Each local Worker process owns one intentionally small, non-durable limiter. */
export function createLocalHandler() {
  const limiter = new LocalRequestLimiter();
  return async function handleLocalRequest(request: Request, env: LocalEnv): Promise<Response> {
    const http = createHttpContext(request);
    if (!isLoopbackUrl(request.url)) return http.fail(403, 'LOCAL_ONLY', 'This endpoint is available only on loopback.');
    const config = readLocalConfig(env);
    const origin = request.headers.get('Origin');
    if (origin && !isLoopbackUrl(origin)) return http.fail(403, 'LOCAL_ONLY', 'This endpoint accepts only local browser origins.');
    const deniedOrigin = checkOrigin(request, config.allowedOrigins, http);
    if (deniedOrigin) return deniedOrigin;

    const path = new URL(request.url).pathname;
    const isChat = path === `${API_PREFIX}/local/chat`;
    const isRuntime = path === `${API_PREFIX}/runtime`;
    const isHealth = path === `${API_PREFIX}/health`;
    if (!isChat && !isRuntime && !isHealth) return http.fail(404, 'NOT_FOUND', 'This endpoint is not available.');
    const methods = isChat ? ['POST'] : ['GET', 'HEAD'];
    if (request.method === 'OPTIONS') return preflightResponse(request, http, methods, isChat ? ['content-type'] : []);
    if (!methods.includes(request.method)) {
      http.headers.set('Allow', [...methods, 'OPTIONS'].join(', '));
      return http.fail(405, 'METHOD_NOT_ALLOWED', 'This endpoint does not support that method.');
    }
    try {
      if (isRuntime) return localRuntimeResponse(config, http);
      if (isHealth) return localHealthResponse(config, http);
      return await localChatResponse(request, config, http, limiter);
    } catch (error) {
      if (request.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        return http.fail(408, 'REQUEST_CANCELLED', 'The request was cancelled.');
      }
      if (error instanceof RequestError || error instanceof GeminiProviderError) {
        return http.fail(error.status, error.code, error.message);
      }
      return http.fail(500, 'INTERNAL_ERROR', 'The request could not be completed. Please try again.');
    }
  };
}
