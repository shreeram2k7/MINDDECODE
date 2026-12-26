import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, FileSpreadsheet, FileText, Medal, Search, Trophy } from 'lucide-react';
import { useToast } from '../../../components/ToastProvider';
import { getSupabaseClient, isSupabaseConfigured } from '../../../lib/supabase';
import { fetchAdminLeaderboard } from '../../../services/leaderboardService';
import type { LeaderboardEntry, RoundRecord } from '../../../types/database';
import {
  exportLeaderboardToCsv,
  exportLeaderboardToExcel,
  exportLeaderboardToPdf
} from '../../../utils/exportResults';
import { formatCompletionDuration } from '../../../utils/timer';

interface Props {
  rounds: RoundRecord[];
}

export const LeaderboardSection: React.FC<Props> = () => {
  const { notify } = useToast();
  const [tab, setTab] = useState<'overall' | 1 | 2 | 3>('overall');
  const [rows, setRows] = useState<LeaderboardEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  const loadLeaderboard = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchAdminLeaderboard(tab === 'overall' ? null : tab);
      setRows(data);
    } catch (err) {
      notify('error', 'Failed to load leaderboard', (err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [tab, notify]);

  useEffect(() => {
    void loadLeaderboard();
  }, [loadLeaderboard]);

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    const supabase = getSupabaseClient();
    const channel = supabase
      .channel('admin-leaderboard-realtime')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'participant_round_results' },
        () => void loadLeaderboard()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'participant_round_progress' },
        () => void loadLeaderboard()
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [loadLeaderboard]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.full_name.toLowerCase().includes(q) || r.register_number.toLowerCase().includes(q)
    );
  }, [rows, search]);

  // Only participants who matched expected outputs (total_marks > 0) qualify for Winners Podium
  const podium = rows
    .filter((r) => r.rank !== null && r.rank <= 3 && r.total_marks > 0)
    .slice(0, 3);

  return (
    <div className="space-y-6">
      {/* Winners Podium */}
      {podium.length > 0 && (
        <div className="rounded-2xl bg-gradient-to-br from-navy-950 via-navy-900 to-navy-800 text-white p-6 shadow-xl border border-cyan-500/20">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-cyan-400 mb-5">
            <Trophy className="w-4 h-4 text-amber-400" />
            {tab === 'overall' ? 'Overall Winners Podium' : `Round ${tab} Top Performers`}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
            {[
              { item: podium.find((p) => p.rank === 2), place: '2nd Place', ring: 'border-slate-300/40 bg-slate-400/10', medal: 'text-slate-300', order: 'md:order-1' },
              { item: podium.find((p) => p.rank === 1), place: '1st Place', ring: 'border-amber-400/60 bg-amber-400/10 md:-translate-y-2', medal: 'text-amber-400', order: 'md:order-2' },
              { item: podium.find((p) => p.rank === 3), place: '3rd Place', ring: 'border-orange-400/40 bg-orange-400/10', medal: 'text-orange-400', order: 'md:order-3' }
            ].map(({ item, place, ring, medal, order }, idx) =>
              item ? (
                <div
                  key={idx}
                  className={`rounded-2xl border p-5 text-center space-y-2 ${ring} ${order}`}
                >
                  <div className="inline-flex items-center justify-center w-10 h-10 rounded-full bg-slate-900/70 mx-auto">
                    {item.rank === 1 ? (
                      <Trophy className={`w-5 h-5 ${medal}`} />
                    ) : (
                      <Medal className={`w-5 h-5 ${medal}`} />
                    )}
                  </div>
                  <p className={`text-xs font-bold uppercase tracking-wider ${medal}`}>{place}</p>
                  <h4 className="text-lg font-extrabold text-white truncate">{item.full_name}</h4>
                  <p className="text-xs font-mono text-cyan-300">{item.register_number}</p>
                  <div className="pt-2 border-t border-white/10 flex items-center justify-center gap-4 text-xs">
                    <span>
                      <strong className="text-white">{item.total_marks}</strong> / {item.max_marks}
                    </span>
                    <span className="font-bold text-cyan-300">{item.percentage.toFixed(2)}%</span>
                  </div>
                </div>
              ) : (
                <div key={idx} className={`hidden md:block ${order}`} />
              )
            )}
          </div>
        </div>
      )}

      {/* Controls & Exports */}
      <div className="rounded-2xl bg-white border border-slate-200 p-4 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { key: 'overall', label: 'Overall Leaderboard' },
              { key: 1, label: 'Round 1' },
              { key: 2, label: 'Round 2' },
              { key: 3, label: 'Round 3' }
            ] as const
          ).map((item) => (
            <button
              key={String(item.key)}
              type="button"
              onClick={() => setTab(item.key)}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-colors ${
                tab === item.key
                  ? 'bg-navy-900 text-white border-navy-900'
                  : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter participants..."
              className="rounded-xl border border-slate-200 pl-9 pr-3 py-1.5 text-xs focus:border-blue-600 focus:outline-none"
            />
          </div>

          <button
            type="button"
            disabled={rows.length === 0}
            onClick={() =>
              exportLeaderboardToExcel(
                filtered,
                tab === 'overall' ? 'MindDecode_Overall_Leaderboard' : `MindDecode_Round${tab}_Leaderboard`
              )
            }
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold disabled:opacity-50"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" /> Export Excel
          </button>

          <button
            type="button"
            disabled={rows.length === 0}
            onClick={() =>
              exportLeaderboardToCsv(
                filtered,
                tab === 'overall' ? 'MindDecode_Overall_Leaderboard' : `MindDecode_Round${tab}_Leaderboard`
              )
            }
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" /> Export CSV
          </button>

          <button
            type="button"
            disabled={rows.length === 0}
            onClick={() =>
              exportLeaderboardToPdf(
                filtered,
                tab === 'overall'
                  ? 'MIND DECODE — Overall Leaderboard'
                  : `MIND DECODE — Round ${tab} Leaderboard`
              )
            }
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-navy-900 hover:bg-navy-800 text-white text-xs font-semibold disabled:opacity-50"
          >
            <FileText className="w-3.5 h-3.5" /> Export PDF
          </button>
        </div>
      </div>

      {/* Leaderboard Table */}
      <div className="rounded-2xl bg-white border border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase text-slate-500">
                <th className="py-3.5 px-4">Rank</th>
                <th className="py-3.5 px-4">Participant Name</th>
                <th className="py-3.5 px-4">Register No.</th>
                <th className="py-3.5 px-4 text-right">Round 1</th>
                <th className="py-3.5 px-4 text-right">Round 2</th>
                <th className="py-3.5 px-4 text-right">Round 3</th>
                <th className="py-3.5 px-4 text-right">Total</th>
                <th className="py-3.5 px-4 text-right">Max</th>
                <th className="py-3.5 px-4 text-right">Percentage</th>
                <th className="py-3.5 px-4 text-right">Completion Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={10} className="py-10 text-center text-slate-500">
                    Calculating rankings...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-10 text-center text-slate-500">
                    No evaluated results yet. Evaluate participant answer sheets in Results Evaluation.
                  </td>
                </tr>
              ) : (
                filtered.map((row) => (
                  <tr key={row.register_number} className="hover:bg-slate-50">
                    <td className="py-3.5 px-4 font-extrabold">
                      {row.rank !== null ? (
                        <span
                          className={`inline-flex items-center justify-center w-7 h-7 rounded-full text-xs ${
                            row.rank === 1
                              ? 'bg-amber-100 text-amber-800'
                              : row.rank === 2
                                ? 'bg-slate-200 text-slate-800'
                                : row.rank === 3
                                  ? 'bg-orange-100 text-orange-800'
                                  : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          #{row.rank}
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-700 text-[10px] font-semibold">
                          Incomplete
                        </span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 font-bold text-navy-900">{row.full_name}</td>
                    <td className="py-3.5 px-4 font-mono text-slate-600">{row.register_number}</td>
                    <td className="py-3.5 px-4 text-right font-mono">
                      {row.round1_marks !== null ? row.round1_marks : '—'}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono">
                      {row.round2_marks !== null ? row.round2_marks : '—'}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono">
                      {row.round3_marks !== null ? row.round3_marks : '—'}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono font-extrabold text-navy-900">
                      {row.total_marks}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono text-slate-500">
                      {row.max_marks}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono font-bold text-blue-700">
                      {row.percentage.toFixed(2)}%
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono text-slate-600">
                      {formatCompletionDuration(row.completion_time_seconds)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
