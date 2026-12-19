import { hasOnlyKeys, isRecord, isUuid } from './validation';

export interface MeResponse {
  user: { id: string; email: string | null };
}

export function isMeResponse(value: unknown): value is MeResponse {
  if (!isRecord(value) || !hasOnlyKeys(value, ['user'])) return false;
  const { user } = value;
  if (!isRecord(user) || !hasOnlyKeys(user, ['id', 'email']) || !isUuid(user.id)) return false;
  const { email } = user;
  return (
    email === null ||
    (typeof email === 'string' && email.length <= 254 && /^[^\s@\p{Cc}]+@[^\s@\p{Cc}]+$/u.test(email))
  );
}
