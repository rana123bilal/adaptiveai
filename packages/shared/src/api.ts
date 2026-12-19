import { hasOnlyKeys, hasValidChatModel, isRecord } from './validation';

export const API_PREFIX = '/api/v1';

/** Liveness only: this does not probe external providers. */
export interface HealthResponse {
  service: 'adaptiveai-api';
  status: 'ok';
  stage: 'chat-shell' | 'local-gemini' | 'hosted-gemini';
  mode: 'mock' | 'gemini';
  dependencies: {
    gemini: 'not-configured' | 'configured';
    supabase: 'not-configured' | 'configured';
  };
}

/** Configuration readiness only; this endpoint never calls the provider. */
export interface ChatRuntimeResponse {
  mode: 'mock' | 'gemini';
  available: boolean;
  model: string;
  account?: {
    mode: 'gemini';
    model: 'gemini-3.5-flash-lite';
    available: boolean;
    reason?: 'region' | 'configuration';
  };
}

export function isChatRuntimeResponse(value: unknown): value is ChatRuntimeResponse {
  if (!isRecord(value) || typeof value.available !== 'boolean' || !hasValidChatModel(value)) return false;
  if (!('account' in value)) return true;
  const { account } = value;
  return (
    value.mode === 'mock' &&
    isRecord(account) &&
    hasOnlyKeys(account, ['mode', 'model', 'available', 'reason']) &&
    account.mode === 'gemini' &&
    account.model === 'gemini-3.5-flash-lite' &&
    typeof account.available === 'boolean' &&
    (!('reason' in account) ||
      (!account.available && (account.reason === 'region' || account.reason === 'configuration')))
  );
}

export interface ApiError {
  error: { code: string; message: string; requestId: string };
}
