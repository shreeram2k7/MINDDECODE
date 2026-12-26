import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Ban,
  Clock,
  Eye,
  Lock,
  PlusCircle,
  RotateCcw,
  Search,
  ShieldAlert,
  Unlock,
  X
} from 'lucide-react';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { useToast } from '../../../components/ToastProvider';
import {
  authorizeParticipantsForRound,
  disqualifyParticipant,
  extendParticipantTimer,
  fetchParticipantMonitoringEvents,
  lockParticipantInRound,
  resetParticipantRound
} from '../../../services/adminService';
import type {
  LiveActivityStatus,
  MonitoringEventRecord,
  ParticipantRow,
  RoundNumber,
  RoundRecord
} from '../../../types/database';
import { computeRemainingSeconds, formatCountdown } from '../../../utils/timer';

interface Props {
  rounds: RoundRecord[];
  participants: ParticipantRow[];
  onRefresh: () => Promise<void>;
}

const ACTIVITY_LABELS: Record<LiveActivityStatus, { label: string; style: string }> = {
  online_active: { label: 'Online and Active', style: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  viewing_questions: { label: 'Viewing Questions', style: 'bg-cyan-50 text-cyan-700 border-cyan-200' },
  inactive: { label: 'Inactive', style: 'bg-amber-50 text-amber-700 border-amber-200' },
  round_completed: { label: 'Round Completed', style: 'bg-purple-50 text-purple-700 border-purple-200' },
  time_expired: { label: 'Time Expired', style: 'bg-rose-50 text-rose-700 border-rose-200' },
  locked: { label: 'Locked', style: 'bg-slate-200 text-slate-700 border-slate-300' },
  waiting_approval: { label: 'Waiting for Approval', style: 'bg-amber-50 text-amber-800 border-amber-300' },
  offline: { label: 'Offline', style: 'bg-slate-100 text-slate-500 border-slate-200' },
  disqualified: { label: 'Disqualified', style: 'bg-rose-100 text-rose-800 border-rose-300' }
};

export const LiveMonitoringSection: React.FC<Props> = ({ rounds, participants, onRefresh }) => {
  const { notify } = useToast();
  const [search, setSearch] = useState('');
  const [roundFilter, setRoundFilter] = useState<'all' | '1' | '2' | '3'>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<'name' | 'tab_switches' | 'last_activity'>('last_activity');
  const [nowMs, setNowMs] = useState(Date.now());

  const [selectedParticipantId, setSelectedParticipantId] = useState<string | null>(null);
  const [events, setEvents] = useState<MonitoringEventRecord[]>([]);
  const [loadingEvents, setLoadingEvents] = useState(false);

  const [extraMinutes, setExtraMinutes] = useState(5);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    description: string;
    requireReason?: boolean;
    onConfirm: (reason: string) => Promise<void>;
  } | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  // Tick every second to keep live remaining timers up-to-date
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const selectedParticipant = useMemo(
    () => participants.find((p) => p.id === selectedParticipantId) ?? null,
    [participants, selectedParticipantId]
  );

  useEffect(() => {
    if (!selectedParticipantId) return;
    setLoadingEvents(true);
    void fetchParticipantMonitoringEvents(selectedParticipantId)
      .then(setEvents)
      .catch((err) => notify('error', 'Failed to load events', (err as Error).message))
      .finally(() => setLoadingEvents(false));
  }, [selectedParticipantId, notify]);

  const getActiveRoundProgress = (p: ParticipantRow) => {
    const currentRoundNum = p.live_status?.current_round_number;
    const roundObj =
      rounds.find((r) => r.round_number === currentRoundNum) ??
      rounds.find((r) => p.progress?.some((pr) => pr.round_id === r.id && pr.status === 'in_progress')) ??
      rounds[0];

    const prog = p.progress?.find((pr) => pr.round_id === roundObj?.id);
    return { roundObj, prog };
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = participants.filter((p) => {
      if (q && !p.full_name.toLowerCase().includes(q) && !p.register_number.toLowerCase().includes(q)) {
        return false;
      }
      const { roundObj } = getActiveRoundProgress(p);
      if (roundFilter !== 'all' && String(roundObj?.round_number) !== roundFilter) {
        return false;
      }
      const status = p.live_status?.activity_status ?? 'offline';
      if (statusFilter !== 'all' && status !== statusFilter) {
        return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (sortBy === 'name') return a.full_name.localeCompare(b.full_name);
      if (sortBy === 'tab_switches') {
        return (b.live_status?.tab_switch_count ?? 0) - (a.live_status?.tab_switch_count ?? 0);
      }
      const ta = new Date(a.live_status?.last_activity_at ?? a.created_at).getTime();
      const tb = new Date(b.live_status?.last_activity_at ?? b.created_at).getTime();
      return tb - ta;
    });

    return list;
  }, [participants, search, roundFilter, statusFilter, sortBy, rounds]);

  const stats = {
    total: participants.length,
    active: participants.filter((p) => p.live_status?.is_online).length,
    r1: participants.filter((p) => p.live_status?.current_round_number === 1).length,
    r2: participants.filter((p) => p.live_status?.current_round_number === 2).length,
    r3: participants.filter((p) => p.live_status?.current_round_number === 3).length,
    completed: participants.filter((p) => p.live_status?.activity_status === 'round_completed').length,
    waiting: participants.filter((p) => p.live_status?.activity_status === 'waiting_approval').length,
    expired: participants.filter((p) => p.live_status?.activity_status === 'time_expired').length
  };

  return (
    <div className="space-y-6">
      {/* Live Stats Bar */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
        {[
          { label: 'Total', val: stats.total, color: 'text-navy-900' },
          { label: 'Active', val: stats.active, color: 'text-emerald-600' },
          { label: 'Round 1', val: stats.r1, color: 'text-blue-600' },
          { label: 'Round 2', val: stats.r2, color: 'text-indigo-600' },
          { label: 'Round 3', val: stats.r3, color: 'text-purple-600' },
          { label: 'Completed', val: stats.completed, color: 'text-teal-600' },
          { label: 'Waiting', val: stats.waiting, color: 'text-amber-600' },
          { label: 'Expired', val: stats.expired, color: 'text-rose-600' }
        ].map((item) => (
          <div key={item.label} className="rounded-xl bg-white border border-slate-200 p-3 shadow-sm">
            <p className="text-[11px] font-bold uppercase text-slate-400">{item.label}</p>
            <p className={`text-xl font-extrabold mt-0.5 ${item.color}`}>{item.val}</p>
          </div>
        ))}
      </div>

      {/* Filters */}
      <div className="rounded-2xl bg-white border border-slate-200 p-4 shadow-sm flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search participant or register number..."
            className="w-full rounded-xl border border-slate-200 pl-9 pr-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
          />
        </div>

        <select
          value={roundFilter}
          onChange={(e) => setRoundFilter(e.target.value as 'all' | '1' | '2' | '3')}
          className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700"
        >
          <option value="all">All Rounds</option>
          <option value="1">Round 1</option>
          <option value="2">Round 2</option>
          <option value="3">Round 3</option>
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700"
        >
          <option value="all">All Statuses</option>
          {Object.entries(ACTIVITY_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v.label}
            </option>
          ))}
        </select>

        <select
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as 'name' | 'tab_switches' | 'last_activity')}
          className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700"
        >
          <option value="last_activity">Sort: Recent Activity</option>
          <option value="tab_switches">Sort: Tab Switches</option>
          <option value="name">Sort: Name</option>
        </select>
      </div>

      {/* Monitoring Table */}
      <div className="rounded-2xl bg-white border border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                <th className="py-3 px-4">Participant</th>
                <th className="py-3 px-4">Register No.</th>
                <th className="py-3 px-4">Round</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Start Time</th>
                <th className="py-3 px-4">Remaining</th>
                <th className="py-3 px-4">Viewed</th>
                <th className="py-3 px-4">Tab Switches</th>
                <th className="py-3 px-4">Last Activity</th>
                <th className="py-3 px-4 text-right">Inspect</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-10 text-center text-slate-500">
                    No matching participants.
                  </td>
                </tr>
              ) : (
                filtered.map((p) => {
                  const { roundObj, prog } = getActiveRoundProgress(p);
                  const liveStatusKey = p.live_status?.activity_status ?? 'offline';
                  const badge = ACTIVITY_LABELS[liveStatusKey] ?? ACTIVITY_LABELS.offline;
                  const remaining =
                    prog?.status === 'in_progress'
                      ? roundObj?.is_paused && prog.remaining_seconds_at_pause !== null
                        ? prog.remaining_seconds_at_pause
                        : computeRemainingSeconds(prog.server_deadline, 0, nowMs)
                      : 0;
                  const tabSwitches = p.live_status?.tab_switch_count ?? 0;

                  return (
                    <tr key={p.id} className="hover:bg-slate-50">
                      <td className="py-3 px-4 font-semibold text-navy-900">{p.full_name}</td>
                      <td className="py-3 px-4 font-mono text-slate-700">{p.register_number}</td>
                      <td className="py-3 px-4 font-semibold">
                        {roundObj ? `Round ${roundObj.round_number}` : '—'}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${badge.style}`}
                        >
                          {badge.label}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-slate-500">
                        {prog?.started_at ? new Date(prog.started_at).toLocaleTimeString() : '—'}
                      </td>
                      <td className="py-3 px-4 font-mono font-bold text-slate-800">
                        {prog?.status === 'in_progress' ? formatCountdown(remaining) : '—'}
                      </td>
                      <td className="py-3 px-4 font-mono">
                        {prog?.viewed_questions?.length ?? 0}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-bold ${
                            tabSwitches > 0
                              ? 'bg-rose-100 text-rose-700'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {tabSwitches > 0 && <ShieldAlert className="w-3 h-3" />}
                          {tabSwitches}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-slate-500">
                        {p.live_status?.last_activity_at
                          ? new Date(p.live_status.last_activity_at).toLocaleTimeString()
                          : '—'}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => setSelectedParticipantId(p.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 font-semibold"
                        >
                          <Eye className="w-3.5 h-3.5" /> Details
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Individual Participant Monitoring Drawer/Modal */}
      {selectedParticipant && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl bg-white border border-slate-200 shadow-2xl p-6 space-y-5">
            <div className="flex items-start justify-between border-b border-slate-100 pb-4">
              <div>
                <h3 className="text-lg font-extrabold text-navy-900">
                  {selectedParticipant.full_name}
                </h3>
                <p className="text-xs font-mono text-slate-500">
                  Register No: {selectedParticipant.register_number} • Tab Switches:{' '}
                  {selectedParticipant.live_status?.tab_switch_count ?? 0}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedParticipantId(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {(() => {
              const { roundObj, prog } = getActiveRoundProgress(selectedParticipant);
              const activeRoundNum = (roundObj?.round_number ?? 1) as RoundNumber;
              return (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                      <p className="text-slate-500">Current Round</p>
                      <p className="font-bold text-navy-900 mt-0.5">Round {activeRoundNum}</p>
                    </div>
                    <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                      <p className="text-slate-500">Status</p>
                      <p className="font-bold text-navy-900 mt-0.5">{prog?.status ?? 'not_started'}</p>
                    </div>
                    <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                      <p className="text-slate-500">Questions Viewed</p>
                      <p className="font-bold text-navy-900 mt-0.5">
                        {prog?.viewed_questions?.join(', ') || 'None'}
                      </p>
                    </div>
                    <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                      <p className="text-slate-500">Remaining</p>
                      <p className="font-mono font-bold text-navy-900 mt-0.5">
                        {prog?.status === 'in_progress'
                          ? formatCountdown(
                              computeRemainingSeconds(prog.server_deadline, 0, nowMs)
                            )
                          : '—'}
                      </p>
                    </div>
                  </div>

                  {/* Admin Controls */}
                  <div className="rounded-xl border border-slate-200 p-4 space-y-3 bg-slate-50/70">
                    <p className="text-xs font-bold uppercase tracking-wider text-slate-600">
                      Live Proctor Controls (Round {activeRoundNum})
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setReason('');
                          setConfirmState({
                            title: `Lock ${selectedParticipant.full_name} in Round ${activeRoundNum}?`,
                            description: 'Participant will immediately lose access to questions.',
                            requireReason: true,
                            onConfirm: async (r) => {
                              await lockParticipantInRound(
                                selectedParticipant.id,
                                activeRoundNum,
                                true,
                                r
                              );
                              notify('warning', 'Participant Locked');
                              await onRefresh();
                            }
                          });
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold"
                      >
                        <Lock className="w-3.5 h-3.5" /> Lock Participant
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          void lockParticipantInRound(
                            selectedParticipant.id,
                            activeRoundNum,
                            false,
                            'Admin unlocked'
                          )
                            .then(() => {
                              notify('success', 'Participant Unlocked');
                              return onRefresh();
                            })
                            .catch((err) => notify('error', 'Failed', (err as Error).message))
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
                      >
                        <Unlock className="w-3.5 h-3.5" /> Unlock
                      </button>

                      <div className="inline-flex items-center gap-1 bg-white border border-slate-300 rounded-lg px-2 py-1">
                        <Clock className="w-3.5 h-3.5 text-slate-500" />
                        <input
                          type="number"
                          min={1}
                          max={60}
                          value={extraMinutes}
                          onChange={(e) => setExtraMinutes(Number(e.target.value))}
                          className="w-12 text-xs font-bold text-center focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            void extendParticipantTimer(
                              selectedParticipant.id,
                              activeRoundNum,
                              extraMinutes,
                              `Extended by ${extraMinutes}m`
                            )
                              .then(() => {
                                notify('success', `Extended timer by +${extraMinutes} min`);
                                return onRefresh();
                              })
                              .catch((err) => notify('error', 'Failed', (err as Error).message))
                          }
                          className="text-xs font-bold text-blue-700 hover:underline px-1"
                        >
                          + Extend Min
                        </button>
                      </div>

                      {activeRoundNum < 3 && (
                        <button
                          type="button"
                          onClick={() =>
                            void authorizeParticipantsForRound(
                              [selectedParticipant.id],
                              (activeRoundNum + 1) as RoundNumber
                            )
                              .then(() => {
                                notify('success', `Round ${activeRoundNum + 1} Approved`);
                                return onRefresh();
                              })
                              .catch((err) => notify('error', 'Failed', (err as Error).message))
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
                        >
                          <PlusCircle className="w-3.5 h-3.5" /> Approve Round {activeRoundNum + 1}
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          setReason('');
                          setConfirmState({
                            title: `Reset Round ${activeRoundNum} for ${selectedParticipant.full_name}?`,
                            description:
                              'Resets start timestamp, deadline, and viewed questions for this round.',
                            requireReason: true,
                            onConfirm: async (r) => {
                              await resetParticipantRound(selectedParticipant.id, activeRoundNum, r);
                              notify('info', `Round ${activeRoundNum} Reset`);
                              await onRefresh();
                            }
                          });
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-800 text-white text-xs font-semibold"
                      >
                        <RotateCcw className="w-3.5 h-3.5" /> Reset Round
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setReason('');
                          setConfirmState({
                            title: `Disqualify ${selectedParticipant.full_name}?`,
                            description: 'Immediately ends session and disqualifies participant.',
                            requireReason: true,
                            onConfirm: async (r) => {
                              await disqualifyParticipant(selectedParticipant.id, true, r);
                              notify('warning', 'Participant Disqualified');
                              await onRefresh();
                            }
                          });
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold"
                      >
                        <Ban className="w-3.5 h-3.5" /> Disqualify
                      </button>
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* Tab Switch & Monitoring Event History */}
            <div className="space-y-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                <Activity className="w-4 h-4 text-blue-600" /> Monitoring &amp; Tab-Switching Timeline
              </h4>
              {loadingEvents ? (
                <p className="text-xs text-slate-500 py-4">Loading event timeline...</p>
              ) : events.length === 0 ? (
                <p className="text-xs text-slate-500 py-4">No monitoring events recorded yet.</p>
              ) : (
                <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl">
                  {events.map((ev) => (
                    <div key={ev.id} className="px-4 py-2.5 flex items-center justify-between text-xs">
                      <div>
                        <span
                          className={`font-bold uppercase ${
                            ev.event_type === 'tab_switch' || ev.event_type === 'window_blur'
                              ? 'text-rose-600'
                              : 'text-slate-700'
                          }`}
                        >
                          {ev.event_type.replace(/_/g, ' ')}
                        </span>
                        {ev.round_number && (
                          <span className="ml-2 text-slate-500">Round {ev.round_number}</span>
                        )}
                      </div>
                      <span className="font-mono text-slate-400">
                        {new Date(ev.created_at).toLocaleString()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {confirmState && (
        <ConfirmDialog
          open={true}
          title={confirmState.title}
          description={confirmState.description}
          requireReason={confirmState.requireReason}
          reasonValue={reason}
          onReasonChange={setReason}
          loading={busy}
          onCancel={() => setConfirmState(null)}
          onConfirm={() => {
            setBusy(true);
            void confirmState
              .onConfirm(reason)
              .catch((err) => notify('error', 'Operation Failed', (err as Error).message))
              .finally(() => {
                setBusy(false);
                setConfirmState(null);
              });
          }}
        />
      )}
    </div>
  );
};
