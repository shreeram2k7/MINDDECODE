import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  History,
  Lock,
  RefreshCw,
  Save,
  Sparkles,
  Users,
  XCircle
} from 'lucide-react';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { useToast } from '../../../components/ToastProvider';
import {
  autoEvaluateAllInRound,
  autoEvaluateParticipantRound,
  fetchAdminParticipantAnswers,
  fetchEvaluationHistory,
  saveParticipantEvaluation
} from '../../../services/adminService';
import {
  ROUND_SPECS,
  calculateRoundScoreFromCorrectCount,
  type AdminParticipantAnswerDetail,
  type EvaluationHistoryRecord,
  type EvaluationRecord,
  type ParticipantRow,
  type RoundNumber,
  type RoundRecord
} from '../../../types/database';

interface Props {
  rounds: RoundRecord[];
  participants: ParticipantRow[];
  evaluations: EvaluationRecord[];
  onRefresh: () => Promise<void>;
}

function normalizeOutput(val: string): string {
  return val
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trim();
}

function isExactExpectedMatch(answerText: string, expectedOutput: string): boolean {
  const expected = normalizeOutput(expectedOutput);
  if (!expected) return false;
  return normalizeOutput(answerText) === expected;
}

export const ResultsEvaluationSection: React.FC<Props> = ({
  rounds,
  participants,
  evaluations,
  onRefresh
}) => {
  const { notify } = useToast();
  const [selectedParticipantId, setSelectedParticipantId] = useState<string>('');
  const [selectedRoundNumber, setSelectedRoundNumber] = useState<RoundNumber>(1);
  const [marksObtained, setMarksObtained] = useState<string>('0');
  const [maxMarks, setMaxMarks] = useState<string>('20');
  const [remarks, setRemarks] = useState<string>('');
  const [history, setHistory] = useState<EvaluationHistoryRecord[]>([]);
  const [submittedAnswers, setSubmittedAnswers] = useState<AdminParticipantAnswerDetail[]>([]);
  const [loadingAnswers, setLoadingAnswers] = useState(false);
  const [saving, setSaving] = useState(false);
  const [autoGrading, setAutoGrading] = useState(false);

  const [confirmEditOpen, setConfirmEditOpen] = useState(false);
  const [editReason, setEditReason] = useState('');

  useEffect(() => {
    if (!selectedParticipantId && participants.length > 0) {
      setSelectedParticipantId(participants[0].id);
    }
  }, [participants, selectedParticipantId]);

  const loadHistory = useCallback(async () => {
    try {
      const rows = await fetchEvaluationHistory(selectedParticipantId || undefined);
      setHistory(rows);
    } catch {
      // ignore
    }
  }, [selectedParticipantId]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const loadSubmittedAnswers = useCallback(async () => {
    if (!selectedParticipantId) {
      setSubmittedAnswers([]);
      return;
    }
    setLoadingAnswers(true);
    try {
      const rows = await fetchAdminParticipantAnswers(selectedParticipantId, selectedRoundNumber);
      setSubmittedAnswers(Array.isArray(rows) ? rows : []);
    } catch {
      setSubmittedAnswers([]);
    } finally {
      setLoadingAnswers(false);
    }
  }, [selectedParticipantId, selectedRoundNumber]);

  useEffect(() => {
    void loadSubmittedAnswers();
  }, [loadSubmittedAnswers]);

  const selectedRoundObj = rounds.find((r) => r.round_number === selectedRoundNumber);

  const existingEvaluation = useMemo(() => {
    if (!selectedParticipantId || !selectedRoundObj) return null;
    return (
      evaluations.find(
        (ev) => ev.participant_id === selectedParticipantId && ev.round_id === selectedRoundObj.id
      ) ?? null
    );
  }, [evaluations, selectedParticipantId, selectedRoundObj]);

  useEffect(() => {
    if (existingEvaluation) {
      setMarksObtained(String(existingEvaluation.marks_obtained));
      setMaxMarks(String(existingEvaluation.max_marks));
      setRemarks(existingEvaluation.remarks ?? '');
    } else {
      setMarksObtained('0');
      setMaxMarks('100');
      setRemarks('');
    }
  }, [existingEvaluation, selectedRoundNumber, selectedRoundObj]);

  const validateMarks = (): { obtained: number; max: number } | null => {
    const obtained = Number(marksObtained);
    const max = Number(maxMarks);
    if (Number.isNaN(obtained) || Number.isNaN(max)) {
      notify('error', 'Invalid Input', 'Please enter numeric values for marks.');
      return null;
    }
    if (obtained < 0) {
      notify('error', 'Invalid Marks', 'Marks obtained cannot be negative.');
      return null;
    }
    if (max <= 0) {
      notify('error', 'Invalid Max Marks', 'Maximum possible marks must be greater than zero.');
      return null;
    }
    if (obtained > max) {
      notify('error', 'Invalid Marks', 'Obtained marks cannot exceed maximum marks.');
      return null;
    }
    return { obtained, max };
  };

  const commitEvaluation = async (reason: string) => {
    const parsed = validateMarks();
    if (!parsed || !selectedParticipantId) return;

    setSaving(true);
    try {
      await saveParticipantEvaluation({
        participant_id: selectedParticipantId,
        round_number: selectedRoundNumber,
        marks_obtained: parsed.obtained,
        max_marks: parsed.max,
        remarks,
        reason
      });
      notify(
        'success',
        'Evaluation Saved',
        `Round ${selectedRoundNumber} marks recorded and leaderboard updated.`
      );
      setConfirmEditOpen(false);
      setEditReason('');
      await onRefresh();
      await loadHistory();
    } catch (err) {
      notify('error', 'Evaluation Failed', (err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateMarks()) return;

    if (existingEvaluation) {
      setEditReason('');
      setConfirmEditOpen(true);
    } else {
      void commitEvaluation('Initial code prediction evaluation');
    }
  };

  const activeSpec = ROUND_SPECS[selectedRoundNumber];
  const activeQuestionCount =
    selectedRoundObj?.required_question_count ?? activeSpec.requiredQuestions;
  const perQuestionMark = Math.round((100 / Math.max(1, activeQuestionCount)) * 100) / 100;

  const handleAutoEvaluateOne = async () => {
    if (!selectedParticipantId) return;
    setAutoGrading(true);
    try {
      const res = await autoEvaluateParticipantRound(selectedParticipantId, selectedRoundNumber);
      notify(
        'success',
        `Auto-Graded Round ${selectedRoundNumber} (${perQuestionMark} Marks/Q)`,
        `Correct: ${res.correct_count}/${res.total_questions} → ${res.marks_obtained} / ${res.max_marks} marks saved.`
      );
      await onRefresh();
      await loadHistory();
      await loadSubmittedAnswers();
    } catch (err) {
      notify('error', 'Auto-Grade Failed', (err as Error).message);
    } finally {
      setAutoGrading(false);
    }
  };

  const handleAutoEvaluateAll = async () => {
    setAutoGrading(true);
    try {
      const count = await autoEvaluateAllInRound(selectedRoundNumber);
      notify(
        'success',
        `Round ${selectedRoundNumber} Auto-Graded (Out of 100)`,
        `Evaluated ${count} participant(s) at ${perQuestionMark} marks per exact expected output.`
      );
      await onRefresh();
      await loadHistory();
    } catch (err) {
      notify('error', 'Bulk Auto-Grade Failed', (err as Error).message);
    } finally {
      setAutoGrading(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left Evaluation Form */}
      <div className="lg:col-span-6 space-y-6">
        <form
          onSubmit={handleSubmit}
          className="rounded-2xl bg-white border border-slate-200 p-6 shadow-sm space-y-5"
        >
          <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
            <ClipboardCheck className="w-5 h-5 text-blue-600" />
            <div>
              <h3 className="text-base font-bold text-navy-900">
                Code Prediction Answer Evaluation
              </h3>
              <p className="text-xs text-slate-500">
                Review confidentially submitted participant outputs and record evaluated marks.
              </p>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold uppercase text-slate-600 mb-1.5">
              Select Participant
            </label>
            <select
              value={selectedParticipantId}
              onChange={(e) => setSelectedParticipantId(e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm"
            >
              {participants.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.full_name} ({p.register_number})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold uppercase text-slate-600 mb-1.5">
              Select Round
            </label>
            <div className="grid grid-cols-3 gap-2">
              {([1, 2, 3] as RoundNumber[]).map((num) => (
                <button
                  key={num}
                  type="button"
                  onClick={() => setSelectedRoundNumber(num)}
                  className={`py-2.5 rounded-xl text-xs font-bold border transition-all ${
                    selectedRoundNumber === num
                      ? 'bg-navy-900 text-white border-navy-900'
                      : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  Round {num}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold uppercase text-slate-600 mb-1.5">
                Marks Obtained
              </label>
              <input
                type="number"
                step="0.5"
                min={0}
                required
                value={marksObtained}
                onChange={(e) => setMarksObtained(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-bold"
              />
            </div>
            <div>
              <label className="block text-xs font-bold uppercase text-slate-600 mb-1.5">
                Maximum Marks
              </label>
              <input
                type="number"
                step="0.5"
                min={1}
                required
                value={maxMarks}
                onChange={(e) => setMaxMarks(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-bold"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold uppercase text-slate-600 mb-1.5">
              Evaluator Remarks (Optional)
            </label>
            <textarea
              rows={2}
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder="e.g., Correct trace on pointer questions, minor syntax note..."
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
            />
          </div>

          {existingEvaluation && (
            <div className="rounded-xl bg-blue-50 border border-blue-200 p-3 text-xs text-blue-800 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-blue-600 shrink-0" />
              <span>
                Previously evaluated: <strong>{existingEvaluation.marks_obtained}</strong> /{' '}
                {existingEvaluation.max_marks}. Updating requires confirmation and audit reason.
              </span>
            </div>
          )}

          <button
            type="submit"
            disabled={saving || !selectedParticipantId}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-navy-900 hover:bg-navy-800 text-white font-bold text-sm py-3 px-5 disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            {saving
              ? 'Saving...'
              : existingEvaluation
                ? 'Update Evaluation Marks'
                : 'Save Evaluation'}
          </button>

          <div className="pt-3 border-t border-slate-100 space-y-2">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Exact-Match Auto-Grading — Round {selectedRoundNumber}: {activeQuestionCount} Qs ×{' '}
              {perQuestionMark} Marks = 100 Marks
            </p>
            <p className="text-[11px] text-slate-500">
              Only exact matches to the Expected Output earn marks (wrong or blank = 0).
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                disabled={autoGrading || !selectedParticipantId}
                onClick={() => void handleAutoEvaluateOne()}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs py-2.5 px-3 disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Auto-Grade This Participant
              </button>
              <button
                type="button"
                disabled={autoGrading}
                onClick={() => void handleAutoEvaluateAll()}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs py-2.5 px-3 disabled:opacity-50"
              >
                <Users className="w-3.5 h-3.5" />
                Auto-Grade All in Round {selectedRoundNumber}
              </button>
            </div>
          </div>
        </form>
      </div>

      {/* Right Evaluation Matrix & History */}
      <div className="lg:col-span-6 space-y-6">
        {/* Matrix for selected participant */}
        <div className="rounded-2xl bg-white border border-slate-200 p-5 shadow-sm space-y-3">
          <h3 className="text-sm font-bold text-navy-900">Participant Round Score Summary</h3>
          <div className="grid grid-cols-3 gap-3">
            {rounds.map((r) => {
              const ev = evaluations.find(
                (e) => e.participant_id === selectedParticipantId && e.round_id === r.id
              );
              return (
                <div
                  key={r.id}
                  className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-center"
                >
                  <p className="text-[11px] font-bold uppercase text-slate-500">
                    Round {r.round_number}
                  </p>
                  <p className="text-lg font-extrabold text-navy-900 mt-1">
                    {ev ? `${ev.marks_obtained} / ${ev.max_marks}` : 'Pending'}
                  </p>
                </div>
              );
            })}
          </div>
        </div>

        {/* Confidential Participant Submitted Answers (Admin-Only) */}
        <div className="rounded-2xl bg-white border border-slate-200 p-5 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-navy-900 flex items-center gap-2">
              <Lock className="w-4 h-4 text-blue-600" />
              Confidential Submitted Answers (Round {selectedRoundNumber})
            </h3>
            <button
              type="button"
              onClick={() => void loadSubmittedAnswers()}
              className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:underline"
            >
              <RefreshCw className="w-3 h-3" /> Refresh
            </button>
          </div>

          {loadingAnswers ? (
            <p className="text-xs text-slate-500 py-3">Loading submitted answers...</p>
          ) : submittedAnswers.length === 0 ? (
            <p className="text-xs text-slate-500 py-3">
              No online text answers submitted for Round {selectedRoundNumber} yet.
            </p>
          ) : (
            <div className="max-h-96 overflow-y-auto space-y-3 pr-1">
              {(() => {
                const enriched = submittedAnswers.map((ans) => {
                  const matched =
                    typeof ans.is_correct === 'boolean'
                      ? ans.is_correct
                      : isExactExpectedMatch(ans.answer_text, ans.expected_output);
                  return { ...ans, matched };
                });
                const correctCount = enriched.filter((a) => a.matched).length;
                const totalScore = calculateRoundScoreFromCorrectCount(
                  correctCount,
                  activeQuestionCount
                );
                return (
                  <>
                    <div className="rounded-lg bg-blue-50 border border-blue-200 px-3 py-2 text-xs text-blue-900 flex items-center justify-between">
                      <span>
                        Exact Match Summary:{' '}
                        <strong>
                          {correctCount} / {activeQuestionCount}
                        </strong>{' '}
                        correct ({perQuestionMark} marks/Q)
                      </span>
                      <strong className="font-mono">{totalScore} / 100 Marks</strong>
                    </div>
                    {enriched.map((ans) => (
                      <div
                        key={ans.id}
                        className={`rounded-xl border p-3.5 space-y-2 text-xs ${
                          ans.matched
                            ? 'border-emerald-200 bg-emerald-50/40'
                            : 'border-rose-200 bg-rose-50/30'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-navy-900">
                            Q{ans.question_number}: {ans.question_title}
                          </span>
                          <div className="flex items-center gap-2">
                            {ans.matched ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold text-[11px]">
                                <CheckCircle2 className="w-3 h-3" /> Correct (+
                                {ans.marks_awarded || perQuestionMark} Marks)
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 font-bold text-[11px]">
                                <XCircle className="w-3 h-3" /> Not Correct (0 Marks)
                              </span>
                            )}
                            <span className="font-mono text-[11px] text-slate-400">
                              {new Date(ans.updated_at).toLocaleTimeString()}
                            </span>
                          </div>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                          <div>
                            <p className="text-[10px] font-bold uppercase text-blue-700 mb-1">
                              Participant Output
                            </p>
                            <pre className="rounded-lg bg-slate-900 text-cyan-100 p-2.5 font-mono text-xs whitespace-pre-wrap break-words min-h-[44px]">
                              {ans.answer_text || '(empty)'}
                            </pre>
                          </div>
                          <div>
                            <p className="text-[10px] font-bold uppercase text-emerald-700 mb-1">
                              Expected Output (Admin Key)
                            </p>
                            <pre className="rounded-lg bg-emerald-950/90 text-emerald-100 p-2.5 font-mono text-xs whitespace-pre-wrap break-words min-h-[44px]">
                              {ans.expected_output || '(no key set)'}
                            </pre>
                          </div>
                        </div>
                        {ans.test_case_results && ans.test_case_results.length > 0 && (
                          <div className="pt-2 border-t border-slate-200/70 space-y-1.5">
                            <p className="text-[10px] font-bold uppercase text-slate-600">
                              Test Cases:{' '}
                              {ans.test_case_results.filter((t) => t.passed).length} /{' '}
                              {ans.test_case_results.length} Passed
                            </p>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              {ans.test_case_results.map((tc) => (
                                <div
                                  key={tc.case_number}
                                  className={`rounded-lg border px-2.5 py-2 text-[11px] ${
                                    tc.passed
                                      ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
                                      : 'border-rose-200 bg-rose-50/70 text-rose-900'
                                  }`}
                                >
                                  <div className="flex items-center justify-between font-bold">
                                    <span>Test Case #{tc.case_number}</span>
                                    <span>{tc.passed ? 'PASSED' : 'FAILED'}</span>
                                  </div>
                                  {tc.input_data && (
                                    <p className="font-mono text-[10px] text-slate-600 mt-0.5 truncate">
                                      In: {tc.input_data}
                                    </p>
                                  )}
                                  <p className="font-mono text-[10px] mt-0.5 truncate">
                                    Got: {tc.participant_output || '(empty)'} | Exp:{' '}
                                    {tc.expected_output}
                                  </p>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </>
                );
              })()}
            </div>
          )}
        </div>

        {/* Evaluation History */}
        <div className="rounded-2xl bg-white border border-slate-200 p-5 shadow-sm space-y-3">
          <h3 className="text-sm font-bold text-navy-900 flex items-center gap-2">
            <History className="w-4 h-4 text-blue-600" />
            Evaluation &amp; Correction History
          </h3>

          {history.length === 0 ? (
            <p className="text-xs text-slate-500 py-4">No evaluation history recorded yet.</p>
          ) : (
            <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl">
              {history.map((item) => {
                const roundObj = rounds.find((r) => r.id === item.round_id);
                return (
                  <div key={item.id} className="p-3 text-xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-navy-900">
                        Round {roundObj?.round_number ?? '?'} —{' '}
                        {item.previous_marks !== null
                          ? `${item.previous_marks} → ${item.updated_marks}`
                          : `${item.updated_marks}`}{' '}
                        / {item.max_marks}
                      </span>
                      <span className="font-mono text-slate-400">
                        {new Date(item.created_at).toLocaleString()}
                      </span>
                    </div>
                    <p className="text-slate-600">
                      Evaluator: {item.evaluator_email ?? 'Admin'}
                      {item.reason ? ` • Reason: ${item.reason}` : ''}
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmEditOpen}
        title="Confirm Score Modification"
        description={`You are updating Round ${selectedRoundNumber} marks from ${existingEvaluation?.marks_obtained} to ${marksObtained}. Please provide a reason for the audit log.`}
        confirmLabel="Confirm & Update Score"
        variant="warning"
        requireReason
        reasonValue={editReason}
        onReasonChange={setEditReason}
        loading={saving}
        onCancel={() => setConfirmEditOpen(false)}
        onConfirm={() => void commitEvaluation(editReason)}
      />
    </div>
  );
};
