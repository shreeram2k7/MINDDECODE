import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  FileText,
  Flag,
  Lock,
  Minus,
  PauseCircle,
  Play,
  Plus,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  WifiOff
} from 'lucide-react';
import { BrandLogo } from '../../components/BrandLogo';
import {
  CCodeViewer,
  detectCodeLanguage,
  type SupportedCodeLanguage
} from '../../components/CCodeViewer';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { useToast } from '../../components/ToastProvider';
import { useAuth } from '../../context/AuthContext';
import { getSupabaseClient, isSupabaseConfigured } from '../../lib/supabase';
import {
  executeSourceCode,
  type CodeExecutionResult
} from '../../services/codeRunnerService';
import {
  completeParticipantRound,
  fetchParticipantOwnAnswers,
  fetchPublishedRoundQuestions,
  markQuestionViewed,
  reportMonitoringEvent,
  saveParticipantAnswer,
  sendParticipantHeartbeat
} from '../../services/participantService';
import type { RoundNumber, RoundQuestionsPayload } from '../../types/database';
import {
  computeRemainingSeconds,
  computeServerClockOffsetMs,
  formatCountdown,
  getTimerWarningLevel
} from '../../utils/timer';

export const QuestionDisplayPage: React.FC = () => {
  const { roundNumber: roundParam } = useParams<{ roundNumber: string }>();
  const roundNumber = Number(roundParam) as RoundNumber;
  const { participantSession } = useAuth();
  const { notify } = useToast();
  const navigate = useNavigate();

  const [payload, setPayload] = useState<RoundQuestionsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [viewedSet, setViewedSet] = useState<Set<number>>(new Set([1]));
  const [fontSize, setFontSize] = useState(16);

  // Server-synchronized countdown state
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);
  const [isPaused, setIsPaused] = useState(false);
  const [networkOffline, setNetworkOffline] = useState(!navigator.onLine);
  const [tabWarnings, setTabWarnings] = useState(0);
  const [showTabWarningBanner, setShowTabWarningBanner] = useState(false);
  const [confirmCompleteOpen, setConfirmCompleteOpen] = useState(false);
  const [completing, setCompleting] = useState(false);

  // Confidential per-question text answer state
  const [answersByQId, setAnswersByQId] = useState<Record<string, string>>({});
  const [testCaseAnswersByQId, setTestCaseAnswersByQId] = useState<
    Record<string, Record<string, string>>
  >({});
  const [savedAtByQId, setSavedAtByQId] = useState<Record<string, string>>({});
  const [dirtyQIds, setDirtyQIds] = useState<Set<string>>(new Set());
  const [savingAnswer, setSavingAnswer] = useState(false);

  // Editable code & execution runner state
  const [editedCodeByQId, setEditedCodeByQId] = useState<Record<string, string>>({});
  const [languageByQId, setLanguageByQId] = useState<Record<string, SupportedCodeLanguage>>({});
  const [customStdinByQId, setCustomStdinByQId] = useState<Record<string, string>>({});
  const [showStdinBox, setShowStdinBox] = useState(false);
  const [execResultByQId, setExecResultByQId] = useState<Record<string, CodeExecutionResult>>({});
  const [runningCode, setRunningCode] = useState(false);
  const [execError, setExecError] = useState<string | null>(null);

  const warned5mRef = useRef(false);
  const warned1mRef = useRef(false);
  const expiredTriggeredRef = useRef(false);
  const lastFocusLossAtRef = useRef(0);

  const loadQuestions = useCallback(async () => {
    if (!participantSession) return;
    if (![1, 2, 3].includes(roundNumber)) {
      setAccessError('Invalid competition round.');
      setLoading(false);
      return;
    }

    try {
      setAccessError(null);
      const [data, ownAnswers] = await Promise.all([
        fetchPublishedRoundQuestions(participantSession, roundNumber),
        fetchParticipantOwnAnswers(participantSession, roundNumber).catch(() => [])
      ]);
      setPayload(data);
      const offset = computeServerClockOffsetMs(data.server_now);
      setClockOffsetMs(offset);
      setIsPaused(data.round.is_paused);
      setRemainingSeconds(
        data.round.is_paused
          ? data.progress.remaining_seconds
          : computeRemainingSeconds(data.progress.server_deadline, offset)
      );
      setViewedSet(new Set(data.progress.viewed_questions ?? [1]));

      if (ownAnswers.length > 0) {
        setAnswersByQId((prev) => {
          const merged = { ...prev };
          for (const item of ownAnswers) {
            merged[item.question_id] = item.answer_text;
          }
          return merged;
        });
        setTestCaseAnswersByQId((prev) => {
          const merged = { ...prev };
          for (const item of ownAnswers) {
            if (item.testcase_answers) {
              merged[item.question_id] = item.testcase_answers;
            }
          }
          return merged;
        });
        setSavedAtByQId((prev) => {
          const merged = { ...prev };
          for (const item of ownAnswers) {
            merged[item.question_id] = item.updated_at;
          }
          return merged;
        });
      }

      const targetIdx = Math.max(
        0,
        data.questions.findIndex(
          (q) => q.question_number === data.progress.current_question_number
        )
      );
      setCurrentIdx((prev) => (prev === 0 && targetIdx > 0 ? targetIdx : Math.min(prev, Math.max(0, data.questions.length - 1))));
    } catch (err) {
      setAccessError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [participantSession, roundNumber]);

  useEffect(() => {
    void loadQuestions();
  }, [loadQuestions]);

  // Countdown ticker anchored to server_deadline
  useEffect(() => {
    if (!payload || isPaused || accessError) return;

    const tick = () => {
      const rem = computeRemainingSeconds(payload.progress.server_deadline, clockOffsetMs);
      setRemainingSeconds(rem);

      if (rem <= 300 && rem > 60 && !warned5mRef.current) {
        warned5mRef.current = true;
        notify('warning', '5 Minutes Remaining', 'Please wrap up and check your written answers.');
      }

      if (rem <= 60 && rem > 0 && !warned1mRef.current) {
        warned1mRef.current = true;
        notify('error', 'Final Minute Warning!', 'Less than 60 seconds left before round auto-locks.');
      }

      if (rem <= 0 && !expiredTriggeredRef.current) {
        expiredTriggeredRef.current = true;
        notify('error', 'Time Expired', 'Your round time has ended and answers are being evaluated.');
        const activeQ = payload.questions[currentIdx];
        const flush =
          participantSession && activeQ && dirtyQIds.has(activeQ.id)
            ? saveParticipantAnswer(
                participantSession,
                roundNumber,
                activeQ.id,
                answersByQId[activeQ.id] ?? '',
                testCaseAnswersByQId[activeQ.id]
              ).catch(() => {})
            : Promise.resolve();
        void flush
          .then(async () => {
            if (!participantSession) return null;
            try {
              const res = await completeParticipantRound(participantSession, roundNumber);
              return res.evaluation ?? null;
            } catch {
              return null;
            }
          })
          .then((evalRes) => {
            if (participantSession && evalRes?.evaluated) {
              cacheRoundEvaluation(participantSession.participant.id, roundNumber, evalRes);
            }
            navigate('/home', {
              replace: true,
              state: {
                justFinishedRound: roundNumber,
                finishedExpired: true,
                finishedEvaluation: evalRes
              }
            });
          });
      }
    };

    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [payload, clockOffsetMs, isPaused, accessError, notify, loadQuestions]);

  // Network connectivity listener
  useEffect(() => {
    const onOnline = () => {
      setNetworkOffline(false);
      notify('success', 'Connection Restored', 'Synchronizing with competition server...');
      void loadQuestions();
    };
    const onOffline = () => {
      setNetworkOffline(true);
      notify('error', 'Connection Lost', 'Internet disconnected. Reconnecting...');
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [loadQuestions, notify]);

  // Heartbeat sync + Supabase Realtime (question publishing, pause, timer extension, lock)
  useEffect(() => {
    if (!participantSession || !isSupabaseConfigured || accessError) return;

    const activeQNum = payload?.questions[currentIdx]?.question_number ?? 1;

    const hbId = setInterval(() => {
      void sendParticipantHeartbeat(participantSession, roundNumber, activeQNum, 'viewing_questions')
        .then((res) => {
          setIsPaused(res.is_round_paused);
          if (res.round_status && res.round_status !== 'in_progress') {
            void loadQuestions();
          }
          if (res.server_deadline && payload && res.server_deadline !== payload.progress.server_deadline) {
            void loadQuestions();
          }
        })
        .catch(() => {});
    }, 15000);

    const supabase = getSupabaseClient();
    const channel = supabase
      .channel(`round-live-${participantSession.participant.id}-${roundNumber}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'rounds' },
        () => void loadQuestions()
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'participant_round_progress',
          filter: `participant_id=eq.${participantSession.participant.id}`
        },
        () => void loadQuestions()
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'round_permissions',
          filter: `participant_id=eq.${participantSession.participant.id}`
        },
        () => void loadQuestions()
      )
      .subscribe();

    const broadcastChannel = supabase
      .channel('competition-updates')
      .on('broadcast', { event: 'questions_updated' }, (msg) => {
        if (Number(msg.payload?.round_number) === roundNumber) {
          void loadQuestions();
        }
      })
      .on('broadcast', { event: 'round_control_updated' }, () => void loadQuestions())
      .subscribe();

    return () => {
      clearInterval(hbId);
      void supabase.removeChannel(channel);
      void supabase.removeChannel(broadcastChannel);
    };
  }, [participantSession, roundNumber, payload, currentIdx, accessError, loadQuestions]);

  // Tab switching / window blur / focus monitoring (3-strike auto-finish anti-malpractice)
  useEffect(() => {
    if (!participantSession || accessError || !payload) return;

    const recordFocusIncident = (eventType: 'tab_switch' | 'window_blur') => {
      const now = Date.now();
      // Deduplicate simultaneous visibilitychange + blur firing within 1.5s
      if (now - lastFocusLossAtRef.current < 1500) return;
      lastFocusLossAtRef.current = now;

      const activeQ = payload?.questions[currentIdx];
      const flushIfDirty =
        activeQ && dirtyQIds.has(activeQ.id)
          ? saveParticipantAnswer(
              participantSession,
              roundNumber,
              activeQ.id,
              answersByQId[activeQ.id] ?? ''
            ).catch(() => {})
          : Promise.resolve();

      setShowTabWarningBanner(true);
      void flushIfDirty.then(() =>
        reportMonitoringEvent(participantSession, roundNumber, eventType, {
          timestamp: new Date().toISOString(),
          question_number: activeQ?.question_number ?? null
        })
          .then((res) => {
            const strikes = res.round_tab_switches ?? res.tab_switch_count;
            setTabWarnings(strikes);
            if (res.auto_finished || strikes >= 5) {
              if (res.evaluation?.evaluated) {
                cacheRoundEvaluation(participantSession.participant.id, roundNumber, res.evaluation);
              }
              notify(
                'error',
                'Exam Auto-Finished (Exceeded 4 Tab-Switch Warnings)',
                res.evaluation?.evaluated
                  ? `Auto-finished & evaluated: ${res.evaluation.marks_obtained ?? 0} / ${res.evaluation.max_marks ?? 100} Marks.`
                  : 'You switched tabs after 4 warnings. Your round has been automatically finished, evaluated, and locked.'
              );
              navigate('/home', {
                replace: true,
                state: {
                  justFinishedRound: roundNumber,
                  finishedEvaluation: res.evaluation ?? null
                }
              });
              return;
            }
            notify(
              'warning',
              `Tab Switch Warning ${strikes} of 4`,
              strikes === 4
                ? 'FINAL WARNING (4/4): Switching tabs one more time will automatically finish and lock your exam!'
                : 'Tab/window switching is prohibited. Switching again after 4 warnings will auto-finish your exam.'
            );
          })
          .catch(() => {})
      );
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        recordFocusIncident('tab_switch');
      } else {
        void reportMonitoringEvent(participantSession, roundNumber, 'window_focus', {
          timestamp: new Date().toISOString()
        }).catch(() => {});
      }
    };

    const handleBlur = () => {
      recordFocusIncident('window_blur');
    };

    const handleFocus = () => {
      void reportMonitoringEvent(participantSession, roundNumber, 'window_focus', {
        timestamp: new Date().toISOString()
      }).catch(() => {});
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('blur', handleBlur);
    window.addEventListener('focus', handleFocus);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('focus', handleFocus);
    };
  }, [
    participantSession,
    roundNumber,
    payload,
    currentIdx,
    accessError,
    notify,
    navigate,
    dirtyQIds,
    answersByQId
  ]);

  const currentQuestion = useMemo(() => {
    if (!payload || payload.questions.length === 0) return null;
    return payload.questions[currentIdx] ?? payload.questions[0];
  }, [payload, currentIdx]);

  const persistCurrentAnswer = useCallback(
    async (questionId: string, textToSave: string, showToast = false) => {
      if (!participantSession) return;
      setSavingAnswer(true);
      try {
        const tcAnswers = testCaseAnswersByQId[questionId];
        const res = await saveParticipantAnswer(
          participantSession,
          roundNumber,
          questionId,
          textToSave,
          tcAnswers
        );
        setSavedAtByQId((prev) => ({ ...prev, [questionId]: res.updated_at }));
        setDirtyQIds((prev) => {
          const next = new Set(prev);
          next.delete(questionId);
          return next;
        });
        if (showToast) {
          notify(
            'success',
            'Answer Saved Securely',
            `Question #${res.question_number} output stored confidentially for admin review.`
          );
        }
      } catch (err) {
        notify('error', 'Save Failed', (err as Error).message);
      } finally {
        setSavingAnswer(false);
      }
    },
    [participantSession, roundNumber, notify, testCaseAnswersByQId]
  );

  const selectQuestion = async (index: number) => {
    if (!payload || !participantSession) return;
    if (currentQuestion && dirtyQIds.has(currentQuestion.id)) {
      void persistCurrentAnswer(
        currentQuestion.id,
        answersByQId[currentQuestion.id] ?? '',
        false
      );
    }
    const target = payload.questions[index];
    if (!target) return;

    setCurrentIdx(index);
    setViewedSet((prev) => new Set([...prev, target.question_number]));

    try {
      await markQuestionViewed(participantSession, roundNumber, target.question_number);
    } catch {
      // Non-blocking sync
    }
  };

  const activeCode = currentQuestion
    ? editedCodeByQId[currentQuestion.id] ?? currentQuestion.code_content
    : '';
  const activeLanguage: SupportedCodeLanguage = currentQuestion
    ? languageByQId[currentQuestion.id] ?? detectCodeLanguage(activeCode)
    : 'c';
  const activeStdin = currentQuestion
    ? customStdinByQId[currentQuestion.id] ??
      (!currentQuestion.test_cases?.[0]?.is_hidden
        ? currentQuestion.test_cases?.[0]?.input_data ?? ''
        : '')
    : '';
  const activeExecResult = currentQuestion ? execResultByQId[currentQuestion.id] : undefined;

  const handleRunCode = async () => {
    if (!currentQuestion) return;
    setRunningCode(true);
    setExecError(null);
    try {
      const result = await executeSourceCode({
        language: activeLanguage,
        code: activeCode,
        stdin: activeStdin
      });
      setExecResultByQId((prev) => ({ ...prev, [currentQuestion.id]: result }));
    } catch (err) {
      setExecError((err as Error).message || 'Failed to execute code.');
    } finally {
      setRunningCode(false);
    }
  };

  const handleResetCode = () => {
    if (!currentQuestion) return;
    setEditedCodeByQId((prev) => {
      const next = { ...prev };
      delete next[currentQuestion.id];
      return next;
    });
    setExecError(null);
    notify('info', 'Code Reset', 'Restored original question code.');
  };

  const handleUseExecutedOutput = () => {
    if (!currentQuestion || !activeExecResult) return;
    const outputVal = activeExecResult.stdout;
    const qId = currentQuestion.id;
    setAnswersByQId((prev) => ({ ...prev, [qId]: outputVal }));
    setTestCaseAnswersByQId((prev) => ({
      ...prev,
      [qId]: { ...(prev[qId] ?? {}), '1': outputVal }
    }));
    setDirtyQIds((prev) => new Set([...prev, qId]));
    notify('info', 'Output Copied', 'Executed output copied into your answer box. Click Save Answer to submit.');
  };

  const cacheRoundEvaluation = useCallback(
    (
      participantId: string,
      roundNum: number,
      evalRes: NonNullable<Awaited<ReturnType<typeof completeParticipantRound>>['evaluation']>
    ) => {
      if (!evalRes.evaluated) return;
      try {
        const obtained = evalRes.marks_obtained ?? 0;
        const max = evalRes.max_marks ?? 100;
        sessionStorage.setItem(
          `mind_decode_round_eval_${participantId}_${roundNum}`,
          JSON.stringify({
            marks_obtained: obtained,
            max_marks: max,
            percentage: max > 0 ? Math.round((obtained / max) * 10000) / 100 : 0,
            remarks: `Correct: ${evalRes.correct_count ?? 0} / ${evalRes.total_questions ?? 0}`,
            evaluated_at: new Date().toISOString()
          })
        );
      } catch {
        // ignore storage quota errors
      }
    },
    []
  );

  const handleFinishRound = async () => {
    if (!participantSession) return;
    setCompleting(true);
    try {
      if (currentQuestion && dirtyQIds.has(currentQuestion.id)) {
        await persistCurrentAnswer(
          currentQuestion.id,
          answersByQId[currentQuestion.id] ?? '',
          false
        );
      }
      const completedRes = await completeParticipantRound(participantSession, roundNumber);
      if (completedRes.evaluation?.evaluated) {
        cacheRoundEvaluation(participantSession.participant.id, roundNumber, completedRes.evaluation);
        notify(
          'success',
          `Round ${roundNumber} Completed`,
          `Score: ${completedRes.evaluation.marks_obtained ?? 0} / ${completedRes.evaluation.max_marks ?? 100} Marks (${completedRes.evaluation.correct_count ?? 0}/${completedRes.evaluation.total_questions ?? 0} correct)`
        );
      } else {
        notify(
          'success',
          `Round ${roundNumber} Completed`,
          'All your confidential answers have been locked for evaluation.'
        );
      }
      navigate('/home', {
        replace: true,
        state: {
          justFinishedRound: roundNumber,
          finishedEvaluation: completedRes.evaluation ?? null
        }
      });
    } catch (err) {
      notify('error', 'Failed to Complete Round', (err as Error).message);
    } finally {
      setCompleting(false);
      setConfirmCompleteOpen(false);
    }
  };

  if (!participantSession) return null;

  if (loading) {
    return (
      <div className="min-h-screen bg-navy-950 text-slate-100 flex items-center justify-center">
        <div className="text-center space-y-3">
          <div className="w-10 h-10 border-4 border-cyan-400 border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="text-sm text-slate-300">Loading published questions...</p>
        </div>
      </div>
    );
  }

  if (accessError || !payload) {
    return (
      <div className="min-h-screen bg-navy-950 text-slate-100 flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-2xl border border-rose-500/30 bg-navy-900 p-7 text-center space-y-4">
          <Lock className="w-10 h-10 text-rose-400 mx-auto" />
          <h2 className="text-xl font-bold text-white">Round Unavailable</h2>
          <p className="text-sm text-slate-300">{accessError || 'Unable to access this round.'}</p>
          <button
            type="button"
            onClick={() => navigate('/home', { replace: true })}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-sm"
          >
            <ArrowLeft className="w-4 h-4" /> Back to Participant Home
          </button>
        </div>
      </div>
    );
  }

  const warningLevel = getTimerWarningLevel(remainingSeconds);
  const timerStyle =
    warningLevel === 'critical_1m' || warningLevel === 'expired'
      ? 'bg-rose-500/20 border-rose-500 text-rose-300 animate-pulse'
      : warningLevel === 'warning_5m'
        ? 'bg-amber-500/20 border-amber-400 text-amber-200'
        : 'bg-cyan-500/15 border-cyan-500/40 text-cyan-200';

  return (
    <div className="min-h-screen bg-[#040814] text-slate-100 flex flex-col">
      {/* Top Exam Header */}
      <header className="border-b border-slate-800 bg-navy-900/95 backdrop-blur-md sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-4">
            <BrandLogo variant="dark" size="sm" showSubtitle={false} />
            <div className="hidden sm:block h-6 w-px bg-slate-700" />
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-cyan-400">
                {payload.round.name}
              </p>
              <p className="text-xs text-slate-400">
                {participantSession.participant.full_name} •{' '}
                <span className="font-mono text-slate-200">
                  {participantSession.participant.register_number}
                </span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {/* Prominent Server Countdown Timer */}
            <div
              data-testid="countdown-timer"
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl border font-mono text-lg font-extrabold tracking-wider ${timerStyle}`}
            >
              {isPaused ? <PauseCircle className="w-5 h-5" /> : <Clock className="w-5 h-5" />}
              <span>{isPaused ? `PAUSED (${formatCountdown(remainingSeconds)})` : formatCountdown(remainingSeconds)}</span>
            </div>

            <button
              type="button"
              onClick={() => setConfirmCompleteOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-purple-600/25 hover:bg-purple-600/40 border border-purple-400/40 text-purple-200 text-xs font-bold transition-colors"
            >
              <Flag className="w-3.5 h-3.5" />
              Finish Round
            </button>
          </div>
        </div>
      </header>

      {/* Alert Banners */}
      <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 pt-3 space-y-2">
        {networkOffline && (
          <div className="rounded-xl border border-rose-500/50 bg-rose-950/60 px-4 py-2.5 flex items-center gap-2.5 text-xs text-rose-200">
            <WifiOff className="w-4 h-4 text-rose-400 shrink-0" />
            <span>Offline detected. Please verify your network connection.</span>
          </div>
        )}

        {warningLevel === 'warning_5m' && (
          <div className="rounded-xl border border-amber-500/50 bg-amber-500/10 px-4 py-2.5 flex items-center gap-2.5 text-xs text-amber-200">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            <span>Less than 5 minutes remaining in this round.</span>
          </div>
        )}

        {warningLevel === 'critical_1m' && (
          <div className="rounded-xl border border-rose-500/60 bg-rose-500/15 px-4 py-2.5 flex items-center gap-2.5 text-xs font-semibold text-rose-200">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>Final minute warning! This round will lock automatically at 00:00.</span>
          </div>
        )}

        {showTabWarningBanner && (
          <div className="rounded-xl border border-rose-500/60 bg-rose-950/60 px-4 py-2.5 flex items-center justify-between gap-3 text-xs text-rose-200">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
              <span>
                <strong>Malpractice Warning ({tabWarnings}/4):</strong> Leaving this exam window is
                prohibited. Switching tabs again after 4 warnings will automatically finish your
                exam.
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowTabWarningBanner(false)}
              className="text-rose-300 underline text-[11px]"
            >
              Acknowledge
            </button>
          </div>
        )}
      </div>

      {/* Main Question Area */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-5 grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left/Top Question Navigator */}
        <aside className="lg:col-span-3 space-y-4">
          <div className="rounded-2xl border border-slate-800 bg-navy-900/80 p-4 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                Question Palette
              </h2>
              <span className="text-xs text-cyan-400 font-semibold">
                {viewedSet.size}/{payload.questions.length} Viewed
              </span>
            </div>

            <div className="grid grid-cols-5 gap-2">
              {payload.questions.map((q, idx) => {
                const isSelected = idx === currentIdx;
                const isViewed = viewedSet.has(q.question_number);
                const hasSavedAnswer = Boolean((answersByQId[q.id] ?? '').trim());
                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => void selectQuestion(idx)}
                    className={`h-10 rounded-lg font-mono text-xs font-bold border transition-all flex items-center justify-center relative ${
                      isSelected
                        ? 'bg-cyan-500 text-slate-950 border-cyan-300 shadow-lg shadow-cyan-500/25'
                        : isViewed
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40 hover:border-cyan-400'
                          : 'bg-slate-950 text-slate-400 border-slate-800 hover:border-slate-600'
                    }`}
                  >
                    {q.question_number}
                    {hasSavedAnswer && (
                      <span
                        title="Answer saved"
                        className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-emerald-400 border border-slate-950"
                      />
                    )}
                  </button>
                );
              })}
            </div>

            <div className="pt-2 border-t border-slate-800 space-y-1.5 text-[11px] text-slate-400">
              <div className="flex items-center gap-2">
                <span className="w-3 h-3 rounded bg-cyan-500 inline-block" /> Currently Selected
              </div>
              <div className="flex items-center gap-2">
                <span className="w-3 h-3 rounded bg-emerald-500/30 border border-emerald-500/50 inline-block" />{' '}
                Viewed
              </div>
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 inline-block" /> Answer
                Saved
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-navy-900/60 p-4 text-xs text-slate-400 space-y-2">
            <div className="flex items-center gap-2 font-semibold text-slate-200">
              <ShieldCheck className="w-4 h-4 text-cyan-400" /> Confidential Answer Storage
            </div>
            <p className="leading-relaxed">
              Type your predicted output for Question{' '}
              <span className="text-cyan-300 font-bold">
                #{currentQuestion?.question_number ?? '-'}
              </span>{' '}
              below the code. Saved answers are encrypted in transit and visible only to the Admin.
            </p>
          </div>
        </aside>

        {/* Right Code Display Area */}
        <section className="lg:col-span-9 flex flex-col gap-4">
          {payload.questions.length === 0 || !currentQuestion ? (
            <div className="rounded-2xl border border-slate-800 bg-navy-900/70 p-10 text-center space-y-2">
              <Eye className="w-8 h-8 text-slate-500 mx-auto" />
              <p className="text-base font-semibold text-white">No Published Questions Yet</p>
              <p className="text-xs text-slate-400">
                Please wait for the administrator to publish questions for this round.
              </p>
            </div>
          ) : (
            <div className="rounded-2xl border border-slate-800 bg-navy-900/90 p-5 sm:p-6 shadow-2xl space-y-5">
              {/* Question Header */}
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800 pb-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2.5">
                    <span className="px-2.5 py-1 rounded-lg bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 font-mono text-xs font-bold">
                      Question {currentQuestion.question_number} of {payload.questions.length}
                    </span>
                    {viewedSet.has(currentQuestion.question_number) && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400 font-medium">
                        <CheckCircle2 className="w-3.5 h-3.5" /> Viewed
                      </span>
                    )}
                  </div>
                  <h1 className="text-xl font-bold text-white pt-1">{currentQuestion.title}</h1>
                  {currentQuestion.description && (
                    <p className="text-sm text-slate-300 whitespace-pre-wrap">
                      {currentQuestion.description}
                    </p>
                  )}
                </div>

                {/* Comfortable Font Sizing Controls */}
                <div className="flex items-center gap-2 bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5">
                  <span className="text-[11px] text-slate-400 mr-1">Code Size</span>
                  <button
                    type="button"
                    onClick={() => setFontSize((s) => Math.max(12, s - 2))}
                    aria-label="Decrease font size"
                    className="p-1 rounded-md hover:bg-slate-800 text-slate-300"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="font-mono text-xs text-cyan-300 w-8 text-center">
                    {fontSize}px
                  </span>
                  <button
                    type="button"
                    onClick={() => setFontSize((s) => Math.min(24, s + 2))}
                    aria-label="Increase font size"
                    className="p-1 rounded-md hover:bg-slate-800 text-slate-300"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Editable Code Editor + Run Code Toolbar */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] font-mono uppercase tracking-wider text-cyan-400 font-bold">
                      {activeLanguage.toUpperCase()} Code Editor (Editable)
                    </span>
                    <select
                      aria-label="Select programming language"
                      value={activeLanguage}
                      onChange={(e) =>
                        setLanguageByQId((prev) => ({
                          ...prev,
                          [currentQuestion.id]: e.target.value as SupportedCodeLanguage
                        }))
                      }
                      className="rounded-lg bg-slate-950 border border-slate-700 px-2 py-1 text-[11px] font-mono text-slate-200 focus:border-cyan-400 focus:outline-none"
                    >
                      <option value="c">C</option>
                      <option value="java">Java</option>
                      <option value="python">Python</option>
                    </select>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowStdinBox((v) => !v)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-950 hover:border-slate-500 text-xs font-medium text-slate-300"
                    >
                      {showStdinBox ? 'Hide Input' : 'Custom Input (stdin)'}
                    </button>
                    <button
                      type="button"
                      onClick={handleResetCode}
                      disabled={editedCodeByQId[currentQuestion.id] === undefined}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-950 hover:border-slate-500 text-xs font-medium text-slate-300 disabled:opacity-40"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Reset Code
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRunCode()}
                      disabled={runningCode}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-gradient-to-r from-cyan-500 to-emerald-500 hover:from-cyan-400 hover:to-emerald-400 text-slate-950 font-bold text-xs shadow-md shadow-cyan-500/20 disabled:opacity-60"
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      {runningCode ? 'Running...' : 'Run Code'}
                    </button>
                  </div>
                </div>

                <CCodeViewer
                  code={activeCode}
                  language={activeLanguage}
                  fontSize={fontSize}
                  height="360px"
                  readOnly={false}
                  onChange={(val) =>
                    setEditedCodeByQId((prev) => ({ ...prev, [currentQuestion.id]: val }))
                  }
                />

                {showStdinBox && (
                  <div className="rounded-xl border border-slate-800 bg-slate-950 p-3 space-y-1.5">
                    <label
                      htmlFor="custom-stdin-input"
                      className="block text-[11px] font-bold uppercase tracking-wider text-slate-400"
                    >
                      Program Input (stdin)
                    </label>
                    <textarea
                      id="custom-stdin-input"
                      rows={2}
                      spellCheck={false}
                      value={activeStdin}
                      onChange={(e) =>
                        setCustomStdinByQId((prev) => ({
                          ...prev,
                          [currentQuestion.id]: e.target.value
                        }))
                      }
                      placeholder="Enter standard input values if your program uses scanf / input() / Scanner..."
                      className="w-full rounded-lg bg-[#070d1a] border border-slate-700 p-2 font-mono text-xs text-slate-200 focus:border-cyan-400 focus:outline-none"
                    />
                  </div>
                )}

                {/* Executed Output Terminal */}
                {(runningCode || activeExecResult || execError) && (
                  <div
                    data-testid="execution-output-panel"
                    className="rounded-xl border border-slate-700 bg-[#060b16] p-4 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-bold">
                        <Terminal className="w-4 h-4 text-cyan-400" />
                        <span className="text-white">Executed Output</span>
                        {activeExecResult && (
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              activeExecResult.success
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                : 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                            }`}
                          >
                            {activeExecResult.success ? 'Success' : `Exit ${activeExecResult.exitCode}`} •{' '}
                            {activeExecResult.durationMs}ms ({activeExecResult.runner})
                          </span>
                        )}
                      </div>

                      {activeExecResult && activeExecResult.stdout !== '' && (
                        <button
                          type="button"
                          onClick={handleUseExecutedOutput}
                          className="px-2.5 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-200 text-[11px] font-semibold"
                        >
                          Use Output as Answer
                        </button>
                      )}
                    </div>

                    {runningCode ? (
                      <p className="text-xs font-mono text-cyan-300 animate-pulse">
                        Compiling &amp; executing {activeLanguage.toUpperCase()} program...
                      </p>
                    ) : execError ? (
                      <pre className="rounded-lg bg-rose-950/60 border border-rose-500/40 p-3 font-mono text-xs text-rose-200 whitespace-pre-wrap">
                        {execError}
                      </pre>
                    ) : activeExecResult ? (
                      <div className="space-y-2">
                        <pre className="rounded-lg bg-slate-950 border border-slate-800 p-3 font-mono text-sm text-emerald-300 whitespace-pre-wrap break-words min-h-[40px]">
                          {activeExecResult.stdout || '(no standard output)'}
                        </pre>
                        {activeExecResult.stderr && (
                          <pre className="rounded-lg bg-rose-950/50 border border-rose-500/30 p-3 font-mono text-xs text-rose-200 whitespace-pre-wrap break-words">
                            {activeExecResult.stderr}
                          </pre>
                        )}
                      </div>
                    ) : null}
                  </div>
                )}
              </div>

              {/* Confidential Text Answer Submission Box */}
              <div className="rounded-xl border border-cyan-500/30 bg-slate-950/90 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="participant-answer-input"
                    className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-cyan-300"
                  >
                    <Lock className="w-3.5 h-3.5 text-cyan-400" />
                    Your Predicted Output (Confidential — Admin Only)
                  </label>
                  <div className="text-[11px] font-mono">
                    {savingAnswer ? (
                      <span className="text-amber-300">Saving securely...</span>
                    ) : dirtyQIds.has(currentQuestion.id) ? (
                      <span className="text-amber-300">Unsaved changes</span>
                    ) : savedAtByQId[currentQuestion.id] ? (
                      <span className="text-emerald-400">
                        Saved securely at{' '}
                        {new Date(savedAtByQId[currentQuestion.id]).toLocaleTimeString()}
                      </span>
                    ) : (
                      <span className="text-slate-500">Not submitted yet</span>
                    )}
                  </div>
                </div>

                {/* Test Case Inputs + Confidential Text Answer Submission */}
                {currentQuestion.test_cases && currentQuestion.test_cases.length > 1 ? (
                  <div className="space-y-3">
                    {currentQuestion.test_cases.map((tc) => {
                      const caseKey = String(tc.case_number);
                      const val =
                        testCaseAnswersByQId[currentQuestion.id]?.[caseKey] ??
                        (tc.case_number === 1 ? answersByQId[currentQuestion.id] ?? '' : '');
                      return (
                        <div
                          key={tc.id}
                          className="rounded-xl border border-slate-800 bg-[#070d1a] p-3.5 space-y-2"
                        >
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-bold text-cyan-300">
                              Test Case #{tc.case_number}
                            </span>
                            {tc.is_hidden ? (
                              <span className="text-[11px] text-amber-300 font-semibold">
                                Hidden Input
                              </span>
                            ) : tc.input_data ? (
                              <span className="text-[11px] text-slate-400">Sample Input Provided</span>
                            ) : null}
                          </div>
                          {!tc.is_hidden && tc.input_data && (
                            <pre className="rounded-lg bg-slate-900 border border-slate-800 px-3 py-2 font-mono text-xs text-slate-200 whitespace-pre-wrap">
                              {`Input:\n${tc.input_data}`}
                            </pre>
                          )}
                          <textarea
                            rows={2}
                            spellCheck={false}
                            value={val}
                            onChange={(e) => {
                              const nextText = e.target.value;
                              const qId = currentQuestion.id;
                              setTestCaseAnswersByQId((prev) => ({
                                ...prev,
                                [qId]: { ...(prev[qId] ?? {}), [caseKey]: nextText }
                              }));
                              if (tc.case_number === 1) {
                                setAnswersByQId((prev) => ({ ...prev, [qId]: nextText }));
                              }
                              setDirtyQIds((prev) => new Set([...prev, qId]));
                            }}
                            placeholder={`Predicted output for Test Case #${tc.case_number}...`}
                            className="w-full rounded-lg bg-slate-950 border border-slate-700 focus:border-cyan-400 focus:outline-none p-2.5 font-mono text-sm text-cyan-100 placeholder-slate-500"
                          />
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <>
                    {currentQuestion.test_cases?.[0] &&
                      (currentQuestion.test_cases[0].is_hidden ||
                        currentQuestion.test_cases[0].input_data) && (
                        <div className="rounded-lg bg-slate-900 border border-slate-800 px-3 py-2 text-xs font-mono text-slate-200">
                          <span className="text-cyan-400 font-bold block mb-1">
                            Test Case #1 Input:
                          </span>
                          <pre className="whitespace-pre-wrap">
                            {currentQuestion.test_cases[0].is_hidden
                              ? '(Hidden input)'
                              : currentQuestion.test_cases[0].input_data}
                          </pre>
                        </div>
                      )}
                    <textarea
                      id="participant-answer-input"
                      rows={4}
                      spellCheck={false}
                      value={answersByQId[currentQuestion.id] ?? ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        const qId = currentQuestion.id;
                        setAnswersByQId((prev) => ({ ...prev, [qId]: val }));
                        setTestCaseAnswersByQId((prev) => ({
                          ...prev,
                          [qId]: { ...(prev[qId] ?? {}), '1': val }
                        }));
                        setDirtyQIds((prev) => new Set([...prev, qId]));
                      }}
                      onBlur={() => {
                        if (dirtyQIds.has(currentQuestion.id)) {
                          void persistCurrentAnswer(
                            currentQuestion.id,
                            answersByQId[currentQuestion.id] ?? '',
                            false
                          );
                        }
                      }}
                      placeholder="Type your exact predicted output here (whitespace and line breaks are preserved)..."
                      className="w-full rounded-xl bg-[#070d1a] border border-slate-700 focus:border-cyan-400 focus:ring-1 focus:ring-cyan-400 focus:outline-none p-3.5 font-mono text-sm text-cyan-100 placeholder-slate-500"
                    />
                  </>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="text-[11px] text-slate-400 flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-slate-500" />
                    Stored in confidential admin-only database storage.
                  </span>
                  <button
                    type="button"
                    disabled={savingAnswer}
                    onClick={() =>
                      void persistCurrentAnswer(
                        currentQuestion.id,
                        answersByQId[currentQuestion.id] ?? '',
                        true
                      )
                    }
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs transition-colors disabled:opacity-60"
                  >
                    <Save className="w-3.5 h-3.5" />
                    {savingAnswer ? 'Saving...' : 'Save Answer'}
                  </button>
                </div>
              </div>

              {/* Previous / Next Navigation */}
              <div className="flex items-center justify-between pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => void selectQuestion(Math.max(0, currentIdx - 1))}
                  disabled={currentIdx === 0}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-sm font-semibold disabled:opacity-40 transition-colors"
                >
                  <ChevronLeft className="w-4 h-4" />
                  Previous Question
                </button>

                <span className="text-xs font-mono text-slate-400">
                  {currentIdx + 1} / {payload.questions.length}
                </span>

                <button
                  type="button"
                  onClick={() =>
                    void selectQuestion(Math.min(payload.questions.length - 1, currentIdx + 1))
                  }
                  disabled={currentIdx >= payload.questions.length - 1}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-sm font-bold disabled:opacity-40 transition-colors"
                >
                  Next Question
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </section>
      </main>

      <ConfirmDialog
        open={confirmCompleteOpen}
        title={`Complete Round ${roundNumber}?`}
        description="Once you finish this round, you will no longer be able to view or edit its questions unless an administrator resets or re-authorizes your round. Ensure all your predicted outputs are saved."
        confirmLabel="Yes, Complete Round"
        variant="warning"
        loading={completing}
        onConfirm={() => void handleFinishRound()}
        onCancel={() => setConfirmCompleteOpen(false)}
      />
    </div>
  );
};
