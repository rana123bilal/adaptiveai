import { isRecord } from './validation';

export const API_PREFIX = '/api/v1';

/** Liveness only: this does not probe external providers. */
export interface HealthResponse {
  service: 'adaptiveai-api';
  status: 'ok';
  stage: 'chat-shell' | 'local-gemini';
  mode: 'mock' | 'gemini';
  dependencies: {
    gemini: 'not-configured' | 'configured';
    supabase: 'not-configured';
  };
}

/** Configuration readiness only; this endpoint never calls the provider. */
export interface ChatRuntimeResponse {
  mode: 'mock' | 'gemini';
  available: boolean;
  model: string;
}

export function isChatRuntimeResponse(value: unknown): value is ChatRuntimeResponse {
  return isRecord(value)
    && typeof value.available === 'boolean'
    && typeof value.model === 'string'
    && ((value.mode === 'mock' && value.model === 'adaptiveai-mock-v1')
      || (value.mode === 'gemini' && /^gemini-[a-z0-9.-]{1,80}$/.test(value.model)));
}

export interface ApiError {
  error: { code: string; message: string; requestId: string };
}
