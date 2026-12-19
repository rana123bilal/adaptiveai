import { API_PREFIX, isUuid } from '@adaptiveai/shared';
import { meResponse, type VerifiedAccount } from './auth';
import { checkOrigin, type HttpContext, preflightResponse, RequestError } from './http';

interface ApiRoutes {
  health(): Response;
  runtime(): Response;
  account(): Promise<VerifiedAccount>;
  conversations(account: VerifiedAccount, id?: string): Promise<Response>;
  chatPath: `/${string}`;
  chat(): Promise<Response>;
  trial?(): Promise<Response>;
}

const conversationPath = `${API_PREFIX}/conversations`;
const authorizedGet = { methods: ['GET'], allowedHeaders: ['authorization'] };
const readOnly = { methods: ['GET', 'HEAD'], allowedHeaders: [] };
const jsonPost = { methods: ['POST'], allowedHeaders: ['content-type'] };

function matchRoute(path: string, routes: ApiRoutes, http: HttpContext) {
  switch (path) {
    case `${API_PREFIX}/health`:
      return { ...readOnly, handle: routes.health };
    case `${API_PREFIX}/runtime`:
      return { ...readOnly, handle: routes.runtime };
    case `${API_PREFIX}/me`:
      return { ...authorizedGet, handle: async () => meResponse(await routes.account(), http) };
    case conversationPath:
      return { ...authorizedGet, handle: async () => routes.conversations(await routes.account()) };
    case `${API_PREFIX}/trial/chat`:
      return routes.trial ? { ...jsonPost, handle: routes.trial } : undefined;
    case `${API_PREFIX}${routes.chatPath}`:
      return { ...jsonPost, handle: routes.chat };
  }
  if (!path.startsWith(`${conversationPath}/`)) return;
  const [id, resource, ...extra] = path.slice(conversationPath.length + 1).split('/');
  if (!isUuid(id) || extra.length || (resource !== undefined && resource !== 'messages')) return;
  return {
    methods: resource === 'messages' ? ['GET', 'POST'] : ['PATCH', 'DELETE'],
    allowedHeaders: ['authorization', 'content-type'],
    handle: async () => routes.conversations(await routes.account(), id.toLowerCase()),
  };
}

/** Each entry supplies just its own chat route. CORS applies even to routing errors. */
export async function dispatchRequest(
  request: Request,
  http: HttpContext,
  allowedOrigins: readonly string[],
  routes: ApiRoutes,
): Promise<Response> {
  const deniedOrigin = checkOrigin(request, allowedOrigins, http);
  if (deniedOrigin) return deniedOrigin;

  const route = matchRoute(new URL(request.url).pathname, routes, http);
  if (!route) return http.fail(404, 'NOT_FOUND', 'This endpoint is not available.');
  if (request.method === 'OPTIONS') {
    return preflightResponse(request, http, route.methods, route.allowedHeaders);
  }
  if (!route.methods.includes(request.method)) {
    http.headers.set('Allow', [...route.methods, 'OPTIONS'].join(', '));
    return http.fail(405, 'METHOD_NOT_ALLOWED', 'This endpoint does not support that method.');
  }

  try {
    return await route.handle();
  } catch (error) {
    if (request.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
      return http.fail(408, 'REQUEST_CANCELLED', 'The request was cancelled.');
    }
    if (error instanceof RequestError) return http.fail(error.status, error.code, error.message);
    return http.fail(500, 'INTERNAL_ERROR', 'The request could not be completed. Please try again.');
  }
}
