import { ChatRequestError } from './transport';

const workersAI: Record<string, string> = {
  REGION_UNAVAILABLE: 'Cloudflare Workers AI is unavailable in your region.',
  USER_DAILY_LIMIT: 'You’ve reached your daily limit of 5 sends. Try again tomorrow.',
  PROJECT_DAILY_LIMIT: 'The shared AI budget is used up for today. Try again tomorrow.',
  PROJECT_BUSY: 'Live AI is busy with other requests. Try again in a moment.',
  GENERATION_ALREADY_ATTEMPTED: 'This request already ran. Failed attempts count toward the daily limit.',
  EMAIL_UNVERIFIED: 'Verify your email address and sign in again to use Cloudflare Workers AI.',
  QUOTA_UNAVAILABLE: 'We couldn’t check the AI usage limit. Try again later.',
  PROVIDER_RATE_LIMITED: 'Live AI has reached its request limit. Try again later.',
  PROVIDER_AUTH_ERROR: 'Live AI could not connect. Try again later.',
  PROVIDER_UNAVAILABLE: 'Live AI is temporarily unavailable. Try again later.',
  PROVIDER_TIMEOUT: 'Live AI took too long to respond. Try again.',
  PROVIDER_BLOCKED: 'Live AI could not answer this message. Try a different prompt.',
  PROVIDER_EMPTY: 'Live AI returned no text. Try again.',
  PROVIDER_INVALID_RESPONSE: 'Live AI returned an unexpected response. Try again.',
  PROVIDER_RESPONSE_TOO_LARGE: 'The reply was too long. Try asking for a shorter answer.',
};

export function describeChatError(error: unknown, runtime: { mode: string; hosted: boolean }) {
  if (!(error instanceof ChatRequestError)) return 'Something went wrong. Please try again.';
  if (runtime.mode !== 'workers-ai') return error.message;
  if (!runtime.hosted && error.code === 'USER_DAILY_LIMIT') {
    return 'This network has used all 5 live sends for today. Try again tomorrow or switch to Demo.';
  }
  if (!runtime.hosted && error.code === 'PROJECT_DAILY_LIMIT') {
    return 'The shared AI budget is used up for today. You can still switch to Demo.';
  }
  return Object.hasOwn(workersAI, error.code) ? (workersAI[error.code] ?? error.message) : error.message;
}
