-- ============================================================================
-- MIND DECODE — Migration 008: Multi-Test-Case Support & Testcase Passing Evaluation
-- ============================================================================

-- 1. Admin-only question_test_cases table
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

-- 2. Add testcase_answers jsonb column to participant_answer_submissions
ALTER TABLE public.participant_answer_submissions
  ADD COLUMN IF NOT EXISTS testcase_answers jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Helper: normalized exact output comparison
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

-- Helper: returns true if a participant passed ALL test cases for a question
-- (falls back to question_answer_keys.expected_output if no test cases defined)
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

-- 3. Update get_round_questions to include safe test_cases inputs (NEVER expected_output)
CREATE OR REPLACE FUNCTION public.get_round_questions(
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
  v_perm public.round_permissions;
  v_prog public.participant_round_progress;
  v_questions jsonb;
BEGIN
  v_part := public._validate_participant_session(p_participant_id, p_session_token);

  SELECT * INTO v_round FROM public.rounds WHERE round_number = p_round_number;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Round % does not exist.', p_round_number USING ERRCODE = 'P0001';
  END IF;

  IF v_round.is_locked OR NOT v_round.is_active THEN
    RAISE EXCEPTION 'ROUND_LOCKED: Round % is locked.', p_round_number USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_perm FROM public.round_permissions
  WHERE participant_id = v_part.id AND round_id = v_round.id;

  IF NOT FOUND OR NOT v_perm.is_authorized OR v_perm.is_locked THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Access denied for Round %.', p_round_number USING ERRCODE = 'P0001';
  END IF;

  v_prog := public._expire_if_deadline_passed(v_part.id, v_round.id);

  IF v_prog IS NULL OR v_prog.status <> 'in_progress' THEN
    RAISE EXCEPTION 'ROUND_NOT_ACTIVE: Round % status is %.', p_round_number, coalesce(v_prog.status, 'not_started') USING ERRCODE = 'P0001';
  END IF;

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id', q.id,
      'question_number', q.question_number,
      'title', q.title,
      'description', q.description,
      'code_content', q.code_content,
      'test_cases', coalesce((
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', tc.id,
            'case_number', tc.case_number,
            'input_data', CASE WHEN tc.is_hidden THEN '' ELSE tc.input_data END,
            'is_hidden', tc.is_hidden
          ) ORDER BY tc.case_number ASC
        )
        FROM public.question_test_cases tc
        WHERE tc.question_id = q.id
      ), '[]'::jsonb)
    ) ORDER BY q.question_number ASC
  ), '[]'::jsonb)
  INTO v_questions
  FROM public.questions q
  WHERE q.round_id = v_round.id AND q.is_published = true;

  RETURN jsonb_build_object(
    'round', jsonb_build_object(
      'id', v_round.id,
      'round_number', v_round.round_number,
      'name', v_round.name,
      'difficulty', v_round.difficulty,
      'duration_minutes', v_round.duration_minutes,
      'required_question_count', v_round.required_question_count,
      'is_paused', v_round.is_paused
    ),
    'progress', jsonb_build_object(
      'status', v_prog.status,
      'started_at', v_prog.started_at,
      'server_deadline', v_prog.server_deadline,
      'viewed_questions', v_prog.viewed_questions,
      'current_question_number', v_prog.current_question_number,
      'remaining_seconds', CASE
        WHEN v_round.is_paused AND v_prog.remaining_seconds_at_pause IS NOT NULL THEN v_prog.remaining_seconds_at_pause
        ELSE GREATEST(0, EXTRACT(EPOCH FROM (v_prog.server_deadline - now()))::integer)
      END
    ),
    'server_now', now(),
    'questions', v_questions
  );
END;
$$;

-- 4. Update save_participant_answer & get_participant_own_answers for test cases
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

-- 5. Update auto-evaluator & admin_get_participant_answers to evaluate test cases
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
      'Auto-evaluated (Test Cases): %s / %s passed (%s marks/Q) -> %s / 100',
      v_correct_count, v_total_q, ROUND(100.0 / v_total_q, 2), v_marks
    );
  ELSE
    v_max := v_total_q * p_marks_per_question;
    v_marks := ROUND(v_correct_count * p_marks_per_question, 2);
    v_remarks := format(
      'Auto-evaluated (Test Cases): %s / %s passed (%s marks/Q)',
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
      'Automatic test-case evaluation', p_evaluator_id, p_evaluator_email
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
      'Automatic test-case evaluation', p_evaluator_id, p_evaluator_email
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

CREATE OR REPLACE FUNCTION public.admin_get_participant_answers(
  p_participant_id uuid,
  p_round_number integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rows jsonb;
BEGIN
  PERFORM public._require_admin_record();

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id', s.id,
      'participant_id', s.participant_id,
      'round_number', r.round_number,
      'question_id', s.question_id,
      'question_number', q.question_number,
      'question_title', q.title,
      'answer_text', s.answer_text,
      'testcase_answers', s.testcase_answers,
      'expected_output', coalesce(k.expected_output, ''),
      'evaluation_notes', coalesce(k.evaluation_notes, ''),
      'is_correct', public._did_participant_pass_question(q.id, s.answer_text, s.testcase_answers),
      'marks_awarded', CASE
        WHEN public._did_participant_pass_question(q.id, s.answer_text, s.testcase_answers)
        THEN ROUND(100.0 / GREATEST(r.required_question_count, 1), 2)
        ELSE 0
      END,
      'test_case_results', coalesce((
        SELECT jsonb_agg(
          jsonb_build_object(
            'case_number', tc.case_number,
            'input_data', tc.input_data,
            'expected_output', tc.expected_output,
            'participant_output', coalesce(
              s.testcase_answers ->> tc.case_number::text,
              CASE WHEN tc.case_number = 1 THEN s.answer_text ELSE '' END,
              ''
            ),
            'passed', (
              public._normalize_output_text(tc.expected_output) <> ''
              AND public._normalize_output_text(
                coalesce(
                  s.testcase_answers ->> tc.case_number::text,
                  CASE WHEN tc.case_number = 1 THEN s.answer_text ELSE '' END,
                  ''
                )
              ) = public._normalize_output_text(tc.expected_output)
            )
          ) ORDER BY tc.case_number ASC
        )
        FROM public.question_test_cases tc
        WHERE tc.question_id = q.id
      ), '[]'::jsonb),
      'submitted_at', s.submitted_at,
      'updated_at', s.updated_at
    ) ORDER BY r.round_number ASC, q.question_number ASC
  ), '[]'::jsonb)
  INTO v_rows
  FROM public.participant_answer_submissions s
  JOIN public.rounds r ON r.id = s.round_id
  JOIN public.questions q ON q.id = s.question_id
  LEFT JOIN public.question_answer_keys k ON k.question_id = q.id
  WHERE s.participant_id = p_participant_id
    AND (p_round_number IS NULL OR r.round_number = p_round_number);

  RETURN v_rows;
END;
$$;

GRANT EXECUTE ON FUNCTION public.save_participant_answer(uuid, uuid, integer, uuid, text, jsonb) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_participant_own_answers(uuid, uuid, integer) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
