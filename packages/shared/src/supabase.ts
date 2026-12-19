export interface SupabaseConfig {
  url: string;
  publishableKey: string;
}

/** Both clients use only the hosted project origin and a publishable key. */
export function readSupabaseConfig(
  url: string | undefined,
  publishableKey: string | undefined,
): SupabaseConfig | undefined {
  if (
    typeof url !== 'string' ||
    !/^https:\/\/[a-z0-9]{1,63}\.supabase\.co\/?$/.test(url) ||
    typeof publishableKey !== 'string' ||
    !/^sb_publishable_[a-zA-Z0-9_-]{1,256}$/.test(publishableKey)
  )
    return undefined;
  return { url: url.replace(/\/$/, ''), publishableKey };
}
