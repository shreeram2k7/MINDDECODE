import React, { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  Award,
  BookOpen,
  CheckCircle2,
  Clock,
  Eye,
  FileText,
  Layers,
  Lock,
  LogOut,
  MonitorCheck,
  Play,
  RefreshCw,
  Send,
  ShieldAlert
} from 'lucide-react';
import { BrandLogo } from '../../components/BrandLogo';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../components/ToastProvider';
import { getSupabaseClient, isSupabaseConfigured } from '../../lib/supabase';
import {
  fetchParticipantPortalState,
  requestNextRoundApproval,
  sendParticipantHeartbeat,
  startParticipantRound
} from '../../services/participantService';
import type { ParticipantPortalState, ParticipantRoundState, RoundNumber } from '../../types/database';
import { formatCountdown } from '../../utils/timer';

export const ParticipantHomePage: React.FC = () => {
  const { participantSession, logoutAsParticipant } = useAuth();
  const { notify } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const navState = (location.state as {
    justFinishedRound?: number;
    finishedExpired?: boolean;
    finishedEvaluation?: {
      evaluated?: boolean;
      correct_count?: number;
      total_questions?: number;
      marks_obtained?: number;
      max_marks?: number;
    } | null;
  } | null) ?? null;

  const [portalState, setPortalState] = useState<ParticipantPortalState | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [startingRound, setStartingRound] = useState<number | null>(null);
  const [requestingRound, setRequestingRound] = useState<number | null>(null);
  const [showKioskTips, setShowKioskTips] = useState(false);

  const loadPortal = useCallback(async () => {
    if (!participantSession) return;
    try {
      setErrorMsg(null);
      const state = await fetchParticipantPortalState(participantSession);
      setPortalState(state);
    } catch (err) {
      const msg = (err as Error).message;
      setErrorMsg(msg);
      if (msg.toLowerCase().includes('session') || msg.toLowerCase().includes('disqualified')) {
        await logoutAsParticipant();
        navigate('/login', { replace: true });
      }
    } finally {
      setLoading(false);
    }
  }, [participantSession, logoutAsParticipant, navigate]);

  useEffect(() => {
    void loadPortal();
  }, [loadPortal]);

  // Heartbeat, Supabase Realtime & BroadcastChannel sync for instant marks/round updates
  useEffect(() => {
    if (!participantSession || !isSupabaseConfigured) return;

    const heartbeatId = setInterval(() => {
      void sendParticipantHeartbeat(participantSession, null, null, 'online_active').catch(() => { });
    }, 20000);

    const supabase = getSupabaseClient();
    const channel = supabase
      .channel(`participant-home-${participantSession.participant.id}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'rounds' },
        () => void loadPortal()
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'round_permissions',
          filter: `participant_id=eq.${participantSession.participant.id}`
        },
        () => void loadPortal()
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'participant_round_progress',
          filter: `participant_id=eq.${participantSession.participant.id}`
        },
        () => void loadPortal()
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'participant_round_results',
          filter: `participant_id=eq.${participantSession.participant.id}`
        },
        () => void loadPortal()
      )
      .subscribe();

    const broadcastChannel = supabase
      .channel('competition-updates')
      .on('broadcast', { event: 'round_control_updated' }, () => void loadPortal())
      .on('broadcast', { event: 'questions_updated' }, () => void loadPortal())
      .on('broadcast', { event: 'results_updated' }, (msg) => {
        const targetPid = msg.payload?.participant_id as string | undefined;
        if (!targetPid || targetPid === participantSession.participant.id) {
          void loadPortal();
        }
      })
      .subscribe();

    let localBc: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        localBc = new BroadcastChannel('mind_decode_competition');
        localBc.onmessage = (ev: MessageEvent<{ event?: string; payload?: Record<string, unknown> }>) => {
          const evt = ev.data?.event;
          if (evt === 'results_updated' || evt === 'round_control_updated' || evt === 'questions_updated') {
            const targetPid = ev.data?.payload?.participant_id as string | undefined;
            if (!targetPid || targetPid === participantSession.participant.id) {
              void loadPortal();
            }
          }
        };
      } catch {
        localBc = null;
      }
    }

    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void loadPortal();
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);

    return () => {
      clearInterval(heartbeatId);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      localBc?.close();
      void supabase.removeChannel(channel);
      void supabase.removeChannel(broadcastChannel);
    };
  }, [participantSession, loadPortal]);

  // Auto-poll every 4s while any finished round is awaiting evaluated marks
  useEffect(() => {
    if (!participantSession || !portalState) return;
    const hasPendingMarks = (portalState.rounds ?? []).some(
      (r) =>
        (r.progress_status === 'completed' || r.progress_status === 'expired' || r.ui_status === 'Completed') &&
        !r.result
    );
    if (!hasPendingMarks) return;

    const id = setInterval(() => {
      void loadPortal();
    }, 4000);
    return () => clearInterval(id);
  }, [participantSession, portalState, loadPortal]);

  const handleOpenRound = async (round: ParticipantRoundState) => {
    if (!participantSession) return;
    if (round.ui_status === 'In Progress') {
      navigate(`/round/${round.round_number}`);
      return;
    }

    setStartingRound(round.round_number);
    try {
      await startParticipantRound(participantSession, round.round_number as RoundNumber);
      notify('success', `Round ${round.round_number} Started`, 'Your countdown timer has started.');
      navigate(`/round/${round.round_number}`);
    } catch (err) {
      notify('error', 'Cannot Start Round', (err as Error).message);
      void loadPortal();
    } finally {
      setStartingRound(null);
    }
  };

  const handleRequestApproval = async (roundNumber: RoundNumber) => {
    if (!participantSession) return;
    setRequestingRound(roundNumber);
    try {
      await requestNextRoundApproval(participantSession, roundNumber);
      notify(
        'info',
        'Approval Requested',
        `Administrator has been notified of your Round ${roundNumber} request.`
      );
    } catch (err) {
      notify('error', 'Request Failed', (err as Error).message);
    } finally {
      setRequestingRound(null);
    }
  };

  const handleLogout = async () => {
    await logoutAsParticipant();
    notify('info', 'Logged Out', 'Your participant session has ended.');
    navigate('/login', { replace: true });
  };

  const statusBadge = (round: ParticipantRoundState) => {
    switch (round.ui_status) {
      case 'Available':
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
            <CheckCircle2 className="w-3.5 h-3.5" /> Available
          </span>
        );
      case 'In Progress':
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 animate-pulse">
            <Clock className="w-3.5 h-3.5" /> In Progress
          </span>
        );
      case 'Completed':
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-purple-500/15 text-purple-300 border border-purple-500/30">
            <CheckCircle2 className="w-3.5 h-3.5" /> Completed
          </span>
        );
      case 'Waiting for Admin Approval':
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
            <Clock className="w-3.5 h-3.5" /> Waiting for Admin Approval
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-slate-800 text-slate-400 border border-slate-700">
            <Lock className="w-3.5 h-3.5" /> Locked
          </span>
        );
    }
  };

  if (!participantSession) return null;

  return (
    <div className="min-h-screen bg-navy-950 text-slate-100">
      <header className="border-b border-slate-800/80 bg-navy-900/80 backdrop-blur-md sticky top-0 z-20">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-4">
          <BrandLogo variant="dark" size="sm" />

          <div className="flex items-center gap-3 sm:gap-4">
            <div className="text-right">
              <p className="text-sm font-bold text-white leading-tight">
                {participantSession.participant.full_name}
              </p>
              <p className="text-xs font-mono text-cyan-400">
                {participantSession.participant.register_number}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadPortal()}
              title="Refresh round availability"
              className="p-2 rounded-lg border border-slate-700 text-slate-300 hover:text-white hover:border-cyan-500/50 transition-colors"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-rose-600/20 hover:text-rose-300 border border-slate-700 hover:border-rose-500/40 text-xs font-semibold transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              Logout
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-8">
        {/* Welcome banner */}
        <section className="rounded-2xl border border-cyan-500/20 bg-gradient-to-r from-navy-900 via-navy-900 to-navy-800 p-6 sm:p-8 shadow-xl">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.2em] text-cyan-400">
                Participant Workspace
              </p>
              <h1 className="text-2xl sm:text-3xl font-extrabold text-white mt-1">
                Welcome, {participantSession.participant.full_name}
              </h1>
              <p className="text-sm text-slate-300 mt-1">
                Register Number:{' '}
                <span className="font-mono font-semibold text-cyan-300">
                  {participantSession.participant.register_number}
                </span>
                {participantSession.participant.college_name && (
                  <>
                    {' '}• College:{' '}
                    <span className="font-semibold text-slate-100">
                      {participantSession.participant.college_name}
                    </span>
                  </>
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5 self-start">
              <button
                type="button"
                onClick={() => setShowKioskTips((v) => !v)}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-slate-700 bg-slate-900/70 hover:border-cyan-500/50 text-xs font-medium text-slate-300"
              >
                <MonitorCheck className="w-4 h-4 text-cyan-400" />
                {showKioskTips ? 'Hide Lab Kiosk Guide' : 'Lab Kiosk-Mode Guide'}
              </button>
            </div>
          </div>

          {showKioskTips && (
            <div className="mt-5 rounded-xl border border-slate-700/80 bg-slate-950/70 p-4 text-xs text-slate-300 space-y-1.5">
              <p className="font-semibold text-cyan-300">
                Optional Supervised Lab Kiosk-Mode Instructions (Proctors / Lab Admins):
              </p>
              <p>
                • A standard browser tab cannot prevent OS-level task switching. For strict proctoring,
                launch Windows Assigned Access or Chrome Kiosk Mode:{' '}
                <code className="text-cyan-200">
                  chrome.exe --kiosk --disable-pinch --overscroll-history-navigation=0 &lt;URL&gt;
                </code>
              </p>
              <p>
                • Disable external compilers/IDEs and AI tools on lab machines during the
                competition.
              </p>
            </div>
          )}
        </section>

        {/* Instructions */}
        <section className="rounded-2xl border border-slate-800 bg-navy-900/60 p-6">
          <div className="flex items-center gap-2 text-sm font-bold text-white mb-4">
            <BookOpen className="w-4 h-4 text-cyan-400" />
            Competition Instructions
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs text-slate-300">
            <div className="rounded-xl bg-slate-950/70 border border-slate-800 p-4 space-y-1.5">
              <div className="flex items-center gap-2 font-semibold text-cyan-300">
                <FileText className="w-4 h-4" /> Code Prediction
              </div>
              <p className="leading-relaxed text-slate-400">
                Study and run each C, Java, and Python program in the interactive code editor, then
                save your output in the confidential answer box below the code.
              </p>
            </div>
            <div className="rounded-xl bg-slate-950/70 border border-slate-800 p-4 space-y-1.5">
              <div className="flex items-center gap-2 font-semibold text-purple-300">
                <Clock className="w-4 h-4" /> Server-Controlled Timers
              </div>
              <p className="leading-relaxed text-slate-400">
                Timers run on the server from the moment you start a round and persist across page
                refreshes. Each round automatically locks when time reaches 00:00.
              </p>
            </div>
            <div className="rounded-xl bg-slate-950/70 border border-slate-800 p-4 space-y-1.5">
              <div className="flex items-center gap-2 font-semibold text-amber-300">
                <ShieldAlert className="w-4 h-4" /> Fair-Play Monitoring
              </div>
              <p className="leading-relaxed text-slate-400">
                Switching browser tabs or leaving the exam window is monitored. You receive 4
                warnings; switching again on the 5th time automatically finishes and locks the
                round. Rounds 2 &amp; 3 require admin approval.
              </p>
            </div>
          </div>
        </section>

        {errorMsg && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 flex items-center gap-3 text-sm text-rose-200">
            <AlertCircle className="w-5 h-5 text-rose-400 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Three Round Cards */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-bold text-white flex items-center gap-2">
              <Layers className="w-5 h-5 text-cyan-400" />
              Competition Rounds
            </h2>
            <span className="text-xs text-slate-400">
              Admin authorization controls round progression
            </span>
          </div>

          {loading ? (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {[1, 2, 3].map((n) => (
                <div
                  key={n}
                  className="h-64 rounded-2xl border border-slate-800 bg-navy-900/60 animate-pulse"
                />
              ))}
            </div>
          ) : (() => {
            const roundsList = portalState?.rounds ?? [];
            const getResolvedResult = (round: ParticipantRoundState) => {
              const isFinished =
                round.progress_status === 'completed' ||
                round.progress_status === 'expired' ||
                round.ui_status === 'Completed';
              if (!isFinished) return null;
              if (round.result) return round.result;
              if (
                navState?.justFinishedRound === round.round_number &&
                navState.finishedEvaluation?.evaluated
              ) {
                const obtained = navState.finishedEvaluation.marks_obtained ?? 0;
                const max = navState.finishedEvaluation.max_marks ?? 100;
                return {
                  marks_obtained: obtained,
                  max_marks: max,
                  percentage: max > 0 ? Math.round((obtained / max) * 10000) / 100 : 0,
                  remarks: `Correct: ${navState.finishedEvaluation.correct_count ?? 0} / ${navState.finishedEvaluation.total_questions ?? 0}`,
                  evaluated_at: new Date().toISOString()
                };
              }
              try {
                const raw = sessionStorage.getItem(
                  `mind_decode_round_eval_${participantSession.participant.id}_${round.round_number}`
                );
                if (raw) {
                  return JSON.parse(raw) as ParticipantRoundState['result'];
                }
              } catch {
                // ignore storage errors
              }
              return null;
            };

            const isRoundFinished = (r: ParticipantRoundState) =>
              r.progress_status === 'completed' ||
              r.progress_status === 'expired' ||
              r.ui_status === 'Completed';

            const anyRoundFinished =
              roundsList.some(isRoundFinished) || Boolean(navState?.justFinishedRound);

            const evaluatedRounds = roundsList
              .map((r) => ({ round: r, result: getResolvedResult(r) }))
              .filter(
                (entry): entry is { round: ParticipantRoundState; result: NonNullable<ParticipantRoundState['result']> } =>
                  Boolean(entry.result)
              );

            const totalObtained = evaluatedRounds.reduce(
              (sum, e) => sum + Number(e.result.marks_obtained || 0),
              0
            );
            const totalMax = evaluatedRounds.reduce(
              (sum, e) => sum + Number(e.result.max_marks || 0),
              0
            );

            return (
              <div className="space-y-6">
                {anyRoundFinished && roundsList.length > 0 && (
                  <div
                    data-testid="all-rounds-results-panel"
                    className="rounded-2xl border border-cyan-500/35 bg-gradient-to-br from-navy-900 via-slate-950/90 to-emerald-950/40 p-5 sm:p-6 space-y-4 shadow-xl shadow-black/30"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-cyan-500/20 border border-cyan-400/40 flex items-center justify-center text-cyan-300 shrink-0">
                          <Award className="w-5 h-5" />
                        </div>
                        <div>
                          <h3 className="text-base sm:text-lg font-extrabold text-white">
                            Your Marks
                            {navState?.justFinishedRound ? ` — Round ${navState.justFinishedRound} Finished` : ''}
                          </h3>
                          {evaluatedRounds.length > 0 && (
                            <p
                              data-testid="participant-score-summary"
                              className="text-sm font-bold text-emerald-300"
                            >
                              Total: {Number(totalObtained.toFixed(2))} / {Number(totalMax.toFixed(2))} Marks
                            </p>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => void loadPortal()}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 hover:border-cyan-400/50 px-3 py-2 text-xs font-semibold text-slate-200 transition-colors"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Refresh
                      </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                      {roundsList.map((r) => {
                        const finished = isRoundFinished(r);
                        const res = getResolvedResult(r);
                        const isJustFinished = navState?.justFinishedRound === r.round_number;

                        return (
                          <div
                            key={`scorecard-${r.round_id}`}
                            data-testid={`round-scorecard-${r.round_number}`}
                            className={`rounded-xl border p-4 space-y-1.5 ${
                              res
                                ? 'border-emerald-500/40 bg-emerald-950/35'
                                : finished
                                  ? 'border-purple-500/35 bg-purple-950/25'
                                  : 'border-slate-800 bg-slate-950/60'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-bold uppercase tracking-wider text-cyan-300">
                                Round {r.round_number}
                              </span>
                              {isJustFinished && (
                                <span className="px-2 py-0.5 rounded-full bg-cyan-500/20 border border-cyan-400/40 text-[10px] font-bold text-cyan-200">
                                  Just Finished
                                </span>
                              )}
                            </div>

                            {res ? (
                              <p className="text-2xl font-extrabold text-white">
                                {res.marks_obtained} / {res.max_marks}{' '}
                                <span className="text-xs font-semibold text-slate-300">
                                  Marks
                                </span>
                              </p>
                            ) : finished ? (
                              <p className="text-sm font-bold text-purple-200">
                                Marks Pending
                              </p>
                            ) : (
                              <p className="text-sm font-semibold text-slate-400">
                                {r.ui_status}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                  {roundsList.map((round) => {
                    const canStart = round.ui_status === 'Available';
                    const canResume = round.ui_status === 'In Progress';
                    const waitingApproval = round.ui_status === 'Waiting for Admin Approval';
                    const resolvedResult = getResolvedResult(round);

                    return (
                      <div
                        key={round.round_id}
                        className={`rounded-2xl border p-6 flex flex-col justify-between transition-all ${canStart || canResume
                          ? 'border-cyan-500/40 bg-navy-900 shadow-lg shadow-cyan-500/5'
                          : resolvedResult
                            ? 'border-emerald-500/35 bg-navy-900/80 shadow-lg shadow-emerald-500/5'
                            : 'border-slate-800 bg-navy-900/50'
                          }`}
                      >
                        <div className="space-y-4">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <span className="text-[11px] font-bold uppercase tracking-widest text-cyan-400">
                                {round.difficulty}
                              </span>
                              <h3 className="text-lg font-extrabold text-white mt-0.5">{round.name}</h3>
                            </div>
                          </div>

                          <div>{statusBadge(round)}</div>

                          <div className="grid grid-cols-2 gap-3 pt-2">
                            <div className="rounded-xl bg-slate-950/70 border border-slate-800/90 p-3">
                              <p className="text-[11px] text-slate-400">Questions</p>
                              <p className="text-base font-bold text-white mt-0.5">
                                {round.required_question_count} Questions
                              </p>
                              <p className="text-[11px] text-slate-500">
                                {round.published_question_count} published
                              </p>
                            </div>
                            <div className="rounded-xl bg-slate-950/70 border border-slate-800/90 p-3">
                              <p className="text-[11px] text-slate-400">Duration</p>
                              <p className="text-base font-bold text-white mt-0.5">
                                {round.duration_minutes} Minutes
                              </p>
                              <p className="text-[11px] text-cyan-400 font-mono">
                                {canResume
                                  ? `${formatCountdown(round.remaining_seconds)} left`
                                  : round.progress_status === 'expired'
                                    ? 'Time Expired'
                                    : 'Server Timed'}
                              </p>
                            </div>
                          </div>

                          {resolvedResult && (
                            <div
                              data-testid={`round-result-card-${round.round_number}`}
                              className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3.5 space-y-1"
                            >
                              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-emerald-300">
                                <Award className="w-3.5 h-3.5" />
                                Round {round.round_number} Marks
                              </span>
                              <p className="text-lg font-extrabold text-white">
                                {resolvedResult.marks_obtained} / {resolvedResult.max_marks} Marks
                              </p>
                            </div>
                          )}
                        </div>

                        <div className="mt-6 pt-4 border-t border-slate-800/80">
                          {canStart && (
                            <button
                              type="button"
                              onClick={() => void handleOpenRound(round)}
                              disabled={startingRound === round.round_number}
                              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-slate-950 font-bold text-sm py-3 px-4 transition-all disabled:opacity-60"
                            >
                              <Play className="w-4 h-4 fill-current" />
                              {startingRound === round.round_number
                                ? 'Starting Round...'
                                : `Start Round ${round.round_number}`}
                            </button>
                          )}

                          {canResume && (
                            <button
                              type="button"
                              onClick={() => void handleOpenRound(round)}
                              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/50 text-cyan-200 font-bold text-sm py-3 px-4 transition-all"
                            >
                              <Eye className="w-4 h-4" />
                              Resume Viewing Questions
                            </button>
                          )}

                          {waitingApproval && (
                            <button
                              type="button"
                              onClick={() =>
                                void handleRequestApproval(round.round_number as RoundNumber)
                              }
                              disabled={requestingRound === round.round_number}
                              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 font-semibold text-xs py-3 px-4 transition-all disabled:opacity-60"
                            >
                              <Send className="w-3.5 h-3.5" />
                              {requestingRound === round.round_number
                                ? 'Notifying Admin...'
                                : 'Notify Admin for Round Approval'}
                            </button>
                          )}

                          {round.ui_status === 'Completed' && (
                            <div
                              className={`w-full text-center text-xs font-semibold py-2.5 rounded-xl border ${resolvedResult
                                ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/25'
                                : 'text-purple-300 bg-purple-500/10 border-purple-500/20'
                                }`}
                            >
                              {resolvedResult
                                ? `Score Published: ${resolvedResult.marks_obtained} / ${resolvedResult.max_marks} Marks`
                                : 'Round Completed — Submitted Answers Under Evaluation'}
                            </div>
                          )}

                          {round.ui_status === 'Locked' && (
                            <div
                              className={`w-full text-center text-xs font-medium py-2.5 rounded-xl border ${resolvedResult
                                ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/25'
                                : 'text-slate-400 bg-slate-950/60 border-slate-800'
                                }`}
                            >
                              {resolvedResult
                                ? `Time Expired — Score: ${resolvedResult.marks_obtained} / ${resolvedResult.max_marks} Marks`
                                : round.progress_status === 'expired'
                                  ? 'Time Expired — Round Locked'
                                  : round.published_question_count === 0
                                    ? 'Questions Not Published Yet'
                                    : 'Locked by Administrator'}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}
        </section>
      </main>
    </div>
  );
};
