import { broadcastCompetitionUpdate, formatSupabaseError, getSupabaseClient } from '../lib/supabase';
import {
  ROUND_SPECS,
  calculateRoundScoreFromCorrectCount,
  type AdminNotificationRecord,
  type AdminParticipantAnswerDetail,
  type AdminQuestionRecord,
  type AdminQuestionTestCase,
  type AdminRecord,
  type AuditLogRecord,
  type EvaluationHistoryRecord,
  type EvaluationRecord,
  type LeaderboardSettingsRecord,
  type MonitoringEventRecord,
  type ParticipantRow,
  type RoundNumber,
  type RoundRecord
} from '../types/database';

export async function signInAdmin(email: string, password: string): Promise<AdminRecord> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim(),
    password
  });

  if (error || !data.user) {
    throw new Error(formatSupabaseError(error, 'Invalid administrator email or password.'));
  }

  const admin = await getCurrentAdmin();
  if (!admin) {
    await supabase.auth.signOut();
    throw new Error('This account does not have active administrator privileges.');
  }

  await logAdminAction('ADMIN_LOGIN', 'admins', admin.id, admin.email);
  return admin;
}

export async function signOutAdmin(): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase.auth.signOut();
  if (error) {
    throw new Error(formatSupabaseError(error, 'Failed to sign out.'));
  }
}

export async function getCurrentAdmin(): Promise<AdminRecord | null> {
  const supabase = getSupabaseClient();
  const {
    data: { user }
  } = await supabase.auth.getUser();
  if (!user) return null;

  const { data, error } = await supabase
    .from('admins')
    .select('id, profile_id, email, full_name, role_level, is_active')
    .eq('profile_id', user.id)
    .eq('is_active', true)
    .maybeSingle();

  if (error) {
    throw new Error(formatSupabaseError(error, 'Failed to verify administrator status.'));
  }

  return data as AdminRecord | null;
}

export async function logAdminAction(
  action: string,
  affectedTable: string | null,
  affectedId: string | null,
  affectedLabel: string | null,
  previousValue: Record<string, unknown> | null = null,
  newValue: Record<string, unknown> | null = null,
  reason: string | null = null
): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase.rpc('admin_log_action', {
    p_action: action,
    p_affected_table: affectedTable,
    p_affected_id: affectedId,
    p_affected_label: affectedLabel,
    p_previous_value: previousValue,
    p_new_value: newValue,
    p_reason: reason
  });
  if (error) {
    console.warn('Audit log write warning:', error.message);
  }
}

export async function fetchRounds(): Promise<RoundRecord[]> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('rounds')
    .select('*')
    .order('round_number', { ascending: true });
  if (error) throw new Error(formatSupabaseError(error, 'Failed to load rounds.'));
  return (data ?? []) as RoundRecord[];
}

async function updateRoundSetting(
  roundId: string,
  roundNumber: RoundNumber,
  patch: Partial<Pick<RoundRecord, 'duration_minutes' | 'required_question_count'>>,
  auditAction: string,
  previousValues: Record<string, number>,
  newValues: Record<string, number>,
  errorContext: string
): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase.from('rounds').update(patch).eq('id', roundId);
  if (error) {
    throw new Error(formatSupabaseError(error, errorContext));
  }

  await logAdminAction(
    auditAction,
    'rounds',
    roundId,
    `Round ${roundNumber}`,
    previousValues,
    newValues
  );
  await broadcastCompetitionUpdate('round_control_updated', {
    round_number: roundNumber,
    ...newValues
  });
}

export async function updateRoundDuration(
  roundId: string,
  roundNumber: RoundNumber,
  previousMinutes: number,
  newMinutes: number
): Promise<void> {
  if (!Number.isInteger(newMinutes) || newMinutes < 1 || newMinutes > 300) {
    throw new Error('Round duration must be a whole number between 1 and 300 minutes.');
  }
  await updateRoundSetting(
    roundId,
    roundNumber,
    { duration_minutes: newMinutes },
    'ROUND_DURATION_UPDATED',
    { duration_minutes: previousMinutes },
    { duration_minutes: newMinutes },
    `Failed to update Round ${roundNumber} duration.`
  );
}

export async function updateRoundQuestionCount(
  roundId: string,
  roundNumber: RoundNumber,
  previousCount: number,
  newCount: number
): Promise<void> {
  if (!Number.isInteger(newCount) || newCount < 1 || newCount > 200) {
    throw new Error('Required question count must be a whole number between 1 and 200.');
  }
  await updateRoundSetting(
    roundId,
    roundNumber,
    { required_question_count: newCount },
    'ROUND_QUESTION_COUNT_UPDATED',
    { required_question_count: previousCount },
    { required_question_count: newCount },
    `Failed to update Round ${roundNumber} question count.`
  );
}

export async function fetchAllParticipantsWithDetails(): Promise<ParticipantRow[]> {
  const supabase = getSupabaseClient();
  const buildSelect = (includeCollege: boolean) => `
      id,
      full_name,
      register_number,${includeCollege ? '\n      college_name,' : ''}
      is_active_session,
      disqualified,
      disqualification_reason,
      last_login_at,
      created_at,
      live_status:participant_live_status(*),
      permissions:round_permissions(round_id, is_authorized, is_locked),
      progress:participant_round_progress(
        round_id,
        status,
        started_at,
        server_deadline,
        remaining_seconds_at_pause,
        completed_at,
        expired_at,
        viewed_questions,
        current_question_number,
        completion_seconds
      )
    `;

  let { data, error } = await supabase
    .from('participants')
    .select(buildSelect(true))
    .order('created_at', { ascending: false });

  if (
    error &&
    (error.code === '42703' ||
      error.code === 'PGRST204' ||
      error.message?.includes('college_name'))
  ) {
    const legacy = await supabase
      .from('participants')
      .select(buildSelect(false))
      .order('created_at', { ascending: false });
    data = legacy.data;
    error = legacy.error;
  }

  if (error) {
    throw new Error(formatSupabaseError(error, 'Failed to fetch participants.'));
  }

  // Supabase may return 1:1 relation as array or single object depending on FK inference
  return (data ?? []).map((row) => {
    const rawLive = (row as { live_status?: unknown }).live_status;
    const liveObj = Array.isArray(rawLive) ? rawLive[0] ?? null : rawLive ?? null;
    return {
      ...(row as unknown as ParticipantRow),
      live_status: liveObj as ParticipantRow['live_status']
    };
  });
}

export async function createOrRegisterParticipant(
  fullName: string,
  registerNumber: string,
  collegeName = ''
): Promise<void> {
  const supabase = getSupabaseClient();
  const cleanName = fullName.trim();
  const cleanReg = registerNumber.trim().toUpperCase();
  const cleanCollege = collegeName.trim();

  if (cleanName.length < 2 || cleanReg.length < 2) {
    throw new Error('Full Name and Register Number are required.');
  }

  let { data: inserted, error } = await supabase
    .from('participants')
    .insert({
      full_name: cleanName,
      register_number: cleanReg,
      college_name: cleanCollege,
      is_active_session: false
    })
    .select('id')
    .single();

  if (
    error &&
    (error.code === '42703' ||
      error.code === 'PGRST204' ||
      error.message?.includes('college_name'))
  ) {
    const legacy = await supabase
      .from('participants')
      .insert({ full_name: cleanName, register_number: cleanReg, is_active_session: false })
      .select('id')
      .single();
    inserted = legacy.data;
    error = legacy.error;
  }

  if (error || !inserted) {
    if (error?.code === '23505') {
      throw new Error(`Register number ${cleanReg} already exists.`);
    }
    throw new Error(formatSupabaseError(error, 'Failed to register participant.'));
  }

  const rounds = await fetchRounds();
  await supabase.from('round_permissions').insert(
    rounds.map((r) => ({
      participant_id: inserted.id,
      round_id: r.id,
      is_authorized: r.round_number === 1,
      authorized_at: r.round_number === 1 ? new Date().toISOString() : null
    }))
  );
  await supabase.from('participant_round_progress').insert(
    rounds.map((r) => ({
      participant_id: inserted.id,
      round_id: r.id,
      status: r.round_number === 1 ? 'not_started' : 'waiting_approval'
    }))
  );
  await supabase.from('participant_live_status').insert({
    participant_id: inserted.id,
    activity_status: 'offline',
    is_online: false
  });

  await logAdminAction(
    'PARTICIPANT_CREATED',
    'participants',
    inserted.id,
    `${cleanName} (${cleanReg})`
  );
}

export async function deleteParticipant(participantId: string, label: string): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase.from('participants').delete().eq('id', participantId);
  if (error) throw new Error(formatSupabaseError(error, 'Failed to remove participant.'));
  await logAdminAction('PARTICIPANT_DELETED', 'participants', participantId, label);
}

export async function fetchQuestionsByRound(roundId: string): Promise<AdminQuestionRecord[]> {
  const supabase = getSupabaseClient();
  let { data, error } = await supabase
    .from('questions')
    .select(
      `
      id,
      round_id,
      question_number,
      title,
      description,
      code_content,
      is_published,
      created_at,
      updated_at,
      answer_key:question_answer_keys(expected_output, evaluation_notes),
      test_cases:question_test_cases(id, case_number, input_data, expected_output, is_hidden)
    `
    )
    .eq('round_id', roundId)
    .order('question_number', { ascending: true });

  // Graceful fallback if 008_question_test_cases.sql hasn't been applied yet
  if (error && error.message?.includes('question_test_cases')) {
    const fallbackRes = await supabase
      .from('questions')
      .select(
        `
        id,
        round_id,
        question_number,
        title,
        description,
        code_content,
        is_published,
        created_at,
        updated_at,
        answer_key:question_answer_keys(expected_output, evaluation_notes)
      `
      )
      .eq('round_id', roundId)
      .order('question_number', { ascending: true });
    data = fallbackRes.data as typeof data;
    error = fallbackRes.error;
  }

  if (error) throw new Error(formatSupabaseError(error, 'Failed to load questions.'));

  return (data ?? []).map((row) => {
    const rawKey = (row as { answer_key?: unknown }).answer_key;
    const keyObj = Array.isArray(rawKey) ? rawKey[0] ?? null : rawKey ?? null;
    const rawCases = (row as { test_cases?: AdminQuestionTestCase[] }).test_cases;
    const sortedCases = Array.isArray(rawCases)
      ? [...rawCases].sort((a, b) => a.case_number - b.case_number)
      : [];
    return {
      ...(row as unknown as AdminQuestionRecord),
      answer_key: keyObj as AdminQuestionRecord['answer_key'],
      test_cases: sortedCases
    };
  });
}

export async function saveQuestion(payload: {
  id?: string;
  round_id: string;
  round_number: RoundNumber;
  question_number: number;
  title: string;
  description: string;
  code_content: string;
  is_published: boolean;
  expected_output?: string;
  evaluation_notes?: string;
  test_cases?: AdminQuestionTestCase[];
}): Promise<AdminQuestionRecord> {
  const supabase = getSupabaseClient();
  const admin = await getCurrentAdmin();
  if (!admin) throw new Error('Administrator session expired.');

  if (!payload.code_content.trim()) {
    throw new Error('C code content cannot be empty.');
  }

  let savedQuestionId = payload.id;
  let previousValue: Record<string, unknown> | null = null;

  if (payload.id) {
    const { data: existing } = await supabase
      .from('questions')
      .select('question_number, title, is_published')
      .eq('id', payload.id)
      .single();
    previousValue = existing as Record<string, unknown> | null;

    const { error } = await supabase
      .from('questions')
      .update({
        question_number: payload.question_number,
        title: payload.title.trim(),
        description: payload.description.trim(),
        code_content: payload.code_content,
        is_published: payload.is_published
      })
      .eq('id', payload.id);

    if (error) throw new Error(formatSupabaseError(error, 'Failed to update question.'));
  } else {
    const { data: inserted, error } = await supabase
      .from('questions')
      .insert({
        round_id: payload.round_id,
        question_number: payload.question_number,
        title: payload.title.trim(),
        description: payload.description.trim(),
        code_content: payload.code_content,
        is_published: payload.is_published,
        created_by: admin.id
      })
      .select('id')
      .single();

    if (error) {
      if (error.code === '23505') {
        throw new Error(
          `Question #${payload.question_number} already exists in Round ${payload.round_number}.`
        );
      }
      throw new Error(formatSupabaseError(error, 'Failed to create question.'));
    }
    savedQuestionId = inserted.id;
  }

  const normalizedCases = (payload.test_cases ?? [])
    .filter((tc) => tc.expected_output.trim() !== '' || tc.input_data.trim() !== '')
    .map((tc, index) => ({
      question_id: savedQuestionId,
      case_number: index + 1,
      input_data: tc.input_data ?? '',
      expected_output: tc.expected_output ?? '',
      is_hidden: Boolean(tc.is_hidden)
    }));

  const syncedExpectedOutput =
    (payload.expected_output ?? '').trim() !== ''
      ? payload.expected_output ?? ''
      : normalizedCases[0]?.expected_output ?? '';

  if (
    savedQuestionId &&
    (payload.expected_output !== undefined ||
      payload.evaluation_notes !== undefined ||
      normalizedCases.length > 0)
  ) {
    await supabase.from('question_answer_keys').upsert(
      {
        question_id: savedQuestionId,
        expected_output: syncedExpectedOutput,
        evaluation_notes: payload.evaluation_notes ?? '',
        updated_by: admin.id
      },
      { onConflict: 'question_id' }
    );
  }

  if (savedQuestionId && payload.test_cases !== undefined) {
    const { error: delTcErr } = await supabase
      .from('question_test_cases')
      .delete()
      .eq('question_id', savedQuestionId);
    if (!delTcErr && normalizedCases.length > 0) {
      const { error: insTcErr } = await supabase
        .from('question_test_cases')
        .insert(normalizedCases);
      if (insTcErr) {
        throw new Error(formatSupabaseError(insTcErr, 'Failed to save question test cases.'));
      }
    }
  }

  // Touch round updated_at & broadcast so live participants refresh published questions
  await supabase.from('rounds').update({ updated_at: new Date().toISOString() }).eq('id', payload.round_id);
  await broadcastCompetitionUpdate('questions_updated', { round_number: payload.round_number });

  await logAdminAction(
    payload.id ? 'QUESTION_UPDATED' : 'QUESTION_CREATED',
    'questions',
    savedQuestionId ?? null,
    `R${payload.round_number} Q${payload.question_number}: ${payload.title}`,
    previousValue,
    { question_number: payload.question_number, is_published: payload.is_published }
  );

  const list = await fetchQuestionsByRound(payload.round_id);
  const found = list.find((q) => q.id === savedQuestionId);
  if (!found) throw new Error('Question saved but could not be reloaded.');
  return found;
}

export async function bulkSaveImportedQuestions(
  roundId: string,
  roundNumber: RoundNumber,
  questions: Array<{
    question_number: number;
    title: string;
    description: string;
    code_content: string;
  }>,
  publishImmediately: boolean,
  replaceExisting: boolean
): Promise<void> {
  const supabase = getSupabaseClient();
  const admin = await getCurrentAdmin();
  if (!admin) throw new Error('Administrator session expired.');

  if (replaceExisting) {
    const { error: delErr } = await supabase.from('questions').delete().eq('round_id', roundId);
    if (delErr) throw new Error(formatSupabaseError(delErr, 'Failed to replace existing questions.'));
  }

  const rows = questions.map((q) => ({
    round_id: roundId,
    question_number: q.question_number,
    title: q.title.trim() || `Question ${q.question_number}`,
    description: q.description.trim(),
    code_content: q.code_content,
    is_published: publishImmediately,
    created_by: admin.id
  }));

  const { error } = await supabase
    .from('questions')
    .upsert(rows, { onConflict: 'round_id,question_number' });

  if (error) {
    throw new Error(formatSupabaseError(error, 'Failed to save imported Word questions.'));
  }

  await supabase.from('rounds').update({ updated_at: new Date().toISOString() }).eq('id', roundId);
  await broadcastCompetitionUpdate('questions_updated', { round_number: roundNumber });

  await logAdminAction(
    'QUESTIONS_DOCX_IMPORTED',
    'questions',
    roundId,
    `Round ${roundNumber} (${rows.length} questions)`,
    null,
    { count: rows.length, publishImmediately, replaceExisting }
  );
}

export async function deleteQuestion(
  questionId: string,
  roundId: string,
  roundNumber: RoundNumber,
  label: string
): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase.from('questions').delete().eq('id', questionId);
  if (error) throw new Error(formatSupabaseError(error, 'Failed to delete question.'));

  await supabase.from('rounds').update({ updated_at: new Date().toISOString() }).eq('id', roundId);
  await broadcastCompetitionUpdate('questions_updated', { round_number: roundNumber });
  await logAdminAction('QUESTION_DELETED', 'questions', questionId, label);
}

export async function setQuestionPublished(
  questionId: string,
  roundId: string,
  roundNumber: RoundNumber,
  publish: boolean,
  label: string
): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase
    .from('questions')
    .update({ is_published: publish })
    .eq('id', questionId);
  if (error) throw new Error(formatSupabaseError(error, 'Failed to update publication status.'));

  await supabase.from('rounds').update({ updated_at: new Date().toISOString() }).eq('id', roundId);
  await broadcastCompetitionUpdate('questions_updated', { round_number: roundNumber });
  await logAdminAction(
    publish ? 'QUESTION_PUBLISHED' : 'QUESTION_UNPUBLISHED',
    'questions',
    questionId,
    label
  );
}

export async function setRoundQuestionsPublished(
  roundId: string,
  roundNumber: RoundNumber,
  publish: boolean
): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase
    .from('questions')
    .update({ is_published: publish })
    .eq('round_id', roundId);
  if (error) throw new Error(formatSupabaseError(error, 'Failed to update round questions.'));

  await supabase.from('rounds').update({ updated_at: new Date().toISOString() }).eq('id', roundId);
  await broadcastCompetitionUpdate('questions_updated', { round_number: roundNumber });
  await logAdminAction(
    publish ? 'ROUND_QUESTIONS_PUBLISHED' : 'ROUND_QUESTIONS_UNPUBLISHED',
    'rounds',
    roundId,
    `Round ${roundNumber}`
  );
}

export async function swapQuestionOrder(
  q1: AdminQuestionRecord,
  q2: AdminQuestionRecord,
  roundNumber: RoundNumber
): Promise<void> {
  const supabase = getSupabaseClient();
  const tempNumber = 99999;
  const { error: e1 } = await supabase
    .from('questions')
    .update({ question_number: tempNumber })
    .eq('id', q1.id);
  if (e1) throw new Error(formatSupabaseError(e1, 'Failed to reorder questions.'));

  const { error: e2 } = await supabase
    .from('questions')
    .update({ question_number: q1.question_number })
    .eq('id', q2.id);
  if (e2) throw new Error(formatSupabaseError(e2, 'Failed to reorder questions.'));

  const { error: e3 } = await supabase
    .from('questions')
    .update({ question_number: q2.question_number })
    .eq('id', q1.id);
  if (e3) throw new Error(formatSupabaseError(e3, 'Failed to reorder questions.'));

  await broadcastCompetitionUpdate('questions_updated', { round_number: roundNumber });
}

export async function authorizeParticipantsForRound(
  participantIds: string[],
  roundNumber: RoundNumber
): Promise<number> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('admin_authorize_round', {
    p_participant_ids: participantIds,
    p_round_number: roundNumber
  });
  if (error) throw new Error(formatSupabaseError(error, 'Failed to authorize participants.'));
  return Number(data ?? 0);
}

export async function lockParticipantInRound(
  participantId: string,
  roundNumber: RoundNumber,
  lock: boolean,
  reason = ''
): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase.rpc('admin_lock_participant_round', {
    p_participant_id: participantId,
    p_round_number: roundNumber,
    p_lock: lock,
    p_reason: reason
  });
  if (error) throw new Error(formatSupabaseError(error, 'Failed to update participant lock state.'));
}

export async function extendParticipantTimer(
  participantId: string,
  roundNumber: RoundNumber,
  extraMinutes: number,
  reason = ''
): Promise<string> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('admin_extend_participant_timer', {
    p_participant_id: participantId,
    p_round_number: roundNumber,
    p_extra_minutes: extraMinutes,
    p_reason: reason
  });
  if (error) throw new Error(formatSupabaseError(error, 'Failed to extend participant timer.'));
  return String(data);
}

export async function resetParticipantRound(
  participantId: string,
  roundNumber: RoundNumber,
  reason = ''
): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase.rpc('admin_reset_participant_round', {
    p_participant_id: participantId,
    p_round_number: roundNumber,
    p_reason: reason
  });
  if (error) throw new Error(formatSupabaseError(error, 'Failed to reset participant round.'));
}

export async function resetParticipantSession(participantId: string, reason = ''): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase.rpc('admin_reset_participant_session', {
    p_participant_id: participantId,
    p_reason: reason
  });
  if (error) throw new Error(formatSupabaseError(error, 'Failed to reset participant session.'));
}

export async function disqualifyParticipant(
  participantId: string,
  disqualify: boolean,
  reason = ''
): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase.rpc('admin_disqualify_participant', {
    p_participant_id: participantId,
    p_disqualify: disqualify,
    p_reason: reason
  });
  if (error) throw new Error(formatSupabaseError(error, 'Failed to update disqualification state.'));
}

export async function controlGlobalRound(
  roundNumber: RoundNumber,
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
  extraMinutes = 0,
  reason = ''
): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase.rpc('admin_control_round', {
    p_round_number: roundNumber,
    p_action: action,
    p_extra_minutes: extraMinutes,
    p_reason: reason
  });
  if (error) throw new Error(formatSupabaseError(error, 'Failed to execute round control command.'));
  await broadcastCompetitionUpdate('round_control_updated', { round_number: roundNumber, action });
}

export async function fetchParticipantMonitoringEvents(
  participantId: string
): Promise<MonitoringEventRecord[]> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('monitoring_events')
    .select('*')
    .eq('participant_id', participantId)
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) throw new Error(formatSupabaseError(error, 'Failed to load monitoring events.'));
  return (data ?? []) as MonitoringEventRecord[];
}

export async function fetchAllEvaluations(): Promise<EvaluationRecord[]> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('participant_round_results')
    .select('*')
    .order('updated_at', { ascending: false });
  if (error) throw new Error(formatSupabaseError(error, 'Failed to load evaluations.'));
  return (data ?? []) as EvaluationRecord[];
}

export async function fetchEvaluationHistory(
  participantId?: string
): Promise<EvaluationHistoryRecord[]> {
  const supabase = getSupabaseClient();
  let query = supabase
    .from('evaluation_history')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(150);
  if (participantId) {
    query = query.eq('participant_id', participantId);
  }
  const { data, error } = await query;
  if (error) throw new Error(formatSupabaseError(error, 'Failed to load evaluation history.'));
  return (data ?? []) as EvaluationHistoryRecord[];
}

export async function saveParticipantEvaluation(payload: {
  participant_id: string;
  round_number: RoundNumber;
  marks_obtained: number;
  max_marks: number;
  remarks: string;
  reason?: string;
}): Promise<string> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('admin_save_evaluation', {
    p_participant_id: payload.participant_id,
    p_round_number: payload.round_number,
    p_marks_obtained: payload.marks_obtained,
    p_max_marks: payload.max_marks,
    p_remarks: payload.remarks,
    p_reason: payload.reason ?? ''
  });
  if (error) throw new Error(formatSupabaseError(error, 'Failed to save evaluation marks.'));
  await broadcastCompetitionUpdate('results_updated', {
    participant_id: payload.participant_id,
    round_number: payload.round_number
  });
  return String(data);
}

export async function fetchNotifications(): Promise<AdminNotificationRecord[]> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('notifications')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) throw new Error(formatSupabaseError(error, 'Failed to fetch notifications.'));
  return (data ?? []) as AdminNotificationRecord[];
}

export async function markNotificationRead(id: string): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase.from('notifications').update({ is_read: true }).eq('id', id);
  if (error) throw new Error(formatSupabaseError(error, 'Failed to mark notification as read.'));
}

export async function markAllNotificationsRead(): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase.from('notifications').update({ is_read: true }).eq('is_read', false);
  if (error) throw new Error(formatSupabaseError(error, 'Failed to mark all notifications read.'));
}

export async function clearReadNotifications(): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase.from('notifications').delete().eq('is_read', true);
  if (error) throw new Error(formatSupabaseError(error, 'Failed to clear notifications.'));
}

export async function fetchAuditLogs(): Promise<AuditLogRecord[]> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('admin_audit_logs')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(300);
  if (error) throw new Error(formatSupabaseError(error, 'Failed to load audit logs.'));
  return (data ?? []) as AuditLogRecord[];
}

export async function fetchLeaderboardSettings(): Promise<LeaderboardSettingsRecord> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('leaderboard_settings')
    .select('*')
    .eq('singleton', true)
    .single();
  if (error) throw new Error(formatSupabaseError(error, 'Failed to load competition settings.'));
  return data as LeaderboardSettingsRecord;
}

export async function updateLeaderboardSettings(
  patch: Partial<
    Pick<
      LeaderboardSettingsRecord,
      | 'public_leaderboard_enabled'
      | 'results_published'
      | 'competition_title'
      | 'competition_subtitle'
      | 'kiosk_instructions_enabled'
    >
  >
): Promise<LeaderboardSettingsRecord> {
  const supabase = getSupabaseClient();
  const admin = await getCurrentAdmin();
  const prev = await fetchLeaderboardSettings();

  const { data, error } = await supabase
    .from('leaderboard_settings')
    .update({
      ...patch,
      updated_by: admin?.id ?? null
    })
    .eq('singleton', true)
    .select('*')
    .single();

  if (error) throw new Error(formatSupabaseError(error, 'Failed to update settings.'));

  await logAdminAction(
    patch.results_published !== undefined
      ? patch.results_published
        ? 'RESULTS_PUBLISHED'
        : 'RESULTS_UNPUBLISHED'
      : 'SETTINGS_UPDATED',
    'leaderboard_settings',
    prev.id,
    'Competition Settings',
    prev as unknown as Record<string, unknown>,
    data as unknown as Record<string, unknown>
  );

  return data as LeaderboardSettingsRecord;
}

export async function fetchAdminParticipantAnswers(
  participantId: string,
  roundNumber?: RoundNumber
): Promise<AdminParticipantAnswerDetail[]> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('admin_get_participant_answers', {
    p_participant_id: participantId,
    p_round_number: roundNumber ?? null
  });
  if (error) {
    throw new Error(formatSupabaseError(error, 'Failed to load confidential participant answers.'));
  }
  return (Array.isArray(data) ? data : []) as AdminParticipantAnswerDetail[];
}

function normalizeOutputForCompare(val: string): string {
  return val
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trim();
}

export async function autoEvaluateParticipantRound(
  participantId: string,
  roundNumber: RoundNumber,
  marksPerQuestion: number | null = null
): Promise<{
  participant_id: string;
  round_number: number;
  correct_count: number;
  total_questions: number;
  marks_obtained: number;
  max_marks: number;
}> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('admin_auto_evaluate_round', {
    p_participant_id: participantId,
    p_round_number: roundNumber,
    p_marks_per_question: marksPerQuestion
  });
  if (error) {
    // Graceful fallback if 006_malpractice_and_auto_grading.sql has not been applied yet
    if (error.message?.includes('Could not find the function') || error.message?.includes('schema cache')) {
      const [answers, rounds] = await Promise.all([
        fetchAdminParticipantAnswers(participantId, roundNumber),
        fetchRounds()
      ]);
      const roundObj = rounds.find((r) => r.round_number === roundNumber);
      const totalQ = Math.max(
        1,
        roundObj?.required_question_count ?? ROUND_SPECS[roundNumber].requiredQuestions
      );
      const correctCount = answers.filter((a) => {
        const exp = normalizeOutputForCompare(a.expected_output);
        return exp !== '' && normalizeOutputForCompare(a.answer_text) === exp;
      }).length;
      const marksObtained =
        marksPerQuestion === null
          ? calculateRoundScoreFromCorrectCount(correctCount, totalQ)
          : Math.round(correctCount * marksPerQuestion * 100) / 100;
      const maxMarks = marksPerQuestion === null ? 100 : totalQ * marksPerQuestion;
      await saveParticipantEvaluation({
        participant_id: participantId,
        round_number: roundNumber,
        marks_obtained: marksObtained,
        max_marks: maxMarks,
        remarks: `Exact-match auto-graded: ${correctCount} / ${totalQ} correct -> ${marksObtained} / ${maxMarks}`,
        reason: 'Exact expected-output auto-grading (100 marks per round)'
      });
      return {
        participant_id: participantId,
        round_number: roundNumber,
        correct_count: correctCount,
        total_questions: totalQ,
        marks_obtained: marksObtained,
        max_marks: maxMarks
      };
    }
    throw new Error(formatSupabaseError(error, 'Failed to auto-evaluate participant round.'));
  }
  await broadcastCompetitionUpdate('results_updated', {
    participant_id: participantId,
    round_number: roundNumber
  });
  return data as {
    participant_id: string;
    round_number: number;
    correct_count: number;
    total_questions: number;
    marks_obtained: number;
    max_marks: number;
  };
}

export async function autoEvaluateAllInRound(
  roundNumber: RoundNumber,
  marksPerQuestion: number | null = null
): Promise<number> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('admin_auto_evaluate_all_in_round', {
    p_round_number: roundNumber,
    p_marks_per_question: marksPerQuestion
  });
  if (error) {
    if (error.message?.includes('Could not find the function') || error.message?.includes('schema cache')) {
      const [participants, rounds] = await Promise.all([
        fetchAllParticipantsWithDetails(),
        fetchRounds()
      ]);
      const roundObj = rounds.find((r) => r.round_number === roundNumber);
      let evaluatedCount = 0;
      for (const p of participants) {
        if (p.disqualified) continue;
        const started = p.progress?.some(
          (pr) => pr.round_id === roundObj?.id && pr.started_at !== null
        );
        if (!started) continue;
        await autoEvaluateParticipantRound(p.id, roundNumber, marksPerQuestion);
        evaluatedCount += 1;
      }
      return evaluatedCount;
    }
    throw new Error(formatSupabaseError(error, 'Failed to auto-evaluate round participants.'));
  }
  await broadcastCompetitionUpdate('results_updated', { round_number: roundNumber });
  return Number(data ?? 0);
}
