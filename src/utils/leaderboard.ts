import type { LeaderboardEntry } from '../types/database';

export interface RawParticipantEvaluationInput {
  participant_id: string;
  full_name: string;
  register_number: string;
  round1_marks: number | null;
  round1_max: number | null;
  round2_marks: number | null;
  round2_max: number | null;
  round3_marks: number | null;
  round3_max: number | null;
  completion_time_seconds: number;
}

/**
 * Computes leaderboard rankings following exact Mind Decode tie-breaking rules:
 * 1. Highest total marks
 * 2. Highest Round 3 marks
 * 3. Highest Round 2 marks
 * 4. Lowest total competition completion time
 * If all tie-breakers are equal, assigns the same rank.
 * Participants with incomplete evaluations do NOT receive a final rank (rank = null).
 */
export function calculateLeaderboardRankings(
  inputs: RawParticipantEvaluationInput[],
  roundFilter: 1 | 2 | 3 | null = null
): LeaderboardEntry[] {
  const entries: LeaderboardEntry[] = inputs
    .filter((item) => {
      if (roundFilter === 1) return item.round1_marks !== null;
      if (roundFilter === 2) return item.round2_marks !== null;
      if (roundFilter === 3) return item.round3_marks !== null;
      return item.round1_marks !== null || item.round2_marks !== null || item.round3_marks !== null;
    })
    .map((item) => {
      const isComplete =
        roundFilter === 1
          ? item.round1_marks !== null
          : roundFilter === 2
            ? item.round2_marks !== null
            : roundFilter === 3
              ? item.round3_marks !== null
              : item.round1_marks !== null && item.round2_marks !== null && item.round3_marks !== null;

      const totalMarks =
        roundFilter === 1
          ? item.round1_marks ?? 0
          : roundFilter === 2
            ? item.round2_marks ?? 0
            : roundFilter === 3
              ? item.round3_marks ?? 0
              : (item.round1_marks ?? 0) + (item.round2_marks ?? 0) + (item.round3_marks ?? 0);

      const maxMarks =
        roundFilter === 1
          ? item.round1_max ?? 0
          : roundFilter === 2
            ? item.round2_max ?? 0
            : roundFilter === 3
              ? item.round3_max ?? 0
              : (item.round1_max ?? 0) + (item.round2_max ?? 0) + (item.round3_max ?? 0);

      const percentage = maxMarks > 0 ? Math.round((totalMarks / maxMarks) * 10000) / 100 : 0;

      return {
        rank: null,
        participant_id: item.participant_id,
        full_name: item.full_name,
        register_number: item.register_number,
        round1_marks: item.round1_marks,
        round1_max: item.round1_max,
        round2_marks: item.round2_marks,
        round2_max: item.round2_max,
        round3_marks: item.round3_marks,
        round3_max: item.round3_max,
        total_marks: totalMarks,
        max_marks: maxMarks,
        percentage,
        completion_time_seconds: item.completion_time_seconds,
        is_evaluation_complete: isComplete
      };
    });

  const completeEntries = entries.filter((e) => e.is_evaluation_complete);
  const incompleteEntries = entries.filter((e) => !e.is_evaluation_complete);

  const compareComplete = (a: LeaderboardEntry, b: LeaderboardEntry): number => {
    if (b.total_marks !== a.total_marks) return b.total_marks - a.total_marks;
    const aR3 = a.round3_marks ?? -1;
    const bR3 = b.round3_marks ?? -1;
    if (bR3 !== aR3) return bR3 - aR3;
    const aR2 = a.round2_marks ?? -1;
    const bR2 = b.round2_marks ?? -1;
    if (bR2 !== aR2) return bR2 - aR2;
    return a.completion_time_seconds - b.completion_time_seconds;
  };

  completeEntries.sort(compareComplete);

  for (let i = 0; i < completeEntries.length; i++) {
    if (i === 0) {
      completeEntries[i].rank = 1;
    } else {
      const prev = completeEntries[i - 1];
      const curr = completeEntries[i];
      const isExactTie = compareComplete(prev, curr) === 0;
      curr.rank = isExactTie ? prev.rank : i + 1;
    }
  }

  incompleteEntries.sort((a, b) => b.total_marks - a.total_marks);
  return [...completeEntries, ...incompleteEntries];
}
