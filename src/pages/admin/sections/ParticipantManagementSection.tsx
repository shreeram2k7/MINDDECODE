import React, { useMemo, useState } from 'react';
import {
  Ban,
  CheckSquare,
  KeyRound,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Unlock
} from 'lucide-react';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { useToast } from '../../../components/ToastProvider';
import {
  authorizeParticipantsForRound,
  createOrRegisterParticipant,
  deleteParticipant,
  disqualifyParticipant,
  resetParticipantSession
} from '../../../services/adminService';
import type { ParticipantRow, RoundNumber, RoundRecord } from '../../../types/database';

interface Props {
  rounds: RoundRecord[];
  participants: ParticipantRow[];
  onRefresh: () => Promise<void>;
}

export const ParticipantManagementSection: React.FC<Props> = ({
  rounds,
  participants,
  onRefresh
}) => {
  const { notify } = useToast();
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const [newName, setNewName] = useState('');
  const [newCollege, setNewCollege] = useState('');
  const [newReg, setNewReg] = useState('');
  const [adding, setAdding] = useState(false);

  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    description: string;
    requireReason?: boolean;
    onConfirm: (reason: string) => Promise<void>;
  } | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return participants;
    return participants.filter(
      (p) =>
        p.full_name.toLowerCase().includes(q) ||
        p.register_number.toLowerCase().includes(q) ||
        (p.college_name ?? '').toLowerCase().includes(q)
    );
  }, [participants, search]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllVisible = () => {
    if (filtered.every((p) => selectedIds.has(p.id))) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filtered.map((p) => p.id)));
    }
  };

  const handleAddParticipant = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdding(true);
    try {
      await createOrRegisterParticipant(newName, newReg, newCollege);
      notify('success', 'Participant Registered', `${newName.trim()} (${newReg.trim().toUpperCase()}) added.`);
      setNewName('');
      setNewCollege('');
      setNewReg('');
      await onRefresh();
    } catch (err) {
      notify('error', 'Registration Failed', (err as Error).message);
    } finally {
      setAdding(false);
    }
  };

  const handleBulkAuthorize = async (roundNumber: RoundNumber) => {
    if (selectedIds.size === 0) {
      notify('warning', 'No Participants Selected', 'Select one or more participants first.');
      return;
    }
    try {
      const count = await authorizeParticipantsForRound([...selectedIds], roundNumber);
      notify('success', `Round ${roundNumber} Authorized`, `Authorized ${count} participant(s).`);
      setSelectedIds(new Set());
      await onRefresh();
    } catch (err) {
      notify('error', 'Authorization Failed', (err as Error).message);
    }
  };

  const roundByNumber = (num: RoundNumber) => rounds.find((r) => r.round_number === num);

  return (
    <div className="space-y-6">
      {/* Add Participant Card */}
      <form
        onSubmit={handleAddParticipant}
        className="rounded-2xl bg-white border border-slate-200 p-5 shadow-sm flex flex-col md:flex-row items-end gap-4"
      >
        <div className="flex-1 w-full">
          <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1">
            Participant Full Name
          </label>
          <input
            type="text"
            required
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Full Name"
            className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:border-blue-600 focus:outline-none"
          />
        </div>
        <div className="flex-1 w-full">
          <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1">
            College Name
          </label>
          <input
            type="text"
            value={newCollege}
            onChange={(e) => setNewCollege(e.target.value)}
            placeholder="College Name"
            className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:border-blue-600 focus:outline-none"
          />
        </div>
        <div className="w-full md:w-64">
          <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1">
            Register Number
          </label>
          <input
            type="text"
            required
            value={newReg}
            onChange={(e) => setNewReg(e.target.value.toUpperCase())}
            placeholder="e.g., 22CSE001"
            className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm uppercase focus:border-blue-600 focus:outline-none"
          />
        </div>
        <button
          type="submit"
          disabled={adding}
          className="w-full md:w-auto inline-flex items-center justify-center gap-2 rounded-xl bg-navy-900 hover:bg-navy-800 text-white font-semibold text-sm px-5 py-2.5 transition-colors disabled:opacity-60"
        >
          <Plus className="w-4 h-4" />
          {adding ? 'Adding...' : 'Pre-Register Participant'}
        </button>
      </form>

      {/* Toolbar */}
      <div className="rounded-2xl bg-white border border-slate-200 p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, college, or register number..."
            className="w-full rounded-xl border border-slate-200 pl-10 pr-4 py-2 text-sm focus:border-blue-600 focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-slate-500 mr-1">
            {selectedIds.size} selected:
          </span>
          {([1, 2, 3] as RoundNumber[]).map((num) => (
            <button
              key={num}
              type="button"
              onClick={() => void handleBulkAuthorize(num)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-xs font-semibold transition-colors"
            >
              <Unlock className="w-3.5 h-3.5" />
              Authorize Round {num}
            </button>
          ))}
        </div>
      </div>

      {/* Table */}
      <div className="rounded-2xl bg-white border border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                <th className="py-3.5 px-4">
                  <button
                    type="button"
                    onClick={toggleAllVisible}
                    className="inline-flex items-center gap-1 text-slate-600 hover:text-navy-900"
                    title="Select all"
                  >
                    <CheckSquare className="w-4 h-4" />
                  </button>
                </th>
                <th className="py-3.5 px-4">Participant</th>
                <th className="py-3.5 px-4">Register No.</th>
                <th className="py-3.5 px-4">Session</th>
                <th className="py-3.5 px-4">Round Authorizations</th>
                <th className="py-3.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-500 text-sm">
                    No participants match your search.
                  </td>
                </tr>
              ) : (
                filtered.map((p) => {
                  const isChecked = selectedIds.has(p.id);
                  return (
                    <tr key={p.id} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-4">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleSelect(p.id)}
                          aria-label={`Select ${p.full_name}`}
                          className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                        />
                      </td>
                      <td className="py-3.5 px-4">
                        <p className="font-semibold text-navy-900">{p.full_name}</p>
                        {p.college_name && (
                          <p className="text-xs text-slate-500 mt-0.5">{p.college_name}</p>
                        )}
                        {p.disqualified && (
                          <span className="inline-block mt-0.5 text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-rose-100 text-rose-700">
                            Disqualified
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs font-semibold text-slate-700">
                        {p.register_number}
                      </td>
                      <td className="py-3.5 px-4">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold ${
                            p.live_status?.is_online
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : p.is_active_session
                                ? 'bg-amber-50 text-amber-700 border border-amber-200'
                                : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {p.live_status?.is_online
                            ? 'Online'
                            : p.is_active_session
                              ? 'Active Session'
                              : 'Offline'}
                        </span>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-1.5">
                          {([1, 2, 3] as RoundNumber[]).map((num) => {
                            const r = roundByNumber(num);
                            const perm = p.permissions?.find((pm) => pm.round_id === r?.id);
                            const authorized = perm?.is_authorized ?? false;
                            return (
                              <button
                                key={num}
                                type="button"
                                onClick={() =>
                                  void authorizeParticipantsForRound([p.id], num)
                                    .then(() => {
                                      notify(
                                        'success',
                                        `Round ${num} Authorized`,
                                        `${p.full_name} authorized for Round ${num}.`
                                      );
                                      void onRefresh();
                                    })
                                    .catch((err) =>
                                      notify('error', 'Failed', (err as Error).message)
                                    )
                                }
                                title={`Click to authorize Round ${num}`}
                                className={`px-2 py-1 rounded-md text-[11px] font-bold border transition-colors ${
                                  authorized
                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                    : 'bg-slate-100 text-slate-500 border-slate-200 hover:border-blue-300 hover:text-blue-700'
                                }`}
                              >
                                R{num} {authorized ? '✓' : 'Lock'}
                              </button>
                            );
                          })}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            title="Reset active session (allow re-login)"
                            onClick={() => {
                              setReason('');
                              setConfirmState({
                                open: true,
                                title: `Reset Session for ${p.full_name}?`,
                                description:
                                  'This clears their active browser session token so they can log in again on another machine.',
                                onConfirm: async (r) => {
                                  await resetParticipantSession(p.id, r);
                                  notify('success', 'Session Reset', `${p.register_number} can now log in again.`);
                                  await onRefresh();
                                }
                              });
                            }}
                            className="p-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            title={p.disqualified ? 'Reinstate participant' : 'Disqualify participant'}
                            onClick={() => {
                              setReason('');
                              setConfirmState({
                                open: true,
                                title: p.disqualified
                                  ? `Reinstate ${p.full_name}?`
                                  : `Disqualify ${p.full_name}?`,
                                description: p.disqualified
                                  ? 'Allows this participant to log in and participate again.'
                                  : 'Immediately terminates active session and blocks participant login.',
                                requireReason: !p.disqualified,
                                onConfirm: async (r) => {
                                  await disqualifyParticipant(p.id, !p.disqualified, r);
                                  notify(
                                    'info',
                                    p.disqualified ? 'Participant Reinstated' : 'Participant Disqualified'
                                  );
                                  await onRefresh();
                                }
                              });
                            }}
                            className={`p-2 rounded-lg border ${
                              p.disqualified
                                ? 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                                : 'border-amber-200 text-amber-700 hover:bg-amber-50'
                            }`}
                          >
                            {p.disqualified ? (
                              <RotateCcw className="w-3.5 h-3.5" />
                            ) : (
                              <Ban className="w-3.5 h-3.5" />
                            )}
                          </button>

                          <button
                            type="button"
                            title="Delete participant permanently"
                            onClick={() => {
                              setReason('');
                              setConfirmState({
                                open: true,
                                title: `Delete ${p.full_name}?`,
                                description:
                                  'Permanently deletes this participant and all their progress, events, and evaluation records.',
                                onConfirm: async () => {
                                  await deleteParticipant(p.id, `${p.full_name} (${p.register_number})`);
                                  notify('success', 'Participant Deleted');
                                  await onRefresh();
                                }
                              });
                            }}
                            className="p-2 rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {confirmState && (
        <ConfirmDialog
          open={confirmState.open}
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
