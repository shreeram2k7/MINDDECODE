export type RoundNumber = 1 | 2 | 3;

export type RoundUiStatus =
  | 'Available'
  | 'Locked'
  | 'In Progress'
  | 'Completed'
  | 'Waiting for Admin Approval';

export type RoundProgressStatus =
  | 'not_started'
  | 'in_progress'
  | 'completed'
  | 'expired'
  | 'locked'
  | 'waiting_approval';

export type LiveActivityStatus =
  | 'online_active'
  | 'viewing_questions'
  | 'inactive'
  | 'round_completed'
  | 'time_expired'
  | 'locked'
  | 'waiting_approval'
  | 'offline'
  | 'disqualified';

export interface ParticipantSession {
  participant: {
    id: string;
    full_name: string;
    register_number: string;
    college_name?: string;
    disqualified?: boolean;
  };
  session_token: string;
  server_now: string;
}

export interface ParticipantRoundState {
  round_id: string;
  round_number: RoundNumber;
  name: string;
  difficulty: 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED';
  required_question_count: number;
  published_question_count: number;
  duration_minutes: number;
  is_round_active: boolean;
  is_round_locked: boolean;
  is_round_paused: boolean;
  is_authorized: boolean;
  is_participant_locked: boolean;
  progress_status: RoundProgressStatus;
  ui_status: RoundUiStatus;
  started_at: string | null;
  server_deadline: string | null;
  completed_at: string | null;
  expired_at: string | null;
  remaining_seconds: number;
  viewed_questions: number[];
  current_question_number: number;
  result?: {
    marks_obtained: number;
    max_marks: number;
    percentage: number;
    remarks: string;
    evaluated_at: string;
  } | null;
}

export interface ParticipantPortalState {
  participant: {
    id: string;
    full_name: string;
    register_number: string;
  };
  server_now: string;
  rounds: ParticipantRoundState[];
}

export interface PublicQuestionTestCase {
  id: string;
  case_number: number;
  input_data: string;
  is_hidden: boolean;
}

export interface AdminQuestionTestCase {
  id?: string;
  case_number: number;
  input_data: string;
  expected_output: string;
  is_hidden: boolean;
}

export interface PublishedQuestion {
  id: string;
  question_number: number;
  title: string;
  description: string;
  code_content: string;
  test_cases?: PublicQuestionTestCase[];
}

export interface RoundQuestionsPayload {
  round: {
    id: string;
    round_number: RoundNumber;
    name: string;
    difficulty: string;
    duration_minutes: number;
    required_question_count: number;
    is_paused: boolean;
  };
  progress: {
    status: RoundProgressStatus;
    started_at: string;
    server_deadline: string;
    viewed_questions: number[];
    current_question_number: number;
    remaining_seconds: number;
  };
  server_now: string;
  questions: PublishedQuestion[];
}

export interface AdminRecord {
  id: string;
  profile_id: string;
  email: string;
  full_name: string;
  role_level: 'super_admin' | 'admin' | 'evaluator';
  is_active: boolean;
}

export interface RoundRecord {
  id: string;
  round_number: RoundNumber;
  name: string;
  difficulty: 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED';
  required_question_count: number;
  duration_minutes: number;
  is_active: boolean;
  is_locked: boolean;
  is_paused: boolean;
  paused_at: string | null;
  started_at: string | null;
  ended_at: string | null;
  updated_at: string;
}

export interface AdminQuestionRecord {
  id: string;
  round_id: string;
  question_number: number;
  title: string;
  description: string;
  code_content: string;
  is_published: boolean;
  created_at: string;
  updated_at: string;
  answer_key?: {
    expected_output: string;
    evaluation_notes: string;
  } | null;
  test_cases?: AdminQuestionTestCase[];
}

export interface ParticipantRow {
  id: string;
  full_name: string;
  register_number: string;
  college_name?: string;
  is_active_session: boolean;
  disqualified: boolean;
  disqualification_reason: string | null;
  last_login_at: string | null;
  created_at: string;
  live_status?: {
    current_round_number: number | null;
    activity_status: LiveActivityStatus;
    current_question_number: number | null;
    tab_switch_count: number;
    is_online: boolean;
    last_heartbeat: string | null;
    last_activity_at: string;
  } | null;
  permissions?: Array<{
    round_id: string;
    is_authorized: boolean;
    is_locked: boolean;
  }>;
  progress?: Array<{
    round_id: string;
    status: RoundProgressStatus;
    started_at: string | null;
    server_deadline: string | null;
    remaining_seconds_at_pause: number | null;
    completed_at: string | null;
    expired_at: string | null;
    viewed_questions: number[];
    current_question_number: number;
    completion_seconds: number | null;
  }>;
}

export interface MonitoringEventRecord {
  id: string;
  participant_id: string;
  round_id: string | null;
  round_number: number | null;
  event_type: string;
  details: Record<string, unknown>;
  created_at: string;
}

export interface AdminNotificationRecord {
  id: string;
  participant_id: string | null;
  participant_name: string;
  register_number: string;
  event_type: string;
  round_number: number | null;
  message: string;
  is_read: boolean;
  created_at: string;
}

export interface EvaluationRecord {
  id: string;
  participant_id: string;
  round_id: string;
  marks_obtained: number;
  max_marks: number;
  remarks: string;
  evaluated_at: string;
  updated_at: string;
}

export interface EvaluationHistoryRecord {
  id: string;
  result_id: string;
  participant_id: string;
  round_id: string;
  previous_marks: number | null;
  updated_marks: number;
  max_marks: number;
  reason: string;
  evaluator_email: string | null;
  created_at: string;
}

export interface ParticipantOwnAnswer {
  question_id: string;
  question_number: number;
  answer_text: string;
  testcase_answers?: Record<string, string>;
  updated_at: string;
}

export interface TestCaseResultDetail {
  case_number: number;
  input_data: string;
  expected_output: string;
  participant_output: string;
  passed: boolean;
}

export interface AdminParticipantAnswerDetail {
  id: string;
  participant_id: string;
  round_number: number;
  question_id: string;
  question_number: number;
  question_title: string;
  answer_text: string;
  testcase_answers?: Record<string, string>;
  expected_output: string;
  evaluation_notes: string;
  is_correct: boolean;
  marks_awarded: number;
  test_case_results?: TestCaseResultDetail[];
  submitted_at: string;
  updated_at: string;
}

export interface LeaderboardEntry {
  rank: number | null;
  participant_id?: string;
  full_name: string;
  register_number: string;
  round1_marks: number | null;
  round1_max?: number | null;
  round2_marks: number | null;
  round2_max?: number | null;
  round3_marks: number | null;
  round3_max?: number | null;
  total_marks: number;
  max_marks: number;
  percentage: number;
  completion_time_seconds: number;
  is_evaluation_complete: boolean;
}

export interface AuditLogRecord {
  id: string;
  admin_id: string | null;
  admin_email: string | null;
  action: string;
  affected_table: string | null;
  affected_id: string | null;
  affected_label: string | null;
  previous_value: Record<string, unknown> | null;
  new_value: Record<string, unknown> | null;
  reason: string | null;
  created_at: string;
}

export interface LeaderboardSettingsRecord {
  id: string;
  public_leaderboard_enabled: boolean;
  results_published: boolean;
  competition_title: string;
  competition_subtitle: string;
  kiosk_instructions_enabled: boolean;
  updated_at: string;
}

export const ROUND_SPECS: Record<
  RoundNumber,
  {
    name: string;
    difficulty: string;
    requiredQuestions: number;
    durationMinutes: number;
    marksPerQuestion: number;
    maxMarks: number;
  }
> = {
  1: {
    name: 'ROUND 1 – BEGINNER',
    difficulty: 'BEGINNER',
    requiredQuestions: 5,
    durationMinutes: 75,
    marksPerQuestion: 20,
    maxMarks: 100
  },
  2: {
    name: 'ROUND 2 – INTERMEDIATE',
    difficulty: 'INTERMEDIATE',
    requiredQuestions: 3,
    durationMinutes: 45,
    marksPerQuestion: 33.33,
    maxMarks: 100
  },
  3: {
    name: 'ROUND 3 – ADVANCED',
    difficulty: 'ADVANCED',
    requiredQuestions: 3,
    durationMinutes: 30,
    marksPerQuestion: 33.33,
    maxMarks: 100
  }
};

export function calculateRoundScoreFromCorrectCount(
  correctCount: number,
  totalQuestions: number
): number {
  const safeTotal = Math.max(1, totalQuestions);
  const safeCorrect = Math.max(0, correctCount);
  if (safeCorrect >= safeTotal) return 100;
  return Math.round(((safeCorrect * 100) / safeTotal) * 100) / 100;
}
