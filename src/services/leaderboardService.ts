import { formatSupabaseError, getSupabaseClient } from '../lib/supabase';
import type { LeaderboardEntry } from '../types/database';

export async function fetchAdminLeaderboard(
  roundNumber: 1 | 2 | 3 | null = null
): Promise<LeaderboardEntry[]> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('get_leaderboard_json', {
    p_round_number: roundNumber
  });
  if (error) {
    throw new Error(formatSupabaseError(error, 'Failed to calculate leaderboard.'));
  }
  return (data ?? []) as LeaderboardEntry[];
}

export async function fetchPublicLeaderboard(roundNumber: 1 | 2 | 3 | null = null): Promise<{
  enabled: boolean;
  published: boolean;
  competition_title: string;
  competition_subtitle: string;
  rows: LeaderboardEntry[];
}> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('get_public_leaderboard', {
    p_round_number: roundNumber
  });
  if (error) {
    throw new Error(formatSupabaseError(error, 'Failed to fetch public leaderboard.'));
  }
  return data as {
    enabled: boolean;
    published: boolean;
    competition_title: string;
    competition_subtitle: string;
    rows: LeaderboardEntry[];
  };
}
