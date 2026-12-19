import {
  type ChatRuntimeResponse,
  type DemoChatResponse,
  type DemoScenario,
  type HealthResponse,
  MAX_DEMO_BODY_BYTES,
  parseDemoChatRequest,
} from '@adaptiveai/shared';
import type { AppConfig } from './config';
import { type HttpContext, RequestError, readJson } from './http';
import { MockChatProvider } from './providers/mock';
import { type ChatGenerationInput, ProviderUnavailableError } from './providers/provider';

export function runtimeResponse(config: AppConfig, http: HttpContext): Response {
  const body: ChatRuntimeResponse = {
    mode: 'mock',
    available: config.demoEnabled,
    model: 'adaptiveai-mock-v1',
  };
  return http.json(body);
}

export function healthResponse(config: AppConfig, http: HttpContext): Response {
  const body: HealthResponse = {
    service: 'adaptiveai-api',
    status: 'ok',
    stage: 'chat-shell',
    mode: 'mock',
    dependencies: { gemini: 'not-configured', supabase: config.supabase ? 'configured' : 'not-configured' },
  };
  return http.json(body);
}

export async function demoChatResponse(
  request: Request,
  config: AppConfig,
  http: HttpContext,
): Promise<Response> {
  if (!config.demoEnabled) {
    return http.fail(503, 'DEMO_DISABLED', 'The demo endpoint is disabled in this environment.');
  }
  const input = parseDemoChatRequest(await readJson(request, MAX_DEMO_BODY_BYTES));
  if (!input.success) return http.fail(400, 'INVALID_REQUEST', input.message);

  const result = await generateMockReply(
    { content: input.data.content, signal: request.signal },
    input.data.scenario,
  );
  const body: DemoChatResponse = {
    requestId: http.requestId,
    clientRequestId: input.data.clientRequestId,
    mode: 'mock',
    model: result.model,
    message: { id: `mock-${input.data.clientRequestId}`, role: 'assistant', content: result.content },
  };
  return http.json(body);
}

export async function generateMockReply(input: ChatGenerationInput, scenario?: DemoScenario) {
  const provider = new MockChatProvider(scenario);
  try {
    const result = await provider.generate(input);
    return { ...result, model: provider.model, finishReason: 'stop' as const };
  } catch (error) {
    if (error instanceof ProviderUnavailableError) {
      throw new RequestError(503, 'DEMO_FAILURE', 'This is a simulated provider failure. Please try again.');
    }
    throw error;
  }
}
