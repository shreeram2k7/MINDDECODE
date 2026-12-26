import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  Edit3,
  Eye,
  EyeOff,
  FileUp,
  FlaskConical,
  Globe,
  Plus,
  Save,
  Trash2,
  X,
  XCircle
} from 'lucide-react';
import { CCodeViewer } from '../../../components/CCodeViewer';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { useToast } from '../../../components/ToastProvider';
import {
  bulkSaveImportedQuestions,
  deleteQuestion,
  fetchQuestionsByRound,
  saveQuestion,
  setQuestionPublished,
  setRoundQuestionsPublished,
  swapQuestionOrder,
  updateRoundQuestionCount
} from '../../../services/adminService';
import {
  ROUND_SPECS,
  type AdminQuestionRecord,
  type AdminQuestionTestCase,
  type RoundNumber,
  type RoundRecord
} from '../../../types/database';
import { parseDocxQuestions, type ParsedQuestionDraft } from '../../../utils/docxParser';

interface Props {
  rounds: RoundRecord[];
  onRefresh: () => Promise<void>;
}

const DEFAULT_C_TEMPLATE = `#include <stdio.h>

int main() {
    int a = 5, b = 3;
    printf("%d\\n", a++ + ++b);
    return 0;
}`;

export const QuestionManagementSection: React.FC<Props> = ({ rounds, onRefresh }) => {
  const { notify } = useToast();
  const [selectedRoundNumber, setSelectedRoundNumber] = useState<RoundNumber>(1);
  const [questions, setQuestions] = useState<AdminQuestionRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<'list' | 'manual' | 'docx'>('list');

  // Manual Editor State
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [qNumber, setQNumber] = useState(1);
  const [qTitle, setQTitle] = useState('');
  const [qDesc, setQDesc] = useState('Predict the exact output of the following C program.');
  const [qCode, setQCode] = useState(DEFAULT_C_TEMPLATE);
  const [qPublished, setQPublished] = useState(false);
  const [qExpectedOutput, setQExpectedOutput] = useState('');
  const [qEvalNotes, setQEvalNotes] = useState('');
  const [qTestCases, setQTestCases] = useState<AdminQuestionTestCase[]>([]);
  const [sampleOutputs, setSampleOutputs] = useState<Record<number, string>>({});
  const [savingManual, setSavingManual] = useState(false);

  // DOCX Upload State
  const [docxDrafts, setDocxDrafts] = useState<ParsedQuestionDraft[]>([]);
  const [docxWarnings, setDocxWarnings] = useState<string[]>([]);
  const [docxPublishNow, setDocxPublishNow] = useState(false);
  const [docxReplaceExisting, setDocxReplaceExisting] = useState(false);
  const [parsingDocx, setParsingDocx] = useState(false);
  const [savingDocx, setSavingDocx] = useState(false);

  // Preview Modal & Delete Confirm
  const [previewQuestion, setPreviewQuestion] = useState<AdminQuestionRecord | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminQuestionRecord | null>(null);
  const [editingRequiredCount, setEditingRequiredCount] = useState(false);
  const [draftRequiredCount, setDraftRequiredCount] = useState('');
  const [savingRequiredCount, setSavingRequiredCount] = useState(false);

  const activeRound = rounds.find((r) => r.round_number === selectedRoundNumber);
  const requiredCount =
    activeRound?.required_question_count ?? ROUND_SPECS[selectedRoundNumber].requiredQuestions;

  const loadQuestions = useCallback(async () => {
    if (!activeRound) return;
    setLoading(true);
    try {
      const list = await fetchQuestionsByRound(activeRound.id);
      setQuestions(list);
    } catch (err) {
      notify('error', 'Failed to Load Questions', (err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [activeRound, notify]);

  useEffect(() => {
    void loadQuestions();
  }, [loadQuestions]);

  const openNewManual = () => {
    const nextNum =
      questions.length > 0 ? Math.max(...questions.map((q) => q.question_number)) + 1 : 1;
    setEditingId(undefined);
    setQNumber(nextNum);
    setQTitle(`Question ${nextNum}`);
    setQDesc('Predict the exact output of the following program.');
    setQCode(DEFAULT_C_TEMPLATE);
    setQPublished(false);
    setQExpectedOutput('');
    setQEvalNotes('');
    setQTestCases([{ case_number: 1, input_data: '', expected_output: '', is_hidden: false }]);
    setSampleOutputs({});
    setMode('manual');
  };

  const openEditManual = (q: AdminQuestionRecord) => {
    setEditingId(q.id);
    setQNumber(q.question_number);
    setQTitle(q.title);
    setQDesc(q.description);
    setQCode(q.code_content);
    setQPublished(q.is_published);
    setQExpectedOutput(q.answer_key?.expected_output ?? '');
    setQEvalNotes(q.answer_key?.evaluation_notes ?? '');
    const existingCases =
      q.test_cases && q.test_cases.length > 0
        ? q.test_cases
        : q.answer_key?.expected_output
          ? [
              {
                case_number: 1,
                input_data: '',
                expected_output: q.answer_key.expected_output,
                is_hidden: false
              }
            ]
          : [];
    setQTestCases(existingCases);
    setSampleOutputs({});
    setMode('manual');
  };

  const handleSaveManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeRound) return;
    setSavingManual(true);
    try {
      await saveQuestion({
        id: editingId,
        round_id: activeRound.id,
        round_number: selectedRoundNumber,
        question_number: qNumber,
        title: qTitle,
        description: qDesc,
        code_content: qCode,
        is_published: qPublished,
        expected_output: qExpectedOutput,
        evaluation_notes: qEvalNotes,
        test_cases: qTestCases
      });
      notify('success', 'Question Saved', `Round ${selectedRoundNumber} Question #${qNumber} saved.`);
      setMode('list');
      await loadQuestions();
      await onRefresh();
    } catch (err) {
      notify('error', 'Save Failed', (err as Error).message);
    } finally {
      setSavingManual(false);
    }
  };

  const handleDocxFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.docx')) {
      notify('error', 'Invalid File Format', 'Please upload a valid .docx Word document.');
      return;
    }

    setParsingDocx(true);
    try {
      const result = await parseDocxQuestions(file, selectedRoundNumber, requiredCount);
      setDocxDrafts(result.questions);
      setDocxWarnings(result.warnings);
      notify(
        result.warnings.length > 0 ? 'warning' : 'success',
        'DOCX Extracted',
        `Extracted ${result.questions.length} question(s) for review.`
      );
    } catch (err) {
      notify('error', 'DOCX Parsing Failed', (err as Error).message);
    } finally {
      setParsingDocx(false);
      e.target.value = '';
    }
  };

  const handleConfirmDocxSave = async () => {
    if (!activeRound || docxDrafts.length === 0) return;
    setSavingDocx(true);
    try {
      await bulkSaveImportedQuestions(
        activeRound.id,
        selectedRoundNumber,
        docxDrafts,
        docxPublishNow,
        docxReplaceExisting
      );
      notify(
        'success',
        'Questions Imported',
        `Saved ${docxDrafts.length} questions to Round ${selectedRoundNumber}.`
      );
      setDocxDrafts([]);
      setDocxWarnings([]);
      setMode('list');
      await loadQuestions();
      await onRefresh();
    } catch (err) {
      notify('error', 'Import Save Failed', (err as Error).message);
    } finally {
      setSavingDocx(false);
    }
  };

  const handlePublishAll = async (publish: boolean) => {
    if (!activeRound) return;
    try {
      await setRoundQuestionsPublished(activeRound.id, selectedRoundNumber, publish);
      notify(
        'success',
        publish ? 'Round Questions Published' : 'Round Questions Unpublished',
        `All questions in Round ${selectedRoundNumber} updated in real time.`
      );
      await loadQuestions();
    } catch (err) {
      notify('error', 'Update Failed', (err as Error).message);
    }
  };

  const publishedCount = questions.filter((q) => q.is_published).length;

  return (
    <div className="space-y-6">
      {/* Round Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-white border border-slate-200 p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          {([1, 2, 3] as RoundNumber[]).map((num) => {
            const roundObj = rounds.find((r) => r.round_number === num);
            const spec = ROUND_SPECS[num];
            const count = roundObj?.required_question_count ?? spec.requiredQuestions;
            const difficulty = roundObj?.difficulty ?? spec.difficulty;
            const active = selectedRoundNumber === num;
            return (
              <button
                key={num}
                type="button"
                onClick={() => {
                  setSelectedRoundNumber(num);
                  setMode('list');
                  setEditingRequiredCount(false);
                }}
                className={`px-4 py-2.5 rounded-xl text-xs font-bold border transition-all ${
                  active
                    ? 'bg-navy-900 text-white border-navy-900 shadow-sm'
                    : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                }`}
              >
                Round {num} — {difficulty} ({count} Qs)
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={openNewManual}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
          >
            <Plus className="w-4 h-4" /> Manual Entry
          </button>
          <button
            type="button"
            onClick={() => setMode('docx')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-xs font-semibold"
          >
            <FileUp className="w-4 h-4" /> Upload Word (.docx)
          </button>
        </div>
      </div>

      {/* Count Validation Banner */}
      <div
        className={`rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs ${
          questions.length === requiredCount
            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
            : 'bg-amber-50 border-amber-200 text-amber-800'
        }`}
      >
        <div className="flex items-center gap-2 font-medium">
          {questions.length === requiredCount ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-amber-600" />
          )}
          <span>
            Round {selectedRoundNumber} has <strong>{questions.length}</strong> /{' '}
            <strong>{requiredCount}</strong> required questions ({publishedCount} published live).
          </span>
          {activeRound && (
            editingRequiredCount ? (
              <span className="inline-flex items-center gap-1.5 ml-1">
                <input
                  type="number"
                  aria-label={`Set Round ${selectedRoundNumber} required questions`}
                  min={1}
                  max={200}
                  value={draftRequiredCount}
                  onChange={(e) => setDraftRequiredCount(e.target.value)}
                  className="w-16 rounded-lg border border-blue-400 bg-white px-2 py-0.5 text-xs font-bold text-navy-900 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={savingRequiredCount}
                  aria-label={`Save Round ${selectedRoundNumber} required questions`}
                  onClick={() => {
                    const parsed = Number(draftRequiredCount);
                    setSavingRequiredCount(true);
                    void updateRoundQuestionCount(
                      activeRound.id,
                      selectedRoundNumber,
                      requiredCount,
                      parsed
                    )
                      .then(async () => {
                        notify(
                          'success',
                          `Round ${selectedRoundNumber} Updated`,
                          `Required questions set to ${parsed}.`
                        );
                        setEditingRequiredCount(false);
                        await onRefresh();
                      })
                      .catch((err) => notify('error', 'Update Failed', (err as Error).message))
                      .finally(() => setSavingRequiredCount(false));
                  }}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold disabled:opacity-50"
                >
                  <Check className="w-3 h-3" /> Save
                </button>
                <button
                  type="button"
                  onClick={() => setEditingRequiredCount(false)}
                  aria-label="Cancel question count edit"
                  className="p-0.5 rounded-md border border-slate-300 bg-white text-slate-600 hover:bg-slate-100"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setEditingRequiredCount(true);
                  setDraftRequiredCount(String(requiredCount));
                }}
                aria-label={`Edit Round ${selectedRoundNumber} required questions`}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/80 hover:bg-white text-indigo-700 border border-indigo-200 text-[11px] font-semibold"
              >
                <Edit3 className="w-3 h-3" /> Edit Count
              </button>
            )
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handlePublishAll(true)}
            disabled={questions.length === 0}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold disabled:opacity-50"
          >
            <Globe className="w-3.5 h-3.5" /> Publish Entire Round
          </button>
          <button
            type="button"
            onClick={() => void handlePublishAll(false)}
            disabled={publishedCount === 0}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-800 text-white font-semibold disabled:opacity-50"
          >
            <EyeOff className="w-3.5 h-3.5" /> Unpublish All
          </button>
        </div>
      </div>

      {/* MODE: MANUAL ENTRY */}
      {mode === 'manual' && (
        <form
          onSubmit={handleSaveManual}
          className="rounded-2xl bg-white border border-slate-200 p-6 shadow-sm space-y-5"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h3 className="text-base font-bold text-navy-900">
              {editingId ? `Edit Question #${qNumber}` : `Add Question to Round ${selectedRoundNumber}`}
            </h3>
            <button
              type="button"
              onClick={() => setMode('list')}
              className="text-xs font-semibold text-slate-500 hover:text-slate-800"
            >
              Cancel
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-bold uppercase text-slate-600 mb-1">
                Question No.
              </label>
              <input
                type="number"
                min={1}
                required
                value={qNumber}
                onChange={(e) => setQNumber(Number(e.target.value))}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="sm:col-span-3">
              <label className="block text-xs font-bold uppercase text-slate-600 mb-1">
                Question Title
              </label>
              <input
                type="text"
                required
                value={qTitle}
                onChange={(e) => setQTitle(e.target.value)}
                placeholder="e.g., Pointer Arithmetic & Pre-Increment"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold uppercase text-slate-600 mb-1">
              Question Description / Prompt
            </label>
            <textarea
              rows={2}
              value={qDesc}
              onChange={(e) => setQDesc(e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-bold uppercase text-slate-600 mb-1.5">
              Source Code — C, Java, or Python (Indentation &amp; formatting preserved verbatim)
            </label>
            <CCodeViewer code={qCode} readOnly={false} onChange={setQCode} height="300px" />
          </div>

          {/* Admin-only answer key reference + Test Cases (stored in restricted tables) */}
          <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-4 space-y-4">
            <p className="text-xs font-bold text-blue-900 uppercase tracking-wider">
              Protected Admin Evaluation Reference &amp; Test Cases (Expected Output Never Exposed to Participants)
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Primary Expected Output (Synced with Test Case #1)
                </label>
                <textarea
                  rows={2}
                  value={qExpectedOutput}
                  onChange={(e) => {
                    const val = e.target.value;
                    setQExpectedOutput(val);
                    setQTestCases((prev) => {
                      if (prev.length === 0) {
                        return [{ case_number: 1, input_data: '', expected_output: val, is_hidden: false }];
                      }
                      return prev.map((tc, i) => (i === 0 ? { ...tc, expected_output: val } : tc));
                    });
                  }}
                  placeholder="Exact expected output for auto-evaluation..."
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Evaluation Notes (Optional)
                </label>
                <textarea
                  rows={2}
                  value={qEvalNotes}
                  onChange={(e) => setQEvalNotes(e.target.value)}
                  placeholder="Marking rubric or evaluation notes..."
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                />
              </div>
            </div>

            {/* Test Cases Builder & Passing Checker */}
            <div className="pt-3 border-t border-blue-200/80 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-navy-900">
                  <FlaskConical className="w-4 h-4 text-blue-600" />
                  Question Test Cases ({qTestCases.length})
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setQTestCases((prev) => [
                      ...prev,
                      {
                        case_number: prev.length + 1,
                        input_data: '',
                        expected_output: '',
                        is_hidden: false
                      }
                    ])
                  }
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Test Case
                </button>
              </div>

              {qTestCases.length === 0 ? (
                <p className="text-xs text-slate-500">
                  No test cases added yet. Click <strong>Add Test Case</strong> to define inputs and
                  expected outputs for testcase passing checks.
                </p>
              ) : (
                <div className="space-y-3">
                  {qTestCases.map((tc, idx) => {
                    const norm = (s: string) =>
                      s
                        .replace(/\u00a0/g, ' ')
                        .replace(/\r\n?/g, '\n')
                        .split('\n')
                        .map((l) => l.trimEnd())
                        .join('\n')
                        .trim();
                    const sampleVal = sampleOutputs[idx] ?? '';
                    const hasSample = sampleVal.trim() !== '';
                    const isPassed =
                      hasSample &&
                      norm(tc.expected_output) !== '' &&
                      norm(sampleVal) === norm(tc.expected_output);

                    return (
                      <div
                        key={idx}
                        className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-extrabold text-navy-900">
                            Test Case #{idx + 1}
                          </span>
                          <div className="flex items-center gap-3">
                            {hasSample && (
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold ${
                                  isPassed
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : 'bg-rose-100 text-rose-800'
                                }`}
                              >
                                {isPassed ? (
                                  <>
                                    <CheckCircle2 className="w-3 h-3" /> PASSED
                                  </>
                                ) : (
                                  <>
                                    <XCircle className="w-3 h-3" /> FAILED
                                  </>
                                )}
                              </span>
                            )}
                            <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={tc.is_hidden}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  setQTestCases((prev) =>
                                    prev.map((item, i) =>
                                      i === idx ? { ...item, is_hidden: checked } : item
                                    )
                                  );
                                }}
                              />
                              Hidden Input
                            </label>
                            <button
                              type="button"
                              onClick={() =>
                                setQTestCases((prev) =>
                                  prev
                                    .filter((_, i) => i !== idx)
                                    .map((item, newIdx) => ({ ...item, case_number: newIdx + 1 }))
                                )
                              }
                              className="text-rose-600 hover:text-rose-700 text-xs font-semibold"
                            >
                              Remove
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                          <div>
                            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                              Input (stdin — optional)
                            </label>
                            <textarea
                              rows={2}
                              value={tc.input_data}
                              onChange={(e) => {
                                const val = e.target.value;
                                setQTestCases((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, input_data: val } : item
                                  )
                                );
                              }}
                              placeholder="e.g., 5 3"
                              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                              Expected Output (Required)
                            </label>
                            <textarea
                              rows={2}
                              value={tc.expected_output}
                              onChange={(e) => {
                                const val = e.target.value;
                                setQTestCases((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, expected_output: val } : item
                                  )
                                );
                                if (idx === 0) setQExpectedOutput(val);
                              }}
                              placeholder="Exact expected output..."
                              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-blue-700 mb-1">
                              Test Passing Check (Dry Run Output)
                            </label>
                            <textarea
                              rows={2}
                              value={sampleVal}
                              onChange={(e) =>
                                setSampleOutputs((prev) => ({ ...prev, [idx]: e.target.value }))
                              }
                              placeholder="Type sample output to verify PASS/FAIL..."
                              className="w-full rounded-lg border border-blue-200 bg-blue-50/30 px-2.5 py-1.5 text-xs font-mono"
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
            <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={qPublished}
                onChange={(e) => setQPublished(e.target.checked)}
                className="rounded border-slate-300 text-blue-600"
              />
              Publish immediately to authorized Round {selectedRoundNumber} participants
            </label>

            <button
              type="submit"
              disabled={savingManual}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-navy-900 hover:bg-navy-800 text-white text-sm font-bold disabled:opacity-60"
            >
              <Save className="w-4 h-4" />
              {savingManual ? 'Saving...' : 'Save Question'}
            </button>
          </div>
        </form>
      )}

      {/* MODE: DOCX IMPORT */}
      {mode === 'docx' && (
        <div className="rounded-2xl bg-white border border-slate-200 p-6 shadow-sm space-y-5">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h3 className="text-base font-bold text-navy-900">
                Upload Word Document (.docx) — Round {selectedRoundNumber}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Format questions with numbered headers (e.g., <code>1.</code> or <code>Q1.</code>)
                followed by C code. Review and edit every question before saving.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setMode('list')}
              className="text-xs font-semibold text-slate-500 hover:text-slate-800"
            >
              Back to List
            </button>
          </div>

          <label className="flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-purple-300 bg-purple-50/40 hover:bg-purple-50 p-8 cursor-pointer transition-colors">
            <FileUp className="w-8 h-8 text-purple-600 mb-2" />
            <span className="text-sm font-bold text-purple-900">
              {parsingDocx ? 'Extracting .docx content...' : 'Select a .docx file to extract questions'}
            </span>
            <span className="text-xs text-purple-700 mt-1">
              Preserves indentation, line breaks, and special symbols
            </span>
            <input
              type="file"
              accept=".docx"
              onChange={(e) => void handleDocxFile(e)}
              className="hidden"
            />
          </label>

          {docxWarnings.length > 0 && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 space-y-1.5 text-xs text-amber-900">
              <p className="font-bold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-amber-600" /> Import Notices
              </p>
              {docxWarnings.map((w, i) => (
                <p key={i}>• {w}</p>
              ))}
            </div>
          )}

          {docxDrafts.length > 0 && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-xl p-4">
                <div className="flex flex-wrap items-center gap-4 text-xs font-medium text-slate-700">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={docxReplaceExisting}
                      onChange={(e) => setDocxReplaceExisting(e.target.checked)}
                    />
                    Replace existing Round {selectedRoundNumber} questions
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={docxPublishNow}
                      onChange={(e) => setDocxPublishNow(e.target.checked)}
                    />
                    Publish immediately after save
                  </label>
                </div>

                <button
                  type="button"
                  onClick={() => void handleConfirmDocxSave()}
                  disabled={savingDocx}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-navy-900 hover:bg-navy-800 text-white text-xs font-bold disabled:opacity-60"
                >
                  <Save className="w-4 h-4" />
                  {savingDocx
                    ? 'Saving to Database...'
                    : `Save ${docxDrafts.length} Extracted Questions`}
                </button>
              </div>

              <div className="space-y-4 max-h-[600px] overflow-y-auto pr-1">
                {docxDrafts.map((draft, idx) => (
                  <div
                    key={idx}
                    className="rounded-xl border border-slate-200 p-4 space-y-3 bg-slate-50/40"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-1">
                        <input
                          type="number"
                          value={draft.question_number}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setDocxDrafts((prev) =>
                              prev.map((d, i) => (i === idx ? { ...d, question_number: val } : d))
                            );
                          }}
                          className="w-16 rounded-lg border border-slate-300 px-2 py-1 text-xs font-bold"
                        />
                        <input
                          type="text"
                          value={draft.title}
                          onChange={(e) => {
                            const val = e.target.value;
                            setDocxDrafts((prev) =>
                              prev.map((d, i) => (i === idx ? { ...d, title: val } : d))
                            );
                          }}
                          className="flex-1 rounded-lg border border-slate-300 px-3 py-1 text-xs font-semibold"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setDocxDrafts((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="text-rose-600 hover:text-rose-700 text-xs font-semibold"
                      >
                        Remove
                      </button>
                    </div>

                    {draft.warnings.length > 0 && (
                      <p className="text-[11px] text-amber-700 font-medium">
                        Warning: {draft.warnings.join(' ')}
                      </p>
                    )}

                    <textarea
                      rows={2}
                      value={draft.description}
                      onChange={(e) => {
                        const val = e.target.value;
                        setDocxDrafts((prev) =>
                          prev.map((d, i) => (i === idx ? { ...d, description: val } : d))
                        );
                      }}
                      className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                    />

                    <textarea
                      rows={6}
                      value={draft.code_content}
                      onChange={(e) => {
                        const val = e.target.value;
                        setDocxDrafts((prev) =>
                          prev.map((d, i) => (i === idx ? { ...d, code_content: val } : d))
                        );
                      }}
                      spellCheck={false}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 text-cyan-100 p-3 font-mono text-xs"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* MODE: LIST */}
      {mode === 'list' && (
        <div className="space-y-3">
          {loading ? (
            <div className="h-40 rounded-2xl bg-white border border-slate-200 animate-pulse" />
          ) : questions.length === 0 ? (
            <div className="rounded-2xl bg-white border border-slate-200 p-10 text-center space-y-2">
              <p className="font-bold text-navy-900">No Questions in Round {selectedRoundNumber}</p>
              <p className="text-xs text-slate-500">
                Use Manual Entry or Upload Word (.docx) to add {requiredCount} questions.
              </p>
            </div>
          ) : (
            questions.map((q, idx) => (
              <div
                key={q.id}
                className="rounded-2xl bg-white border border-slate-200 p-4 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2.5 py-0.5 rounded-md bg-navy-900 text-white font-mono text-xs font-bold">
                      Q{q.question_number}
                    </span>
                    <h4 className="font-bold text-navy-900 truncate">{q.title}</h4>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                        q.is_published
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {q.is_published ? 'Published' : 'Draft'}
                    </span>
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                      {q.test_cases && q.test_cases.length > 0
                        ? `${q.test_cases.length} Test Case${q.test_cases.length === 1 ? '' : 's'}`
                        : q.answer_key?.expected_output
                          ? '1 Test Case'
                          : '0 Test Cases'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 truncate">{q.description}</p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() =>
                      void swapQuestionOrder(q, questions[idx - 1], selectedRoundNumber).then(
                        loadQuestions
                      )
                    }
                    title="Move Up"
                    className="p-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-30"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === questions.length - 1}
                    onClick={() =>
                      void swapQuestionOrder(q, questions[idx + 1], selectedRoundNumber).then(
                        loadQuestions
                      )
                    }
                    title="Move Down"
                    className="p-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-30"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewQuestion(q)}
                    title="Preview participant view"
                    className="p-2 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50"
                  >
                    <Eye className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void setQuestionPublished(
                        q.id,
                        q.round_id,
                        selectedRoundNumber,
                        !q.is_published,
                        `R${selectedRoundNumber} Q${q.question_number}`
                      )
                        .then(loadQuestions)
                        .catch((err) => notify('error', 'Failed', (err as Error).message))
                    }
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                      q.is_published
                        ? 'border-amber-200 text-amber-700 hover:bg-amber-50'
                        : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                    }`}
                  >
                    {q.is_published ? 'Unpublish' : 'Publish'}
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditManual(q)}
                    title="Edit question"
                    className="p-2 rounded-lg border border-blue-200 text-blue-700 hover:bg-blue-50"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeleteTarget(q)}
                    title="Delete question"
                    className="p-2 rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* Preview Modal */}
      {previewQuestion && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
          <div className="w-full max-w-3xl rounded-2xl bg-navy-950 text-slate-100 border border-slate-700 p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <span className="text-xs font-mono text-cyan-400">
                  Participant Preview — Q{previewQuestion.question_number}
                </span>
                <h3 className="text-lg font-bold text-white">{previewQuestion.title}</h3>
              </div>
              <button
                type="button"
                onClick={() => setPreviewQuestion(null)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-sm text-slate-300">{previewQuestion.description}</p>
            <CCodeViewer code={previewQuestion.code_content} readOnly height="360px" />
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Delete Question #${deleteTarget?.question_number ?? ''}?`}
        description="This permanently removes the question and its admin answer reference."
        confirmLabel="Delete Question"
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (!deleteTarget) return;
          void deleteQuestion(
            deleteTarget.id,
            deleteTarget.round_id,
            selectedRoundNumber,
            `R${selectedRoundNumber} Q${deleteTarget.question_number}`
          )
            .then(() => {
              notify('success', 'Question Deleted');
              setDeleteTarget(null);
              void loadQuestions();
            })
            .catch((err) => notify('error', 'Delete Failed', (err as Error).message));
        }}
      />
    </div>
  );
};
