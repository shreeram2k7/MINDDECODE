import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Lock, Medal, Search, Trophy } from 'lucide-react';
import { BrandLogo } from '../components/BrandLogo';
import { getSupabaseClient, isSupabaseConfigured } from '../lib/supabase';
import { fetchPublicLeaderboard } from '../services/leaderboardService';
import type { LeaderboardEntry } from '../types/database';
import { formatCompletionDuration } from '../utils/timer';

export const PublicLeaderboardPage: React.FC = () => {
  const [tab, setTab] = useState<'overall' | 1 | 2 | 3>('overall');
  const [loading, setLoading] = useState(true);
  const [enabled, setEnabled] = useState(false);
  const [published, setPublished] = useState(false);
  const [rows, setRows] = useState<LeaderboardEntry[]>([]);
  const [search, setSearch] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadPublic = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetchPublicLeaderboard(tab === 'overall' ? null : tab);
      setEnabled(res.enabled);
      setPublished(res.published);
      setRows(res.rows ?? []);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [tab]);

  useEffect(() => {
    void loadPublic();
  }, [loadPublic]);

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    const supabase = getSupabaseClient();
    const ch = supabase
      .channel('public-leaderboard-updates')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'leaderboard_settings' },
        () => void loadPublic()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'participant_round_results' },
        () => void loadPublic()
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(ch);
    };
  }, [loadPublic]);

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
    <div className="min-h-screen bg-navy-950 text-slate-100">
      <header className="border-b border-slate-800 bg-navy-900/90 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-4 flex items-center justify-between">
          <BrandLogo variant="dark" size="sm" />
          <Link
            to="/login"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-cyan-300 hover:text-cyan-200 px-3 py-2 rounded-xl border border-slate-700 hover:border-cyan-500/40"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Login
          </Link>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-6">
        {loading ? (
          <div className="h-64 rounded-2xl border border-slate-800 bg-navy-900/50 animate-pulse" />
        ) : errorMsg ? (
          <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-6 text-center text-sm text-rose-200">
            {errorMsg}
          </div>
        ) : !enabled || !published ? (
          <div className="max-w-lg mx-auto rounded-2xl border border-slate-800 bg-navy-900/80 p-10 text-center space-y-4">
            <div className="w-14 h-14 rounded-2xl bg-slate-800/80 flex items-center justify-center mx-auto">
              <Lock className="w-7 h-7 text-cyan-400" />
            </div>
            <h1 className="text-2xl font-extrabold text-white">Results Not Yet Published</h1>
            <p className="text-sm text-slate-400">
              Official competition standings will appear here once the administrator completes
              evaluations and publishes the public leaderboard.
            </p>
          </div>
        ) : (
          <>
            <div className="text-center space-y-1">
              <p className="text-xs font-bold uppercase tracking-[0.25em] text-cyan-400">
                Official Standings
              </p>
              <h1 className="text-3xl font-extrabold text-white">MIND DECODE Leaderboard</h1>
            </div>

            {podium.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
                {[
                  { item: podium.find((p) => p.rank === 2), place: '2nd Place — Silver', ring: 'border-slate-400/40 bg-slate-800/40', medal: 'text-slate-300', order: 'md:order-1' },
                  { item: podium.find((p) => p.rank === 1), place: '1st Place — Gold', ring: 'border-amber-400/60 bg-amber-500/10 md:-translate-y-2', medal: 'text-amber-400', order: 'md:order-2' },
                  { item: podium.find((p) => p.rank === 3), place: '3rd Place — Bronze', ring: 'border-orange-400/40 bg-orange-500/10', medal: 'text-orange-400', order: 'md:order-3' }
                ].map(({ item, place, ring, medal, order }, idx) =>
                  item ? (
                    <div
                      key={idx}
                      className={`rounded-2xl border p-6 text-center space-y-2 ${ring} ${order}`}
                    >
                      {item.rank === 1 ? (
                        <Trophy className={`w-8 h-8 mx-auto ${medal}`} />
                      ) : (
                        <Medal className={`w-8 h-8 mx-auto ${medal}`} />
                      )}
                      <p className={`text-xs font-bold uppercase tracking-wider ${medal}`}>
                        {place}
                      </p>
                      <h3 className="text-xl font-extrabold text-white">{item.full_name}</h3>
                      <p className="text-xs font-mono text-cyan-300">{item.register_number}</p>
                      <p className="text-sm font-bold text-white pt-1">
                        {item.total_marks} / {item.max_marks} ({item.percentage.toFixed(2)}%)
                      </p>
                    </div>
                  ) : (
                    <div key={idx} className={`hidden md:block ${order}`} />
                  )
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    { key: 'overall', label: 'Overall' },
                    { key: 1, label: 'Round 1' },
                    { key: 2, label: 'Round 2' },
                    { key: 3, label: 'Round 3' }
                  ] as const
                ).map((item) => (
                  <button
                    key={String(item.key)}
                    type="button"
                    onClick={() => setTab(item.key)}
                    className={`px-4 py-2 rounded-xl text-xs font-bold border ${
                      tab === item.key
                        ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                        : 'bg-navy-900 text-slate-300 border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="relative">
                <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search name or register no..."
                  className="rounded-xl bg-navy-900 border border-slate-700 pl-9 pr-3 py-2 text-xs text-white focus:border-cyan-400 focus:outline-none"
                />
              </div>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-navy-900/90 overflow-hidden shadow-xl">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-950/80 border-b border-slate-800 text-[11px] font-bold uppercase text-slate-400">
                      <th className="py-3.5 px-4">Rank</th>
                      <th className="py-3.5 px-4">Participant</th>
                      <th className="py-3.5 px-4">Register No.</th>
                      <th className="py-3.5 px-4 text-right">R1</th>
                      <th className="py-3.5 px-4 text-right">R2</th>
                      <th className="py-3.5 px-4 text-right">R3</th>
                      <th className="py-3.5 px-4 text-right">Total</th>
                      <th className="py-3.5 px-4 text-right">Percentage</th>
                      <th className="py-3.5 px-4 text-right">Time</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {filtered.length === 0 ? (
                      <tr>
                        <td colSpan={9} className="py-10 text-center text-slate-400">
                          No finalized participant rankings available yet.
                        </td>
                      </tr>
                    ) : (
                      filtered.map((row) => (
                        <tr key={row.register_number} className="hover:bg-slate-800/30">
                          <td className="py-3.5 px-4 font-extrabold text-cyan-300">
                            #{row.rank}
                          </td>
                          <td className="py-3.5 px-4 font-bold text-white">{row.full_name}</td>
                          <td className="py-3.5 px-4 font-mono text-slate-300">
                            {row.register_number}
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono">
                            {row.round1_marks ?? '—'}
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono">
                            {row.round2_marks ?? '—'}
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono">
                            {row.round3_marks ?? '—'}
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono font-bold text-white">
                            {row.total_marks} / {row.max_marks}
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono font-bold text-cyan-300">
                            {row.percentage.toFixed(2)}%
                          </td>
                          <td className="py-3.5 px-4 text-right font-mono text-slate-400">
                            {formatCompletionDuration(row.completion_time_seconds)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
};
