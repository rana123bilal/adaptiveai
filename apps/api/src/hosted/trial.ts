import { MAX_GEMINI_BODY_BYTES, parseGeminiChatRequest, type TrialChatResponse } from '@adaptiveai/shared';
import { type HttpContext, RequestError, readJson } from '../http';
import { generateWorkersReply, WORKERS_MODEL } from '../workers-ai';
import type { EdgeRequest, HostedConfig } from './config';
import { reserveGeneration } from './quota';

const unavailable = () => new RequestError(503, 'TRIAL_UNAVAILABLE', 'Live visitor chat is unavailable.');

function connectingAddress(request: EdgeRequest): string {
  const address = request.headers.get('CF-Connecting-IP');
  if (!request.cf || !address || !/^[0-9a-fA-F:.]{2,45}$/.test(address)) throw unavailable();
  if (address.includes(':')) {
    try {
      return new URL(`https://[${address}]/`).hostname;
    } catch {
      throw unavailable();
    }
  }
  const octets = address.split('.');
  if (
    octets.length !== 4 ||
    octets.some((octet) => !/^(?:0|[1-9]\d{0,2})$/.test(octet) || Number(octet) > 255)
  )
    throw unavailable();
  return address;
}

/** Only this daily, purpose-specific tag leaves the Worker for quota tracking. */
async function visitorTag(request: EdgeRequest, secret: string): Promise<string> {
  const address = connectingAddress(request);
  const day = new Date().toISOString().slice(0, 10);
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const digest = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(`adaptiveai/trial/v1\n${day}\n${address}`),
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function trialResponse(
  request: EdgeRequest,
  config: HostedConfig,
  http: HttpContext,
): Promise<Response> {
  const origin = request.headers.get('Origin');
  if (!origin || origin === 'null' || !config.allowedOrigins.includes(origin))
    throw new RequestError(403, 'ORIGIN_NOT_ALLOWED', 'This browser origin is not allowed.');
  if (request.headers.has('Authorization'))
    throw new RequestError(400, 'INVALID_REQUEST', 'Visitor chat does not accept account credentials.');
  const { ai, historyWriteKey, supabase } = config;
  if (!config.trial || !ai || !historyWriteKey || !supabase) throw unavailable();

  const input = parseGeminiChatRequest(await readJson(request, MAX_GEMINI_BODY_BYTES));
  if (!input.success) return http.fail(400, 'INVALID_REQUEST', input.message);
  const { clientRequestId, content, history } = input.data;
  const visitor = await visitorTag(request, historyWriteKey);
  const { signal } = request;
  await reserveGeneration({ project: supabase, signal, visitor }, historyWriteKey, clientRequestId);
  const reply = await generateWorkersReply({ content, history, signal }, ai, true);
  const response: TrialChatResponse = {
    requestId: http.requestId,
    clientRequestId,
    mode: 'workers-ai',
    model: WORKERS_MODEL,
    message: { id: `workers-ai-${clientRequestId}`, role: 'assistant', content: reply.content },
    finishReason: reply.finishReason,
  };
  return http.json(response);
}
