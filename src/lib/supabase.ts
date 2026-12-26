import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const rawSupabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() ?? '';
const supabaseUrl = (() => {
  if (!rawSupabaseUrl) return '';
  try {
    const parsed = new URL(rawSupabaseUrl);
    return parsed.origin;
  } catch {
    return rawSupabaseUrl.replace(/\/rest\/v1\/?.*$/i, '').replace(/\/+$/, '');
  }
})();
const supabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() ?? '';

const isPlaceholder = (val: string) =>
  !val ||
  val.toLowerCase().includes('your-project-id') ||
  val.toLowerCase().includes('your-supabase-anon-key') ||
  val.toUpperCase().startsWith('YOUR_');

export const isSupabaseConfigured =
  !isPlaceholder(supabaseUrl) &&
  !isPlaceholder(supabaseAnonKey) &&
  (supabaseAnonKey.startsWith('eyJ') || supabaseAnonKey.startsWith('sb_publishable_'));

let clientInstance: SupabaseClient | null = null;

export function getSupabaseClient(): SupabaseClient {
  if (!isSupabaseConfigured) {
    throw new Error(
      'Supabase is not configured. Please provide VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in your .env file.'
    );
  }
  if (!clientInstance) {
    clientInstance = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      },
      realtime: {
        params: {
          eventsPerSecond: 10
        }
      }
    });
  }
  return clientInstance;
}

export function formatSupabaseError(err: unknown, fallback = 'An unexpected error occurred.'): string {
  if (!err) return fallback;
  const raw =
    typeof err === 'string'
      ? err
      : (err as { message?: string; error_description?: string }).message ??
        (err as { error_description?: string }).error_description ??
        fallback;

  if (raw.includes('Failed to fetch') || raw.includes('NetworkError') || raw.includes('fetch')) {
    return 'Network or Supabase connection error. Please check your internet connection and Supabase configuration.';
  }

  // Strip PostgreSQL RPC error prefix tags for cleaner user display
  return raw
    .replace(/^VALIDATION_ERROR:\s*/i, '')
    .replace(/^INVALID_LOGIN:\s*/i, '')
    .replace(/^DUPLICATE_SESSION:\s*/i, '')
    .replace(/^DISQUALIFIED:\s*/i, '')
    .replace(/^INVALID_SESSION:\s*/i, '')
    .replace(/^SESSION_EXPIRED:\s*/i, '')
    .replace(/^UNAUTHORIZED:\s*/i, '')
    .replace(/^ROUND_LOCKED:\s*/i, '')
    .replace(/^PARTICIPANT_LOCKED:\s*/i, '')
    .replace(/^NO_QUESTIONS:\s*/i, '')
    .replace(/^ROUND_CLOSED:\s*/i, '')
    .replace(/^FORBIDDEN:\s*/i, '');
}

/**
 * Broadcasts a lightweight signal when questions are published/updated so
 * active participant portals securely re-fetch published questions via RPC.
 */
export async function broadcastCompetitionUpdate(event: string, payload: Record<string, unknown>): Promise<void> {
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const bc = new BroadcastChannel('mind_decode_competition');
      bc.postMessage({ event, payload });
      bc.close();
    } catch {
      // Ignore BroadcastChannel errors in restricted contexts
    }
  }
  if (!isSupabaseConfigured) return;
  const supabase = getSupabaseClient();
  const channel = supabase.channel('competition-updates');
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      void supabase.removeChannel(channel);
      resolve();
    }, 1500);
    channel.subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        void channel
          .send({
            type: 'broadcast',
            event,
            payload
          })
          .finally(() => {
            clearTimeout(timer);
            void supabase.removeChannel(channel);
            resolve();
          });
      }
    });
  });
}
