import { getSupabaseClient, formatSupabaseError } from '../lib/supabase';
import type {
  ParticipantOwnAnswer,
  ParticipantPortalState,
  ParticipantSession,
  RoundNumber,
  RoundQuestionsPayload
} from '../types/database';

const SESSION_STORAGE_KEY = 'mind_decode_participant_session';

export function saveParticipantSessionLocally(session: ParticipantSession): void {
  const serialized = JSON.stringify(session);
  try {
    sessionStorage.setItem(SESSION_STORAGE_KEY, serialized);
    localStorage.setItem(SESSION_STORAGE_KEY, serialized);
  } catch {
    // Storage quota fallback ignored
  }
}

export function loadParticipantSessionLocally(): ParticipantSession | null {
  try {
    const raw =
      sessionStorage.getItem(SESSION_STORAGE_KEY) || localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ParticipantSession;
    if (!parsed?.participant?.id || !parsed?.session_token) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearParticipantSessionLocally(): void {
  try {
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
    localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export async function loginParticipant(
  fullName: string,
  registerNumber: string,
  collegeName = ''
): Promise<ParticipantSession> {
  const supabase = getSupabaseClient();
  const cleanName = fullName.trim();
  const cleanReg = registerNumber.trim().toUpperCase();
  const cleanCollege = collegeName.trim();
  const existing = loadParticipantSessionLocally();
  const existingToken =
    existing?.participant?.register_number?.toUpperCase() === cleanReg
      ? existing.session_token
      : null;

  let { data, error } = await supabase.rpc('participant_login', {
    p_full_name: cleanName,
    p_register_number: cleanReg,
    p_college_name: cleanCollege,
    p_existing_token: existingToken
  });

  // Fallback gracefully if migration 011 has not been executed on the database yet
  if (
    error &&
    (error.code === 'PGRST202' ||
      error.message?.includes('Could not find the function') ||
      error.message?.includes('p_college_name'))
  ) {
    const legacy = await supabase.rpc('participant_login', {
      p_full_name: cleanName,
      p_register_number: cleanReg,
      p_existing_token: existingToken
    });
    data = legacy.data;
    error = legacy.error;
  }

  if (error) {
    throw new Error(formatSupabaseError(error, 'Failed to log in participant.'));
  }

  const rawSession = data as ParticipantSession;
  const session: ParticipantSession = {
    ...rawSession,
    participant: {
      ...rawSession.participant,
      college_name: rawSession.participant.college_name || cleanCollege || undefined
    }
  };
  saveParticipantSessionLocally(session);
  return session;
}

export async function restoreParticipantSession(): Promise<ParticipantSession | null> {
  const stored = loadParticipantSessionLocally();
  if (!stored) return null;

  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('participant_restore_session', {
    p_participant_id: stored.participant.id,
    p_session_token: stored.session_token
  });

  if (error) {
    clearParticipantSessionLocally();
    throw new Error(formatSupabaseError(error, 'Session expired. Please log in again.'));
  }

  const rawRestored = data as ParticipantSession;
  const restored: ParticipantSession = {
    ...rawRestored,
    participant: {
      ...rawRestored.participant,
      college_name: rawRestored.participant.college_name || stored.participant.college_name
    }
  };
  saveParticipantSessionLocally(restored);
  return restored;
}

export async function logoutParticipant(session: ParticipantSession): Promise<void> {
  const supabase = getSupabaseClient();
  try {
    await supabase.rpc('participant_logout', {
      p_participant_id: session.participant.id,
      p_session_token: session.session_token
    });
  } finally {
    clearParticipantSessionLocally();
  }
}

export async function fetchParticipantPortalState(
  session: ParticipantSession
): Promise<ParticipantPortalState> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('get_participant_portal_state', {
    p_participant_id: session.participant.id,
    p_session_token: session.session_token
  });

  if (error) {
    throw new Error(formatSupabaseError(error, 'Unable to load competition rounds.'));
  }

  return data as ParticipantPortalState;
}

export async function startParticipantRound(
  session: ParticipantSession,
  roundNumber: RoundNumber
): Promise<{
  round_number: RoundNumber;
  started_at: string;
  server_deadline: string;
  is_paused: boolean;
  remaining_seconds: number;
  server_now: string;
}> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('start_participant_round', {
    p_participant_id: session.participant.id,
    p_session_token: session.session_token,
    p_round_number: roundNumber
  });

  if (error) {
    throw new Error(formatSupabaseError(error, `Unable to start Round ${roundNumber}.`));
  }

  return data as {
    round_number: RoundNumber;
    started_at: string;
    server_deadline: string;
    is_paused: boolean;
    remaining_seconds: number;
    server_now: string;
  };
}

export async function fetchPublishedRoundQuestions(
  session: ParticipantSession,
  roundNumber: RoundNumber
): Promise<RoundQuestionsPayload> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('get_round_questions', {
    p_participant_id: session.participant.id,
    p_session_token: session.session_token,
    p_round_number: roundNumber
  });

  if (error) {
    throw new Error(formatSupabaseError(error, `Unable to load Round ${roundNumber} questions.`));
  }

  return data as RoundQuestionsPayload;
}

export async function markQuestionViewed(
  session: ParticipantSession,
  roundNumber: RoundNumber,
  questionNumber: number
): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase.rpc('mark_question_viewed', {
    p_participant_id: session.participant.id,
    p_session_token: session.session_token,
    p_round_number: roundNumber,
    p_question_number: questionNumber
  });
  if (error) {
    throw new Error(formatSupabaseError(error, 'Failed to sync question view state.'));
  }
}

export async function completeParticipantRound(
  session: ParticipantSession,
  roundNumber: RoundNumber
): Promise<{
  status: string;
  completed_at: string | null;
  evaluation?: {
    evaluated?: boolean;
    correct_count?: number;
    total_questions?: number;
    marks_obtained?: number;
    max_marks?: number;
  } | null;
}> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('complete_participant_round', {
    p_participant_id: session.participant.id,
    p_session_token: session.session_token,
    p_round_number: roundNumber
  });
  if (error) {
    throw new Error(formatSupabaseError(error, 'Failed to complete round.'));
  }
  return data as {
    status: string;
    completed_at: string | null;
    evaluation?: {
      evaluated?: boolean;
      correct_count?: number;
      total_questions?: number;
      marks_obtained?: number;
      max_marks?: number;
    } | null;
  };
}

export async function sendParticipantHeartbeat(
  session: ParticipantSession,
  roundNumber: number | null,
  questionNumber: number | null,
  activityStatus: string
): Promise<{
  server_now: string;
  round_status: string | null;
  is_round_paused: boolean;
  server_deadline: string | null;
}> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('participant_heartbeat', {
    p_participant_id: session.participant.id,
    p_session_token: session.session_token,
    p_round_number: roundNumber,
    p_question_number: questionNumber,
    p_activity_status: activityStatus
  });
  if (error) {
    throw new Error(formatSupabaseError(error, 'Heartbeat failed.'));
  }
  return data as {
    server_now: string;
    round_status: string | null;
    is_round_paused: boolean;
    server_deadline: string | null;
  };
}

export async function reportMonitoringEvent(
  session: ParticipantSession,
  roundNumber: number | null,
  eventType: string,
  details: Record<string, unknown> = {}
): Promise<{
  recorded: boolean;
  tab_switch_count: number;
  round_tab_switches?: number;
  auto_finished?: boolean;
  evaluation?: {
    evaluated?: boolean;
    correct_count?: number;
    total_questions?: number;
    marks_obtained?: number;
    max_marks?: number;
  } | null;
}> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('record_monitoring_event', {
    p_participant_id: session.participant.id,
    p_session_token: session.session_token,
    p_round_number: roundNumber,
    p_event_type: eventType,
    p_details: details
  });
  if (error) {
    throw new Error(formatSupabaseError(error, 'Failed to record monitoring event.'));
  }
  return data as {
    recorded: boolean;
    tab_switch_count: number;
    round_tab_switches?: number;
    auto_finished?: boolean;
    evaluation?: {
      evaluated?: boolean;
      correct_count?: number;
      total_questions?: number;
      marks_obtained?: number;
      max_marks?: number;
    } | null;
  };
}

export async function requestNextRoundApproval(
  session: ParticipantSession,
  roundNumber: RoundNumber
): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase.rpc('request_next_round_approval', {
    p_participant_id: session.participant.id,
    p_session_token: session.session_token,
    p_round_number: roundNumber
  });
  if (error) {
    throw new Error(formatSupabaseError(error, 'Failed to notify administrator.'));
  }
}

export async function saveParticipantAnswer(
  session: ParticipantSession,
  roundNumber: RoundNumber,
  questionId: string,
  answerText: string,
  testcaseAnswers?: Record<string, string>
): Promise<{ saved: boolean; question_id: string; question_number: number; updated_at: string }> {
  const supabase = getSupabaseClient();
  const hasTestCaseAnswers =
    Boolean(testcaseAnswers) && Object.keys(testcaseAnswers as Record<string, string>).length > 0;

  let { data, error } = await supabase.rpc('save_participant_answer', {
    p_participant_id: session.participant.id,
    p_session_token: session.session_token,
    p_round_number: roundNumber,
    p_question_id: questionId,
    p_answer_text: answerText,
    ...(hasTestCaseAnswers ? { p_testcase_answers: testcaseAnswers } : {})
  });

  // Fallback gracefully if migration 008 (p_testcase_answers) has not been executed yet
  if (
    hasTestCaseAnswers &&
    error &&
    (error.code === 'PGRST202' ||
      error.message?.includes('Could not find the function') ||
      error.message?.includes('p_testcase_answers'))
  ) {
    const fallbackText =
      answerText.trim().length > 0
        ? answerText
        : Object.entries(testcaseAnswers as Record<string, string>)
            .sort(([a], [b]) => Number(a) - Number(b))
            .map(([caseNo, val]) => `Case ${caseNo}: ${val}`)
            .join('\n');

    const legacy = await supabase.rpc('save_participant_answer', {
      p_participant_id: session.participant.id,
      p_session_token: session.session_token,
      p_round_number: roundNumber,
      p_question_id: questionId,
      p_answer_text: fallbackText
    });
    data = legacy.data;
    error = legacy.error;
  }

  if (error) {
    throw new Error(formatSupabaseError(error, 'Failed to save your answer securely.'));
  }
  return data as { saved: boolean; question_id: string; question_number: number; updated_at: string };
}

export async function fetchParticipantOwnAnswers(
  session: ParticipantSession,
  roundNumber: RoundNumber
): Promise<ParticipantOwnAnswer[]> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('get_participant_own_answers', {
    p_participant_id: session.participant.id,
    p_session_token: session.session_token,
    p_round_number: roundNumber
  });
  if (error) {
    throw new Error(formatSupabaseError(error, 'Failed to load saved answers.'));
  }
  return (Array.isArray(data) ? data : []) as ParticipantOwnAnswer[];
}
