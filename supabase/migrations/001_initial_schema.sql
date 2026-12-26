-- ============================================================================
-- MIND DECODE — PostgreSQL & Supabase Database Schema
-- Migration 001: Core Tables, Constraints, Indexes, Seed Data, and RLS Policies
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. profiles
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('admin', 'participant')),
  full_name text NOT NULL,
  email text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 2. admins
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid UNIQUE NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  email text UNIQUE NOT NULL,
  full_name text NOT NULL,
  role_level text NOT NULL DEFAULT 'admin' CHECK (role_level IN ('super_admin', 'admin', 'evaluator')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 3. participants
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.participants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  full_name text NOT NULL CHECK (length(trim(full_name)) >= 2),
  register_number text NOT NULL CHECK (length(trim(register_number)) >= 2),
  college_name text NOT NULL DEFAULT '',
  normalized_register_number text GENERATED ALWAYS AS (upper(trim(register_number))) STORED UNIQUE,
  session_token uuid,
  is_active_session boolean NOT NULL DEFAULT false,
  disqualified boolean NOT NULL DEFAULT false,
  disqualification_reason text,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_participants_register ON public.participants(normalized_register_number);

-- ----------------------------------------------------------------------------
-- 4. rounds
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rounds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  round_number integer UNIQUE NOT NULL CHECK (round_number IN (1, 2, 3)),
  name text NOT NULL,
  difficulty text NOT NULL CHECK (difficulty IN ('BEGINNER', 'INTERMEDIATE', 'ADVANCED')),
  required_question_count integer NOT NULL CHECK (required_question_count > 0),
  duration_minutes integer NOT NULL CHECK (duration_minutes > 0),
  is_active boolean NOT NULL DEFAULT false,
  is_locked boolean NOT NULL DEFAULT false,
  is_paused boolean NOT NULL DEFAULT false,
  paused_at timestamptz,
  started_at timestamptz,
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Seed the 3 competition rounds idempotently
INSERT INTO public.rounds (round_number, name, difficulty, required_question_count, duration_minutes, is_active, is_locked)
VALUES
  (1, 'ROUND 1 – BEGINNER', 'BEGINNER', 5, 75, true, false),
  (2, 'ROUND 2 – INTERMEDIATE', 'INTERMEDIATE', 3, 45, false, true),
  (3, 'ROUND 3 – ADVANCED', 'ADVANCED', 3, 30, false, true)
ON CONFLICT (round_number) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 5. questions (+ protected admin-only question_answer_keys)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id uuid NOT NULL REFERENCES public.rounds(id) ON DELETE CASCADE,
  question_number integer NOT NULL CHECK (question_number >= 1),
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  code_content text NOT NULL,
  is_published boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES public.admins(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (round_id, question_number)
);

CREATE INDEX IF NOT EXISTS idx_questions_round_pub ON public.questions(round_id, is_published, question_number);

CREATE TABLE IF NOT EXISTS public.question_answer_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id uuid UNIQUE NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
  expected_output text NOT NULL DEFAULT '',
  evaluation_notes text NOT NULL DEFAULT '',
  updated_by uuid REFERENCES public.admins(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 6. round_permissions
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.round_permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  participant_id uuid NOT NULL REFERENCES public.participants(id) ON DELETE CASCADE,
  round_id uuid NOT NULL REFERENCES public.rounds(id) ON DELETE CASCADE,
  is_authorized boolean NOT NULL DEFAULT false,
  is_locked boolean NOT NULL DEFAULT false,
  authorized_by uuid REFERENCES public.admins(id) ON DELETE SET NULL,
  authorized_at timestamptz,
  locked_by uuid REFERENCES public.admins(id) ON DELETE SET NULL,
  locked_at timestamptz,
  UNIQUE (participant_id, round_id)
);

CREATE INDEX IF NOT EXISTS idx_round_permissions_part ON public.round_permissions(participant_id, round_id);

-- ----------------------------------------------------------------------------
-- 7. participant_round_progress
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.participant_round_progress (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  participant_id uuid NOT NULL REFERENCES public.participants(id) ON DELETE CASCADE,
  round_id uuid NOT NULL REFERENCES public.rounds(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'not_started'
    CHECK (status IN ('not_started', 'in_progress', 'completed', 'expired', 'locked', 'waiting_approval')),
  started_at timestamptz,
  server_deadline timestamptz,
  paused_at timestamptz,
  remaining_seconds_at_pause integer,
  completed_at timestamptz,
  expired_at timestamptz,
  extended_seconds integer NOT NULL DEFAULT 0,
  viewed_questions integer[] NOT NULL DEFAULT '{}'::integer[],
  current_question_number integer NOT NULL DEFAULT 1,
  completion_seconds integer,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (participant_id, round_id)
);

CREATE INDEX IF NOT EXISTS idx_progress_participant ON public.participant_round_progress(participant_id, round_id);
CREATE INDEX IF NOT EXISTS idx_progress_status ON public.participant_round_progress(status);

-- ----------------------------------------------------------------------------
-- 8. participant_live_status
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.participant_live_status (
  participant_id uuid PRIMARY KEY REFERENCES public.participants(id) ON DELETE CASCADE,
  current_round_number integer,
  activity_status text NOT NULL DEFAULT 'offline'
    CHECK (activity_status IN (
      'online_active',
      'viewing_questions',
      'inactive',
      'round_completed',
      'time_expired',
      'locked',
      'waiting_approval',
      'offline',
      'disqualified'
    )),
  current_question_number integer,
  tab_switch_count integer NOT NULL DEFAULT 0,
  is_online boolean NOT NULL DEFAULT false,
  last_heartbeat timestamptz,
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 9. monitoring_events
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.monitoring_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  participant_id uuid NOT NULL REFERENCES public.participants(id) ON DELETE CASCADE,
  round_id uuid REFERENCES public.rounds(id) ON DELETE SET NULL,
  round_number integer,
  event_type text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_monitoring_participant_time ON public.monitoring_events(participant_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 10. participant_round_results (+ evaluation_history)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.participant_round_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  participant_id uuid NOT NULL REFERENCES public.participants(id) ON DELETE CASCADE,
  round_id uuid NOT NULL REFERENCES public.rounds(id) ON DELETE CASCADE,
  marks_obtained numeric(6,2) NOT NULL CHECK (marks_obtained >= 0),
  max_marks numeric(6,2) NOT NULL CHECK (max_marks > 0),
  remarks text NOT NULL DEFAULT '',
  evaluated_by uuid REFERENCES public.admins(id) ON DELETE SET NULL,
  evaluated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.admins(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (marks_obtained <= max_marks),
  UNIQUE (participant_id, round_id)
);

CREATE INDEX IF NOT EXISTS idx_results_participant ON public.participant_round_results(participant_id, round_id);

CREATE TABLE IF NOT EXISTS public.evaluation_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  result_id uuid NOT NULL REFERENCES public.participant_round_results(id) ON DELETE CASCADE,
  participant_id uuid NOT NULL REFERENCES public.participants(id) ON DELETE CASCADE,
  round_id uuid NOT NULL REFERENCES public.rounds(id) ON DELETE CASCADE,
  previous_marks numeric(6,2),
  updated_marks numeric(6,2) NOT NULL,
  max_marks numeric(6,2) NOT NULL,
  reason text NOT NULL DEFAULT '',
  evaluator_id uuid REFERENCES public.admins(id) ON DELETE SET NULL,
  evaluator_email text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 11. notifications
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  participant_id uuid REFERENCES public.participants(id) ON DELETE CASCADE,
  participant_name text NOT NULL,
  register_number text NOT NULL,
  event_type text NOT NULL,
  round_number integer,
  message text NOT NULL,
  is_read boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notifications_unread ON public.notifications(is_read, created_at DESC);

-- ----------------------------------------------------------------------------
-- 12. admin_audit_logs
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid REFERENCES public.admins(id) ON DELETE SET NULL,
  admin_email text,
  action text NOT NULL,
  affected_table text,
  affected_id uuid,
  affected_label text,
  previous_value jsonb,
  new_value jsonb,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_time ON public.admin_audit_logs(created_at DESC);

-- ----------------------------------------------------------------------------
-- 13. leaderboard_settings
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.leaderboard_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  singleton boolean UNIQUE NOT NULL DEFAULT true CHECK (singleton = true),
  public_leaderboard_enabled boolean NOT NULL DEFAULT false,
  results_published boolean NOT NULL DEFAULT false,
  competition_title text NOT NULL DEFAULT 'MIND DECODE',
  competition_subtitle text NOT NULL DEFAULT 'CODE PREDICTION CHALLENGE',
  kiosk_instructions_enabled boolean NOT NULL DEFAULT true,
  updated_by uuid REFERENCES public.admins(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.leaderboard_settings (singleton, public_leaderboard_enabled, results_published)
VALUES (true, false, false)
ON CONFLICT (singleton) DO NOTHING;

-- ============================================================================
-- Helper Function: is_admin()
-- ============================================================================
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.admins a
    WHERE a.profile_id = auth.uid()
      AND a.is_active = true
  );
$$;

CREATE OR REPLACE FUNCTION public.current_admin_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT a.id
  FROM public.admins a
  WHERE a.profile_id = auth.uid()
    AND a.is_active = true
  LIMIT 1;
$$;

-- ============================================================================
-- Row Level Security (RLS)
-- Strict default-deny. Admin has authenticated access; participants access ONLY
-- sanitized views/RPCs validated by session_token and server-side round checks.
-- ============================================================================
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rounds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.question_answer_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.round_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.participant_round_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.participant_live_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monitoring_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.participant_round_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.evaluation_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leaderboard_settings ENABLE ROW LEVEL SECURITY;

-- profiles
DROP POLICY IF EXISTS "Admins can view all profiles" ON public.profiles;
CREATE POLICY "Admins can view all profiles" ON public.profiles
  FOR SELECT USING (public.is_admin() OR id = auth.uid());
DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
CREATE POLICY "Users can update own profile" ON public.profiles
  FOR UPDATE USING (id = auth.uid());

-- admins
DROP POLICY IF EXISTS "Admins can view admins" ON public.admins;
CREATE POLICY "Admins can view admins" ON public.admins
  FOR SELECT USING (public.is_admin() OR profile_id = auth.uid());
DROP POLICY IF EXISTS "Admins can manage admins" ON public.admins;
CREATE POLICY "Admins can manage admins" ON public.admins
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- participants (admin full access; no direct anon read so private records aren't scraped)
DROP POLICY IF EXISTS "Admins full access participants" ON public.participants;
CREATE POLICY "Admins full access participants" ON public.participants
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- rounds (public metadata readable, admin full control)
DROP POLICY IF EXISTS "Anyone can view round metadata" ON public.rounds;
CREATE POLICY "Anyone can view round metadata" ON public.rounds
  FOR SELECT USING (true);
DROP POLICY IF EXISTS "Admins manage rounds" ON public.rounds;
CREATE POLICY "Admins manage rounds" ON public.rounds
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- questions (STRICT: admins only! Participants must use get_round_questions RPC)
DROP POLICY IF EXISTS "Admins manage questions" ON public.questions;
CREATE POLICY "Admins manage questions" ON public.questions
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- question_answer_keys (STRICT: admins only!)
DROP POLICY IF EXISTS "Admins manage answer keys" ON public.question_answer_keys;
CREATE POLICY "Admins manage answer keys" ON public.question_answer_keys
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- round_permissions
DROP POLICY IF EXISTS "Admins manage round permissions" ON public.round_permissions;
CREATE POLICY "Admins manage round permissions" ON public.round_permissions
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- participant_round_progress
DROP POLICY IF EXISTS "Admins manage progress" ON public.participant_round_progress;
CREATE POLICY "Admins manage progress" ON public.participant_round_progress
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- participant_live_status
DROP POLICY IF EXISTS "Admins manage live status" ON public.participant_live_status;
CREATE POLICY "Admins manage live status" ON public.participant_live_status
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- monitoring_events
DROP POLICY IF EXISTS "Admins read monitoring events" ON public.monitoring_events;
CREATE POLICY "Admins read monitoring events" ON public.monitoring_events
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- participant_round_results
DROP POLICY IF EXISTS "Admins manage results" ON public.participant_round_results;
CREATE POLICY "Admins manage results" ON public.participant_round_results
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- evaluation_history
DROP POLICY IF EXISTS "Admins view evaluation history" ON public.evaluation_history;
CREATE POLICY "Admins view evaluation history" ON public.evaluation_history
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- notifications
DROP POLICY IF EXISTS "Admins manage notifications" ON public.notifications;
CREATE POLICY "Admins manage notifications" ON public.notifications
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- admin_audit_logs
DROP POLICY IF EXISTS "Admins view audit logs" ON public.admin_audit_logs;
CREATE POLICY "Admins view audit logs" ON public.admin_audit_logs
  FOR SELECT USING (public.is_admin());
DROP POLICY IF EXISTS "Admins insert audit logs" ON public.admin_audit_logs;
CREATE POLICY "Admins insert audit logs" ON public.admin_audit_logs
  FOR INSERT WITH CHECK (public.is_admin());

-- leaderboard_settings (public can see publish flags, admin can update)
DROP POLICY IF EXISTS "Public read leaderboard settings" ON public.leaderboard_settings;
CREATE POLICY "Public read leaderboard settings" ON public.leaderboard_settings
  FOR SELECT USING (true);
DROP POLICY IF EXISTS "Admins update leaderboard settings" ON public.leaderboard_settings;
CREATE POLICY "Admins update leaderboard settings" ON public.leaderboard_settings
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- ============================================================================
-- Enable Supabase Realtime on tables used for live updates
-- ============================================================================
DO $$
DECLARE
  tbl text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH tbl IN ARRAY ARRAY[
      'rounds',
      'participant_live_status',
      'participant_round_progress',
      'round_permissions',
      'notifications',
      'monitoring_events',
      'participant_round_results',
      'leaderboard_settings'
    ] LOOP
      BEGIN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', tbl);
      EXCEPTION
        WHEN duplicate_object THEN NULL;
      END;
    END LOOP;
  END IF;
END $$;
