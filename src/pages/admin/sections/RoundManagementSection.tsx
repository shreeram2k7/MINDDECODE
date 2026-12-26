import React, { useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  Edit3,
  Lock,
  Pause,
  Play,
  RotateCcw,
  Square,
  Unlock,
  Users,
  X
} from 'lucide-react';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { useToast } from '../../../components/ToastProvider';
import {
  authorizeParticipantsForRound,
  controlGlobalRound,
  extendParticipantTimer,
  lockParticipantInRound,
  resetParticipantRound,
  updateRoundDuration,
  updateRoundQuestionCount
} from '../../../services/adminService';
import type { ParticipantRow, RoundNumber, RoundRecord } from '../../../types/database';

interface Props {
  rounds: RoundRecord[];
  participants: ParticipantRow[];
  onRefresh: () => Promise<void>;
}

export const RoundManagementSection: React.FC<Props> = ({
  rounds,
  participants,
  onRefresh
}) => {
  const { notify } = useToast();
  const [extraMins, setExtraMins] = useState<Record<number, number>>({ 1: 5, 2: 5, 3: 5 });
  const [editingDurationRound, setEditingDurationRound] = useState<number | null>(null);
  const [draftDurationMins, setDraftDurationMins] = useState<string>('');
  const [savingDuration, setSavingDuration] = useState(false);
  const [editingQCountRound, setEditingQCountRound] = useState<number | null>(null);
  const [draftQCount, setDraftQCount] = useState<string>('');
  const [savingQCount, setSavingQCount] = useState(false);
  const [selectedRoundFilter, setSelectedRoundFilter] = useState<RoundNumber>(1);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    description: string;
    requireReason?: boolean;
    onConfirm: (reason: string) => Promise<void>;
  } | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const runAction = async (
    roundNum: RoundNumber,
    action:
      | 'start'
      | 'stop'
      | 'lock'
      | 'unlock'
      | 'pause'
      | 'resume'
      | 'extend_all'
      | 'lock_all_participants'
      | 'approve_all_eligible',
    minutes = 0,
    auditReason = ''
  ) => {
    try {
      await controlGlobalRound(roundNum, action, minutes, auditReason);
      notify('success', `Round ${roundNum} Updated`, `Executed ${action.replace(/_/g, ' ')}.`);
      await onRefresh();
    } catch (err) {
      notify('error', 'Round Action Failed', (err as Error).message);
    }
  };

  const activeRoundObj = rounds.find((r) => r.round_number === selectedRoundFilter);

  return (
    <div className="space-y-6">
      {/* Three Round Control Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {rounds.map((r) => {
          const rn = r.round_number;
          const totalInRound = participants.filter((p) =>
            p.progress?.some((pr) => pr.round_id === r.id && pr.started_at !== null)
          ).length;
          const completedInRound = participants.filter((p) =>
            p.progress?.some((pr) => pr.round_id === r.id && pr.status === 'completed')
          ).length;
          const waitingInRound = participants.filter((p) =>
            p.permissions?.some((pm) => pm.round_id === r.id && !pm.is_authorized)
          ).length;

          return (
            <div
              key={r.id}
              className="rounded-2xl bg-white border border-slate-200 p-5 shadow-sm flex flex-col justify-between space-y-5"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="text-[11px] font-bold uppercase tracking-wider text-blue-600">
                      {r.difficulty}
                    </span>
                    <h3 className="text-base font-extrabold text-navy-900">{r.name}</h3>
                    {editingDurationRound === rn ? (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <span className="text-xs text-slate-500">
                          {r.required_question_count} Questions •
                        </span>
                        <input
                          type="number"
                          aria-label={`Edit Round ${rn} duration in minutes`}
                          min={1}
                          max={300}
                          value={draftDurationMins}
                          onChange={(e) => setDraftDurationMins(e.target.value)}
                          className="w-16 rounded-lg border border-blue-400 px-2 py-1 text-xs font-bold text-navy-900 focus:outline-none"
                        />
                        <span className="text-xs text-slate-500">min</span>
                        <button
                          type="button"
                          disabled={savingDuration}
                          aria-label={`Save Round ${rn} duration`}
                          onClick={() => {
                            const parsed = Number(draftDurationMins);
                            setSavingDuration(true);
                            void updateRoundDuration(r.id, rn, r.duration_minutes, parsed)
                              .then(async () => {
                                notify(
                                  'success',
                                  `Round ${rn} Time Updated`,
                                  `Duration set to ${parsed} minutes.`
                                );
                                setEditingDurationRound(null);
                                await onRefresh();
                              })
                              .catch((err) =>
                                notify('error', 'Update Failed', (err as Error).message)
                              )
                              .finally(() => setSavingDuration(false));
                          }}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold disabled:opacity-50"
                        >
                          <Check className="w-3 h-3" /> Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingDurationRound(null)}
                          aria-label="Cancel duration edit"
                          className="p-1 rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-100"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ) : editingQCountRound === rn ? (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <input
                          type="number"
                          aria-label={`Edit Round ${rn} question count`}
                          min={1}
                          max={200}
                          value={draftQCount}
                          onChange={(e) => setDraftQCount(e.target.value)}
                          className="w-16 rounded-lg border border-blue-400 px-2 py-1 text-xs font-bold text-navy-900 focus:outline-none"
                        />
                        <span className="text-xs text-slate-500">Questions</span>
                        <button
                          type="button"
                          disabled={savingQCount}
                          aria-label={`Save Round ${rn} question count`}
                          onClick={() => {
                            const parsed = Number(draftQCount);
                            setSavingQCount(true);
                            void updateRoundQuestionCount(r.id, rn, r.required_question_count, parsed)
                              .then(async () => {
                                notify(
                                  'success',
                                  `Round ${rn} Question Count Updated`,
                                  `Required questions set to ${parsed}.`
                                );
                                setEditingQCountRound(null);
                                await onRefresh();
                              })
                              .catch((err) =>
                                notify('error', 'Update Failed', (err as Error).message)
                              )
                              .finally(() => setSavingQCount(false));
                          }}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold disabled:opacity-50"
                        >
                          <Check className="w-3 h-3" /> Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingQCountRound(null)}
                          aria-label="Cancel question count edit"
                          className="p-1 rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-100"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ) : (
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                        <p className="text-xs text-slate-500 mr-1">
                          {r.required_question_count} Questions • {r.duration_minutes} Minutes
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingDurationRound(null);
                            setEditingQCountRound(rn);
                            setDraftQCount(String(r.required_question_count));
                          }}
                          aria-label={`Edit Round ${rn} questions`}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-[11px] font-semibold"
                        >
                          <Edit3 className="w-3 h-3" /> Edit Qs
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingQCountRound(null);
                            setEditingDurationRound(rn);
                            setDraftDurationMins(String(r.duration_minutes));
                          }}
                          aria-label={`Edit Round ${rn} time`}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-[11px] font-semibold"
                        >
                          <Edit3 className="w-3 h-3" /> Edit Time
                        </button>
                      </div>
                    )}
                  </div>

                  <span
                    className={`px-2.5 py-1 rounded-full text-[11px] font-bold ${
                      r.is_locked
                        ? 'bg-rose-50 text-rose-700 border border-rose-200'
                        : r.is_paused
                          ? 'bg-amber-50 text-amber-700 border border-amber-200'
                          : r.is_active
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {r.is_locked
                      ? 'Locked'
                      : r.is_paused
                        ? 'Paused'
                        : r.is_active
                          ? 'Active'
                          : 'Stopped'}
                  </span>
                </div>

                {/* Round Stats */}
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-xl bg-slate-50 p-2.5 border border-slate-100">
                    <p className="text-[10px] font-bold uppercase text-slate-400">Started</p>
                    <p className="text-base font-extrabold text-navy-900">{totalInRound}</p>
                  </div>
                  <div className="rounded-xl bg-slate-50 p-2.5 border border-slate-100">
                    <p className="text-[10px] font-bold uppercase text-slate-400">Done</p>
                    <p className="text-base font-extrabold text-emerald-600">{completedInRound}</p>
                  </div>
                  <div className="rounded-xl bg-slate-50 p-2.5 border border-slate-100">
                    <p className="text-[10px] font-bold uppercase text-slate-400">Pending</p>
                    <p className="text-base font-extrabold text-amber-600">{waitingInRound}</p>
                  </div>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="space-y-2.5 pt-2 border-t border-slate-100">
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => void runAction(rn, 'start')}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
                  >
                    <Play className="w-3.5 h-3.5" /> Start Round
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setReason('');
                      setConfirmState({
                        title: `Stop Round ${rn}?`,
                        description: 'Stops new entries into this round.',
                        onConfirm: async (rs) => runAction(rn, 'stop', 0, rs)
                      });
                    }}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-700 hover:bg-slate-800 text-white text-xs font-semibold"
                  >
                    <Square className="w-3.5 h-3.5" /> Stop Round
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      void runAction(rn, r.is_paused ? 'resume' : 'pause')
                    }
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-semibold"
                  >
                    <Pause className="w-3.5 h-3.5" /> {r.is_paused ? 'Resume' : 'Pause'}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (r.is_locked) {
                        void runAction(rn, 'unlock');
                      } else {
                        setReason('');
                        setConfirmState({
                          title: `Lock Round ${rn}?`,
                          description: 'Immediately prevents participants from viewing questions in this round.',
                          onConfirm: async (rs) => runAction(rn, 'lock', 0, rs)
                        });
                      }
                    }}
                    className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-white text-xs font-semibold ${
                      r.is_locked ? 'bg-blue-600 hover:bg-blue-700' : 'bg-rose-600 hover:bg-rose-700'
                    }`}
                  >
                    {r.is_locked ? (
                      <>
                        <Unlock className="w-3.5 h-3.5" /> Unlock
                      </>
                    ) : (
                      <>
                        <Lock className="w-3.5 h-3.5" /> Lock Round
                      </>
                    )}
                  </button>
                </div>

                {/* Extend All Active Timers */}
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={1}
                    max={60}
                    value={extraMins[rn] ?? 5}
                    onChange={(e) =>
                      setExtraMins((prev) => ({ ...prev, [rn]: Number(e.target.value) }))
                    }
                    className="w-16 rounded-lg border border-slate-300 px-2 py-1.5 text-xs font-bold text-center"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      void runAction(
                        rn,
                        'extend_all',
                        extraMins[rn] ?? 5,
                        `Global extension +${extraMins[rn] ?? 5}m`
                      )
                    }
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-xs font-semibold"
                  >
                    <Clock className="w-3.5 h-3.5" /> Extend Active Timers
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => void runAction(rn, 'approve_all_eligible')}
                    className="inline-flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-[11px] font-bold"
                  >
                    <Users className="w-3.5 h-3.5" /> Approve All Eligible
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setReason('');
                      setConfirmState({
                        title: `Lock ALL Participants in Round ${rn}?`,
                        description:
                          'Locks every participant currently in or waiting for this round.',
                        requireReason: true,
                        onConfirm: async (rs) => runAction(rn, 'lock_all_participants', 0, rs)
                      });
                    }}
                    className="inline-flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[11px] font-bold"
                  >
                    <Lock className="w-3.5 h-3.5" /> Lock All Users
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Per-Participant Round Controls Table */}
      <div className="rounded-2xl bg-white border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-bold text-navy-900">
            Participant-Level Round Controls
          </h3>
          <div className="flex items-center gap-2">
            {([1, 2, 3] as RoundNumber[]).map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setSelectedRoundFilter(n)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border ${
                  selectedRoundFilter === n
                    ? 'bg-navy-900 text-white border-navy-900'
                    : 'bg-slate-50 text-slate-600 border-slate-200'
                }`}
              >
                Round {n}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase text-slate-500">
                <th className="py-3 px-4">Participant</th>
                <th className="py-3 px-4">Register No.</th>
                <th className="py-3 px-4">Authorized</th>
                <th className="py-3 px-4">Round Status</th>
                <th className="py-3 px-4 text-right">Controls</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {participants.map((p) => {
                const perm = p.permissions?.find((pm) => pm.round_id === activeRoundObj?.id);
                const prog = p.progress?.find((pr) => pr.round_id === activeRoundObj?.id);

                return (
                  <tr key={p.id} className="hover:bg-slate-50">
                    <td className="py-3 px-4 font-semibold text-navy-900">{p.full_name}</td>
                    <td className="py-3 px-4 font-mono text-slate-600">{p.register_number}</td>
                    <td className="py-3 px-4">
                      {perm?.is_authorized ? (
                        <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                          <CheckCircle2 className="w-3.5 h-3.5" /> Authorized
                        </span>
                      ) : (
                        <span className="text-amber-600 font-semibold">Pending</span>
                      )}
                    </td>
                    <td className="py-3 px-4 font-medium">{prog?.status ?? 'not_started'}</td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {!perm?.is_authorized && (
                          <button
                            type="button"
                            onClick={() =>
                              void authorizeParticipantsForRound([p.id], selectedRoundFilter)
                                .then(() => {
                                  notify('success', `Authorized Round ${selectedRoundFilter}`);
                                  return onRefresh();
                                })
                                .catch((err) => notify('error', 'Failed', (err as Error).message))
                            }
                            className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-semibold"
                          >
                            Approve
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            void lockParticipantInRound(
                              p.id,
                              selectedRoundFilter,
                              !(perm?.is_locked ?? false)
                            )
                              .then(() => {
                                notify('info', perm?.is_locked ? 'Unlocked' : 'Locked');
                                return onRefresh();
                              })
                              .catch((err) => notify('error', 'Failed', (err as Error).message))
                          }
                          className="px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-100 font-semibold"
                        >
                          {perm?.is_locked ? 'Unlock' : 'Lock'}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void extendParticipantTimer(p.id, selectedRoundFilter, 5, 'Quick +5m')
                              .then(() => {
                                notify('success', 'Extended +5 min');
                                return onRefresh();
                              })
                              .catch((err) => notify('error', 'Failed', (err as Error).message))
                          }
                          className="px-2.5 py-1 rounded-lg border border-blue-200 text-blue-700 hover:bg-blue-50 font-semibold"
                        >
                          +5m
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setReason('');
                            setConfirmState({
                              title: `Reset Round ${selectedRoundFilter} for ${p.full_name}?`,
                              description:
                                'Are you sure? This erases their start timestamp and viewed progress for this round.',
                              requireReason: true,
                              onConfirm: async (rs) => {
                                await resetParticipantRound(p.id, selectedRoundFilter, rs);
                                notify('info', 'Participant Round Reset');
                                await onRefresh();
                              }
                            });
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50 font-semibold"
                        >
                          <RotateCcw className="w-3 h-3" /> Reset
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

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
              .catch((err) => notify('error', 'Action Failed', (err as Error).message))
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
