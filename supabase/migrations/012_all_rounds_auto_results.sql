-- ============================================================================
-- MIND DECODE — Migration 012: All-in-One Catch-Up for Multi-Round Results,
-- Auto-Evaluation, Test-Cases, Round Counts (5 / 3 / 3), and College Name
-- Safe & idempotent: can be run once in Supabase SQL Editor.
-- ============================================================================

-- 1. Update round question counts (Round 1: 5, Round 2: 3, Round 3: 3)
UPDATE public.rounds
SET required_question_count = CASE round_number
  WHEN 1 THEN 5
  WHEN 2 THEN 3
  WHEN 3 THEN 3
  ELSE required_question_count
END,
updated_at = now()
WHERE round_number IN (1, 2, 3);

-- 2. Participant college_name support
ALTER TABLE public.participants
  ADD COLUMN IF NOT EXISTS college_name text NOT NULL DEFAULT '';

DROP FUNCTION IF EXISTS public.participant_login(text, text, uuid);

CREATE OR REPLACE FUNCTION public.participant_login(
  p_full_name text,
  p_register_number text,
  p_college_name text DEFAULT '',
  p_existing_token uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_name text := trim(coalesce(p_full_name, ''));
  v_clean_reg text := upper(trim(coalesce(p_register_number, '')));
  v_clean_college text := trim(coalesce(p_college_name, ''));
  v_part public.participants;
  v_live public.participant_live_status;
  v_new_token uuid := gen_random_uuid();
  v_round1 public.rounds;
  v_is_reconnect boolean := false;
BEGIN
  IF length(v_clean_name) < 2 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Full name must be at least 2 characters.' USING ERRCODE = 'P0001';
  END IF;

  IF length(v_clean_reg) < 2 OR v_clean_reg !~ '^[A-Z0-9\-_/]+$' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Register number must contain at least 2 valid alphanumeric characters.' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_part
  FROM public.participants
  WHERE normalized_register_number = v_clean_reg;

  IF FOUND THEN
    IF v_part.disqualified THEN
      RAISE EXCEPTION 'DISQUALIFIED: Register number % is disqualified. Contact the administrator.', v_clean_reg USING ERRCODE = 'P0001';
    END IF;

    IF lower(trim(v_part.full_name)) <> lower(v_clean_name) THEN
      RAISE EXCEPTION 'INVALID_LOGIN: Register number % is already registered to another participant name.', v_clean_reg USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_live FROM public.participant_live_status WHERE participant_id = v_part.id;

    IF v_part.is_active_session
       AND (p_existing_token IS NULL OR v_part.session_token IS DISTINCT FROM p_existing_token)
       AND v_live.last_heartbeat IS NOT NULL
       AND v_live.last_heartbeat > (now() - interval '90 seconds') THEN
      RAISE EXCEPTION 'DUPLICATE_SESSION: Register number % is already active in another browser/device. Ask an admin to reset the session if needed.', v_clean_reg USING ERRCODE = 'P0001';
    END IF;

    v_is_reconnect := true;

    UPDATE public.participants
    SET college_name = CASE
          WHEN length(v_clean_college) >= 2 THEN v_clean_college
          ELSE college_name
        END,
        session_token = v_new_token,
        is_active_session = true,
        last_login_at = now(),
        updated_at = now()
    WHERE id = v_part.id
    RETURNING * INTO v_part;
  ELSE
    INSERT INTO public.participants (
      full_name, register_number, college_name, session_token, is_active_session, last_login_at
    )
    VALUES (v_clean_name, v_clean_reg, v_clean_college, v_new_token, true, now())
    RETURNING * INTO v_part;

    INSERT INTO public.round_permissions (participant_id, round_id, is_authorized, authorized_at)
    SELECT v_part.id, r.id, (r.round_number = 1), CASE WHEN r.round_number = 1 THEN now() ELSE NULL END
    FROM public.rounds r
    ON CONFLICT (participant_id, round_id) DO NOTHING;

    INSERT INTO public.participant_round_progress (participant_id, round_id, status)
    SELECT v_part.id, r.id, CASE WHEN r.round_number = 1 THEN 'not_started' ELSE 'waiting_approval' END
    FROM public.rounds r
    ON CONFLICT (participant_id, round_id) DO NOTHING;
  END IF;

  INSERT INTO public.participant_live_status (
    participant_id, activity_status, is_online, last_heartbeat, last_activity_at, updated_at
  ) VALUES (
    v_part.id, 'online_active', true, now(), now(), now()
  )
  ON CONFLICT (participant_id) DO UPDATE SET
    activity_status = CASE
      WHEN participant_live_status.activity_status IN ('locked', 'disqualified') THEN participant_live_status.activity_status
      ELSE 'online_active'
    END,
    is_online = true,
    last_heartbeat = now(),
    last_activity_at = now(),
    updated_at = now();

  SELECT * INTO v_round1 FROM public.rounds WHERE round_number = 1;

  INSERT INTO public.monitoring_events (participant_id, round_id, round_number, event_type, details)
  VALUES (
    v_part.id, v_round1.id, NULL,
    CASE WHEN v_is_reconnect THEN 'reconnect' ELSE 'login' END,
    jsonb_build_object(
      'register_number', v_part.register_number,
      'college_name', v_part.college_name
    )
  );

  INSERT INTO public.notifications (
    participant_id, participant_name, register_number, event_type, round_number, message
  ) VALUES (
    v_part.id,
    v_part.full_name,
    v_part.register_number,
    CASE WHEN v_is_reconnect THEN 'participant_reconnected' ELSE 'participant_login' END,
    NULL,
    CASE
      WHEN v_is_reconnect THEN format('%s (%s) reconnected to Mind Decode', v_part.full_name, v_part.register_number)
      ELSE format('%s (%s) logged into Mind Decode', v_part.full_name, v_part.register_number)
    END
  );

  RETURN jsonb_build_object(
    'participant', jsonb_build_object(
      'id', v_part.id,
      'full_name', v_part.full_name,
      'register_number', v_part.register_number,
      'college_name', v_part.college_name,
      'disqualified', v_part.disqualified
    ),
    'session_token', v_new_token,
    'server_now', now()
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.participant_login(text, text, text, uuid) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.participant_restore_session(
  p_participant_id uuid,
  p_session_token uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_part public.participants;
BEGIN
  v_part := public._validate_participant_session(p_participant_id, p_session_token);

  UPDATE public.participant_live_status
  SET is_online = true,
      last_heartbeat = now(),
      last_activity_at = now(),
      updated_at = now()
  WHERE participant_id = v_part.id;

  RETURN jsonb_build_object(
    'participant', jsonb_build_object(
      'id', v_part.id,
      'full_name', v_part.full_name,
      'register_number', v_part.register_number,
      'college_name', v_part.college_name,
      'disqualified', v_part.disqualified
    ),
    'session_token', v_part.session_token,
    'server_now', now()
  );
END;
$$;

-- 3. Multi-test-case schema & answer submissions support
CREATE TABLE IF NOT EXISTS public.question_test_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id uuid NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
  case_number integer NOT NULL CHECK (case_number >= 1),
  input_data text NOT NULL DEFAULT '',
  expected_output text NOT NULL DEFAULT '',
  is_hidden boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (question_id, case_number)
);

CREATE INDEX IF NOT EXISTS idx_question_test_cases_qid
  ON public.question_test_cases(question_id, case_number);

DROP TRIGGER IF EXISTS trg_touch_question_test_cases ON public.question_test_cases;
CREATE TRIGGER trg_touch_question_test_cases
  BEFORE UPDATE ON public.question_test_cases
  FOR EACH ROW EXECUTE FUNCTION public._touch_updated_at();

ALTER TABLE public.question_test_cases ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage question test cases" ON public.question_test_cases;
CREATE POLICY "Admins manage question test cases" ON public.question_test_cases
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

REVOKE ALL ON public.question_test_cases FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.question_test_cases TO authenticated;

ALTER TABLE public.participant_answer_submissions
  ADD COLUMN IF NOT EXISTS testcase_answers jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE OR REPLACE FUNCTION public._normalize_output_text(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT trim(
    regexp_replace(
      replace(replace(coalesce(p_text, ''), chr(160), ' '), E'\r\n', E'\n'),
      '[ \t]+\n',
      E'\n',
      'g'
    )
  );
$$;

CREATE OR REPLACE FUNCTION public._did_participant_pass_question(
  p_question_id uuid,
  p_answer_text text,
  p_testcase_answers jsonb
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tc_count integer := 0;
  v_tc public.question_test_cases;
  v_submitted text;
  v_expected text;
  v_key_expected text;
BEGIN
  SELECT count(*)::integer INTO v_tc_count
  FROM public.question_test_cases
  WHERE question_id = p_question_id;

  IF v_tc_count > 0 THEN
    FOR v_tc IN
      SELECT * FROM public.question_test_cases
      WHERE question_id = p_question_id
      ORDER BY case_number ASC
    LOOP
      v_expected := public._normalize_output_text(v_tc.expected_output);
      IF v_expected = '' THEN
        RETURN false;
      END IF;

      v_submitted := coalesce(
        p_testcase_answers ->> v_tc.case_number::text,
        CASE WHEN v_tc.case_number = 1 THEN p_answer_text ELSE '' END,
        ''
      );

      IF public._normalize_output_text(v_submitted) <> v_expected THEN
        RETURN false;
      END IF;
    END LOOP;
    RETURN true;
  END IF;

  SELECT expected_output INTO v_key_expected
  FROM public.question_answer_keys
  WHERE question_id = p_question_id;

  v_expected := public._normalize_output_text(v_key_expected);
  IF v_expected = '' THEN
    RETURN false;
  END IF;

  RETURN public._normalize_output_text(p_answer_text) = v_expected;
END;
$$;

-- Drop legacy 5-arg overload so 6-arg default NULL overload is unambiguous
DROP FUNCTION IF EXISTS public.save_participant_answer(uuid, uuid, integer, uuid, text);

CREATE OR REPLACE FUNCTION public.save_participant_answer(
  p_participant_id uuid,
  p_session_token uuid,
  p_round_number integer,
  p_question_id uuid,
  p_answer_text text,
  p_testcase_answers jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_part public.participants;
  v_round public.rounds;
  v_perm public.round_permissions;
  v_prog public.participant_round_progress;
  v_q public.questions;
  v_saved public.participant_answer_submissions;
BEGIN
  v_part := public._validate_participant_session(p_participant_id, p_session_token);

  SELECT * INTO v_round FROM public.rounds WHERE round_number = p_round_number;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Round % does not exist.', p_round_number USING ERRCODE = 'P0001';
  END IF;

  IF v_round.is_locked OR NOT v_round.is_active THEN
    RAISE EXCEPTION 'ROUND_LOCKED: Round % is locked and no longer accepts answers.', p_round_number USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_perm FROM public.round_permissions
  WHERE participant_id = v_part.id AND round_id = v_round.id;

  IF NOT FOUND OR NOT v_perm.is_authorized OR v_perm.is_locked THEN
    RAISE EXCEPTION 'UNAUTHORIZED: You are not authorized to submit answers for Round %.', p_round_number USING ERRCODE = 'P0001';
  END IF;

  v_prog := public._expire_if_deadline_passed(v_part.id, v_round.id);
  IF v_prog IS NULL OR v_prog.status <> 'in_progress' THEN
    RAISE EXCEPTION 'ROUND_CLOSED: Round % is not in progress (status: %).', p_round_number, coalesce(v_prog.status, 'not_started') USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_q FROM public.questions
  WHERE id = p_question_id AND round_id = v_round.id AND is_published = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVALID_QUESTION: Question is not published or does not belong to Round %.', p_round_number USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.participant_answer_submissions (
    participant_id, round_id, question_id, question_number, answer_text, testcase_answers
  ) VALUES (
    v_part.id, v_round.id, v_q.id, v_q.question_number,
    coalesce(p_answer_text, ''),
    coalesce(p_testcase_answers, '{}'::jsonb)
  )
  ON CONFLICT (participant_id, question_id) DO UPDATE SET
    question_number = EXCLUDED.question_number,
    answer_text = EXCLUDED.answer_text,
    testcase_answers = coalesce(p_testcase_answers, participant_answer_submissions.testcase_answers),
    updated_at = now()
  RETURNING * INTO v_saved;

  UPDATE public.participant_live_status
  SET last_heartbeat = now(),
      last_activity_at = now(),
      updated_at = now()
  WHERE participant_id = v_part.id;

  RETURN jsonb_build_object(
    'saved', true,
    'question_id', v_saved.question_id,
    'question_number', v_saved.question_number,
    'updated_at', v_saved.updated_at
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.save_participant_answer(uuid, uuid, integer, uuid, text, jsonb) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_participant_own_answers(
  p_participant_id uuid,
  p_session_token uuid,
  p_round_number integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_part public.participants;
  v_round public.rounds;
  v_rows jsonb;
BEGIN
  v_part := public._validate_participant_session(p_participant_id, p_session_token);
  SELECT * INTO v_round FROM public.rounds WHERE round_number = p_round_number;
  IF NOT FOUND THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'question_id', s.question_id,
      'question_number', s.question_number,
      'answer_text', s.answer_text,
      'testcase_answers', s.testcase_answers,
      'updated_at', s.updated_at
    ) ORDER BY s.question_number ASC
  ), '[]'::jsonb)
  INTO v_rows
  FROM public.participant_answer_submissions s
  WHERE s.participant_id = v_part.id AND s.round_id = v_round.id;

  RETURN v_rows;
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_participant_own_answers(uuid, uuid, integer) TO anon, authenticated;

-- 4. Automatic evaluator & round completion / expiry / malpractice hooks
CREATE OR REPLACE FUNCTION public._auto_evaluate_participant_round_internal(
  p_participant_id uuid,
  p_round_id uuid,
  p_evaluator_id uuid DEFAULT NULL,
  p_evaluator_email text DEFAULT 'System Auto-Evaluator',
  p_marks_per_question numeric DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_round public.rounds;
  v_part public.participants;
  v_total_q integer := 1;
  v_correct_count integer := 0;
  v_marks numeric := 0;
  v_max numeric := 100;
  v_remarks text;
  v_existing public.participant_round_results;
  v_result_id uuid;
BEGIN
  SELECT * INTO v_round FROM public.rounds WHERE id = p_round_id;
  SELECT * INTO v_part FROM public.participants WHERE id = p_participant_id;
  IF NOT FOUND OR v_round.id IS NULL THEN
    RETURN jsonb_build_object('evaluated', false);
  END IF;

  v_total_q := GREATEST(v_round.required_question_count, 1);

  SELECT count(*)::integer INTO v_correct_count
  FROM public.participant_answer_submissions s
  JOIN public.questions q ON q.id = s.question_id
  WHERE s.participant_id = p_participant_id
    AND s.round_id = v_round.id
    AND q.is_published = true
    AND public._did_participant_pass_question(q.id, s.answer_text, s.testcase_answers);

  IF p_marks_per_question IS NULL THEN
    v_max := 100;
    IF v_correct_count >= v_total_q THEN
      v_marks := 100;
    ELSE
      v_marks := ROUND((v_correct_count::numeric * 100.0) / v_total_q, 2);
    END IF;
    v_remarks := format(
      'Auto-evaluated: %s / %s correct (%s marks/Q) -> %s / 100',
      v_correct_count, v_total_q, ROUND(100.0 / v_total_q, 2), v_marks
    );
  ELSE
    v_max := v_total_q * p_marks_per_question;
    v_marks := ROUND(v_correct_count * p_marks_per_question, 2);
    v_remarks := format(
      'Auto-evaluated: %s / %s correct (%s marks/Q)',
      v_correct_count, v_total_q, p_marks_per_question
    );
  END IF;

  SELECT * INTO v_existing
  FROM public.participant_round_results
  WHERE participant_id = p_participant_id AND round_id = v_round.id;

  IF FOUND THEN
    UPDATE public.participant_round_results
    SET marks_obtained = v_marks,
        max_marks = v_max,
        remarks = v_remarks,
        updated_by = coalesce(p_evaluator_id, updated_by),
        updated_at = now()
    WHERE id = v_existing.id
    RETURNING id INTO v_result_id;

    INSERT INTO public.evaluation_history (
      result_id, participant_id, round_id, previous_marks, updated_marks, max_marks,
      reason, evaluator_id, evaluator_email
    ) VALUES (
      v_result_id, p_participant_id, v_round.id, v_existing.marks_obtained, v_marks, v_max,
      'Automatic round-completion evaluation', p_evaluator_id, p_evaluator_email
    );
  ELSE
    INSERT INTO public.participant_round_results (
      participant_id, round_id, marks_obtained, max_marks, remarks, evaluated_by, updated_by
    ) VALUES (
      p_participant_id, v_round.id, v_marks, v_max, v_remarks, p_evaluator_id, p_evaluator_id
    )
    RETURNING id INTO v_result_id;

    INSERT INTO public.evaluation_history (
      result_id, participant_id, round_id, previous_marks, updated_marks, max_marks,
      reason, evaluator_id, evaluator_email
    ) VALUES (
      v_result_id, p_participant_id, v_round.id, NULL, v_marks, v_max,
      'Automatic round-completion evaluation', p_evaluator_id, p_evaluator_email
    );
  END IF;

  RETURN jsonb_build_object(
    'evaluated', true,
    'participant_id', p_participant_id,
    'round_number', v_round.round_number,
    'correct_count', v_correct_count,
    'total_questions', v_total_q,
    'marks_obtained', v_marks,
    'max_marks', v_max
  );
END;
$$;

CREATE OR REPLACE FUNCTION public._expire_if_deadline_passed(
  p_participant_id uuid,
  p_round_id uuid
)
RETURNS public.participant_round_progress
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prog public.participant_round_progress;
  v_round public.rounds;
  v_part public.participants;
  v_eval jsonb;
BEGIN
  SELECT * INTO v_prog
  FROM public.participant_round_progress
  WHERE participant_id = p_participant_id AND round_id = p_round_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_round FROM public.rounds WHERE id = p_round_id;

  IF v_prog.status = 'in_progress'
     AND NOT v_round.is_paused
     AND v_prog.server_deadline IS NOT NULL
     AND now() >= v_prog.server_deadline THEN

    UPDATE public.participant_round_progress
    SET status = 'expired',
        expired_at = v_prog.server_deadline,
        completion_seconds = GREATEST(0, EXTRACT(EPOCH FROM (v_prog.server_deadline - started_at))::integer),
        updated_at = now()
    WHERE id = v_prog.id
    RETURNING * INTO v_prog;

    UPDATE public.round_permissions
    SET is_locked = true,
        locked_at = now()
    WHERE participant_id = p_participant_id AND round_id = p_round_id;

    UPDATE public.participant_live_status
    SET activity_status = 'time_expired',
        updated_at = now()
    WHERE participant_id = p_participant_id;

    v_eval := public._auto_evaluate_participant_round_internal(p_participant_id, p_round_id);

    SELECT * INTO v_part FROM public.participants WHERE id = p_participant_id;

    INSERT INTO public.notifications (
      participant_id, participant_name, register_number, event_type, round_number, message
    ) VALUES (
      p_participant_id, v_part.full_name, v_part.register_number, 'timer_expired', v_round.round_number,
      format('%s (%s) timer expired for Round %s — Auto-evaluated: %s / %s',
             v_part.full_name, v_part.register_number, v_round.round_number,
             coalesce(v_eval->>'marks_obtained', '0'), coalesce(v_eval->>'max_marks', '100'))
    );

    INSERT INTO public.monitoring_events (
      participant_id, round_id, round_number, event_type, details
    ) VALUES (
      p_participant_id, p_round_id, v_round.round_number, 'timer_expired',
      jsonb_build_object('expired_at', v_prog.expired_at)
    );
  END IF;

  RETURN v_prog;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_participant_round(
  p_participant_id uuid,
  p_session_token uuid,
  p_round_number integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_part public.participants;
  v_round public.rounds;
  v_prog public.participant_round_progress;
  v_eval jsonb;
BEGIN
  v_part := public._validate_participant_session(p_participant_id, p_session_token);
  SELECT * INTO v_round FROM public.rounds WHERE round_number = p_round_number;

  v_prog := public._expire_if_deadline_passed(v_part.id, v_round.id);

  IF v_prog.status = 'in_progress' THEN
    UPDATE public.participant_round_progress
    SET status = 'completed',
        completed_at = now(),
        completion_seconds = GREATEST(0, EXTRACT(EPOCH FROM (now() - started_at))::integer),
        updated_at = now()
    WHERE id = v_prog.id
    RETURNING * INTO v_prog;

    UPDATE public.participant_live_status
    SET activity_status = 'round_completed',
        last_heartbeat = now(),
        last_activity_at = now(),
        updated_at = now()
    WHERE participant_id = v_part.id;

    INSERT INTO public.monitoring_events (participant_id, round_id, round_number, event_type, details)
    VALUES (
      v_part.id, v_round.id, v_round.round_number, 'round_complete',
      jsonb_build_object('completion_seconds', v_prog.completion_seconds)
    );

    v_eval := public._auto_evaluate_participant_round_internal(v_part.id, v_round.id);

    INSERT INTO public.notifications (
      participant_id, participant_name, register_number, event_type, round_number, message
    ) VALUES (
      v_part.id, v_part.full_name, v_part.register_number, 'round_completed', v_round.round_number,
      format('%s (%s) completed Round %s — Auto-evaluated: %s / %s',
             v_part.full_name, v_part.register_number, v_round.round_number,
             coalesce(v_eval->>'marks_obtained', '0'), coalesce(v_eval->>'max_marks', '100'))
    );
  ELSIF v_prog.status IN ('completed', 'expired') THEN
    v_eval := public._auto_evaluate_participant_round_internal(v_part.id, v_round.id);
  END IF;

  RETURN jsonb_build_object(
    'status', v_prog.status,
    'completed_at', coalesce(v_prog.completed_at, v_prog.expired_at),
    'evaluation', v_eval
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.record_monitoring_event(
  p_participant_id uuid,
  p_session_token uuid,
  p_round_number integer,
  p_event_type text,
  p_details jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_part public.participants;
  v_round public.rounds;
  v_prog public.participant_round_progress;
  v_new_count integer;
  v_round_switches integer := 0;
  v_auto_finished boolean := false;
  v_eval jsonb;
BEGIN
  v_part := public._validate_participant_session(p_participant_id, p_session_token);
  SELECT * INTO v_round FROM public.rounds WHERE round_number = p_round_number;

  INSERT INTO public.monitoring_events (participant_id, round_id, round_number, event_type, details)
  VALUES (v_part.id, v_round.id, p_round_number, p_event_type, coalesce(p_details, '{}'::jsonb));

  IF p_event_type IN ('tab_switch', 'window_blur') THEN
    UPDATE public.participant_live_status
    SET tab_switch_count = tab_switch_count + 1,
        last_activity_at = now(),
        updated_at = now()
    WHERE participant_id = v_part.id
    RETURNING tab_switch_count INTO v_new_count;

    IF v_round.id IS NOT NULL THEN
      SELECT * INTO v_prog
      FROM public.participant_round_progress
      WHERE participant_id = v_part.id AND round_id = v_round.id;

      SELECT count(*)::integer INTO v_round_switches
      FROM public.monitoring_events
      WHERE participant_id = v_part.id
        AND round_id = v_round.id
        AND event_type IN ('tab_switch', 'window_blur')
        AND created_at >= coalesce(v_prog.started_at, now() - interval '1 day');

      IF v_round_switches >= 5 THEN
        IF v_prog.id IS NOT NULL AND v_prog.status = 'in_progress' THEN
          UPDATE public.participant_round_progress
          SET status = 'completed',
              completed_at = now(),
              completion_seconds = GREATEST(0, EXTRACT(EPOCH FROM (now() - started_at))::integer),
              updated_at = now()
          WHERE id = v_prog.id;

          UPDATE public.round_permissions
          SET is_locked = true,
              locked_at = now()
          WHERE participant_id = v_part.id AND round_id = v_round.id;

          UPDATE public.participant_live_status
          SET activity_status = 'round_completed',
              updated_at = now()
          WHERE participant_id = v_part.id;

          v_eval := public._auto_evaluate_participant_round_internal(v_part.id, v_round.id);

          INSERT INTO public.monitoring_events (participant_id, round_id, round_number, event_type, details)
          VALUES (
            v_part.id, v_round.id, p_round_number, 'malpractice_auto_finish',
            jsonb_build_object('round_tab_switches', v_round_switches)
          );

          INSERT INTO public.notifications (
            participant_id, participant_name, register_number, event_type, round_number, message
          ) VALUES (
            v_part.id, v_part.full_name, v_part.register_number, 'malpractice_auto_finish', p_round_number,
            format('%s (%s) exceeded 4 tab-switch warnings (5th switch) in Round %s — auto-finished & evaluated: %s / %s',
                   v_part.full_name, v_part.register_number, p_round_number,
                   coalesce(v_eval->>'marks_obtained', '0'), coalesce(v_eval->>'max_marks', '100'))
          );
        END IF;
        v_auto_finished := true;
      ELSE
        INSERT INTO public.notifications (
          participant_id, participant_name, register_number, event_type, round_number, message
        ) VALUES (
          v_part.id, v_part.full_name, v_part.register_number, 'tab_switch', p_round_number,
          format('%s (%s) tab-switch warning %s/4 in Round %s (Total: %s)',
                 v_part.full_name, v_part.register_number, v_round_switches, p_round_number, v_new_count)
        );
      END IF;
    END IF;
  ELSIF p_event_type = 'inactive' THEN
    UPDATE public.participant_live_status
    SET activity_status = 'inactive',
        updated_at = now()
    WHERE participant_id = v_part.id;

    INSERT INTO public.notifications (
      participant_id, participant_name, register_number, event_type, round_number, message
    ) VALUES (
      v_part.id, v_part.full_name, v_part.register_number, 'participant_inactive', p_round_number,
      format('%s (%s) appears inactive in Round %s', v_part.full_name, v_part.register_number, coalesce(p_round_number::text, '-'))
    );
  END IF;

  SELECT tab_switch_count INTO v_new_count FROM public.participant_live_status WHERE participant_id = v_part.id;

  RETURN jsonb_build_object(
    'recorded', true,
    'tab_switch_count', coalesce(v_new_count, 0),
    'round_tab_switches', v_round_switches,
    'auto_finished', v_auto_finished,
    'evaluation', v_eval
  );
END;
$$;

-- 5. Participant portal state returns college_name + evaluated result for EVERY finished round
CREATE OR REPLACE FUNCTION public.get_participant_portal_state(
  p_participant_id uuid,
  p_session_token uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_part public.participants;
  v_r public.rounds;
  v_prog public.participant_round_progress;
  v_perm public.round_permissions;
  v_res public.participant_round_results;
  v_pub_count integer;
  v_rounds_json jsonb := '[]'::jsonb;
  v_ui_status text;
  v_remaining integer;
  v_result_json jsonb;
BEGIN
  v_part := public._validate_participant_session(p_participant_id, p_session_token);

  FOR v_r IN SELECT * FROM public.rounds ORDER BY round_number ASC LOOP
    INSERT INTO public.round_permissions (participant_id, round_id, is_authorized, authorized_at)
    VALUES (v_part.id, v_r.id, (v_r.round_number = 1), CASE WHEN v_r.round_number = 1 THEN now() ELSE NULL END)
    ON CONFLICT (participant_id, round_id) DO NOTHING;

    INSERT INTO public.participant_round_progress (participant_id, round_id, status)
    VALUES (v_part.id, v_r.id, CASE WHEN v_r.round_number = 1 THEN 'not_started' ELSE 'waiting_approval' END)
    ON CONFLICT (participant_id, round_id) DO NOTHING;

    PERFORM public._expire_if_deadline_passed(v_part.id, v_r.id);

    SELECT * INTO v_perm FROM public.round_permissions WHERE participant_id = v_part.id AND round_id = v_r.id;
    SELECT * INTO v_prog FROM public.participant_round_progress WHERE participant_id = v_part.id AND round_id = v_r.id;
    SELECT count(*) INTO v_pub_count FROM public.questions WHERE round_id = v_r.id AND is_published = true;

    v_result_json := NULL;
    IF v_prog.status IN ('completed', 'expired') THEN
      SELECT * INTO v_res
      FROM public.participant_round_results
      WHERE participant_id = v_part.id AND round_id = v_r.id;

      IF NOT FOUND THEN
        -- Backfill automatic evaluation cleanly if answers were finished prior to migration
        PERFORM public._auto_evaluate_participant_round_internal(v_part.id, v_r.id);
        SELECT * INTO v_res
        FROM public.participant_round_results
        WHERE participant_id = v_part.id AND round_id = v_r.id;
      END IF;

      IF FOUND THEN
        v_result_json := jsonb_build_object(
          'marks_obtained', v_res.marks_obtained,
          'max_marks', v_res.max_marks,
          'percentage', CASE WHEN v_res.max_marks > 0 THEN ROUND((v_res.marks_obtained / v_res.max_marks) * 100, 2) ELSE 0 END,
          'remarks', v_res.remarks,
          'evaluated_at', v_res.updated_at
        );
      END IF;
    END IF;

    IF v_prog.status = 'in_progress' THEN
      IF v_r.is_paused AND v_prog.remaining_seconds_at_pause IS NOT NULL THEN
        v_remaining := v_prog.remaining_seconds_at_pause;
      ELSIF v_prog.server_deadline IS NOT NULL THEN
        v_remaining := GREATEST(0, EXTRACT(EPOCH FROM (v_prog.server_deadline - now()))::integer);
      ELSE
        v_remaining := v_r.duration_minutes * 60;
      END IF;
    ELSE
      v_remaining := v_r.duration_minutes * 60;
    END IF;

    IF v_prog.status = 'completed' THEN
      v_ui_status := 'Completed';
    ELSIF v_prog.status = 'expired' THEN
      v_ui_status := 'Locked';
    ELSIF v_perm.is_locked OR v_prog.status = 'locked' OR v_r.is_locked THEN
      v_ui_status := 'Locked';
    ELSIF v_prog.status = 'in_progress' THEN
      v_ui_status := 'In Progress';
    ELSIF NOT v_perm.is_authorized THEN
      v_ui_status := 'Waiting for Admin Approval';
    ELSIF NOT v_r.is_active OR v_pub_count = 0 THEN
      v_ui_status := 'Locked';
    ELSE
      v_ui_status := 'Available';
    END IF;

    v_rounds_json := v_rounds_json || jsonb_build_object(
      'round_id', v_r.id,
      'round_number', v_r.round_number,
      'name', v_r.name,
      'difficulty', v_r.difficulty,
      'required_question_count', v_r.required_question_count,
      'published_question_count', v_pub_count,
      'duration_minutes', v_r.duration_minutes,
      'is_round_active', v_r.is_active,
      'is_round_locked', v_r.is_locked,
      'is_round_paused', v_r.is_paused,
      'is_authorized', v_perm.is_authorized,
      'is_participant_locked', v_perm.is_locked,
      'progress_status', v_prog.status,
      'ui_status', v_ui_status,
      'started_at', v_prog.started_at,
      'server_deadline', v_prog.server_deadline,
      'completed_at', v_prog.completed_at,
      'expired_at', v_prog.expired_at,
      'remaining_seconds', v_remaining,
      'viewed_questions', v_prog.viewed_questions,
      'current_question_number', v_prog.current_question_number,
      'result', v_result_json
    );
  END LOOP;

  RETURN jsonb_build_object(
    'participant', jsonb_build_object(
      'id', v_part.id,
      'full_name', v_part.full_name,
      'register_number', v_part.register_number,
      'college_name', v_part.college_name
    ),
    'server_now', now(),
    'rounds', v_rounds_json
  );
END;
$$;

-- 6. Admin auto-evaluate RPCs
CREATE OR REPLACE FUNCTION public.admin_auto_evaluate_round(
  p_participant_id uuid,
  p_round_number integer,
  p_marks_per_question numeric DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin public.admins;
  v_round public.rounds;
  v_res jsonb;
BEGIN
  v_admin := public._require_admin_record();
  SELECT * INTO v_round FROM public.rounds WHERE round_number = p_round_number;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Round % not found.', p_round_number;
  END IF;

  v_res := public._auto_evaluate_participant_round_internal(
    p_participant_id,
    v_round.id,
    v_admin.id,
    v_admin.email,
    p_marks_per_question
  );

  INSERT INTO public.admin_audit_logs (
    admin_id, admin_email, action, affected_table, affected_id, affected_label, new_value, reason
  ) VALUES (
    v_admin.id, v_admin.email, 'AUTO_EVALUATED_ROUND', 'participant_round_results', p_participant_id,
    format('Participant %s - Round %s', p_participant_id, p_round_number),
    v_res, 'Exact expected-output auto-grading (100 marks per round)'
  );

  RETURN v_res;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_auto_evaluate_all_in_round(
  p_round_number integer,
  p_marks_per_question numeric DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_round public.rounds;
  v_pid uuid;
  v_count integer := 0;
BEGIN
  PERFORM public._require_admin_record();
  SELECT * INTO v_round FROM public.rounds WHERE round_number = p_round_number;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Round % not found.', p_round_number;
  END IF;

  FOR v_pid IN
    SELECT DISTINCT p.id
    FROM public.participants p
    LEFT JOIN public.participant_round_progress prp ON prp.participant_id = p.id AND prp.round_id = v_round.id
    LEFT JOIN public.participant_answer_submissions s ON s.participant_id = p.id AND s.round_id = v_round.id
    WHERE p.disqualified = false
      AND (prp.started_at IS NOT NULL OR s.id IS NOT NULL)
  LOOP
    PERFORM public.admin_auto_evaluate_round(v_pid, p_round_number, p_marks_per_question);
    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$;

GRANT EXECUTE ON FUNCTION public.participant_restore_session(uuid, uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_participant_round(uuid, uuid, integer) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_monitoring_event(uuid, uuid, integer, text, jsonb) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_participant_portal_state(uuid, uuid) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.admin_auto_evaluate_round(uuid, integer, numeric) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_auto_evaluate_round(uuid, integer, numeric) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_auto_evaluate_all_in_round(integer, numeric) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_auto_evaluate_all_in_round(integer, numeric) TO authenticated;

NOTIFY pgrst, 'reload schema';
