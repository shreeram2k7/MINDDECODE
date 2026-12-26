-- ============================================================================
-- MIND DECODE — Migration 006: 3-Strike Tab-Switch Auto-Finish & 5-Mark Auto-Grading
-- ============================================================================

-- 1. Upgrade record_monitoring_event to enforce 3-strike tab-switch auto-finish per round attempt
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

          INSERT INTO public.monitoring_events (participant_id, round_id, round_number, event_type, details)
          VALUES (
            v_part.id, v_round.id, p_round_number, 'malpractice_auto_finish',
            jsonb_build_object('round_tab_switches', v_round_switches)
          );

          INSERT INTO public.notifications (
            participant_id, participant_name, register_number, event_type, round_number, message
          ) VALUES (
            v_part.id, v_part.full_name, v_part.register_number, 'malpractice_auto_finish', p_round_number,
            format('%s (%s) exceeded 4 tab-switch warnings (5th switch) in Round %s — exam automatically finished.',
                   v_part.full_name, v_part.register_number, p_round_number)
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
    'auto_finished', v_auto_finished
  );
END;
$$;

-- 2. Upgrade admin_get_participant_answers to compute exact-match correctness & per-round marks (100 total per round)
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
      'expected_output', coalesce(k.expected_output, ''),
      'evaluation_notes', coalesce(k.evaluation_notes, ''),
      'is_correct', (
        trim(replace(replace(coalesce(k.expected_output, ''), chr(160), ' '), E'\r\n', E'\n')) <> ''
        AND trim(replace(replace(coalesce(s.answer_text, ''), chr(160), ' '), E'\r\n', E'\n')) =
            trim(replace(replace(coalesce(k.expected_output, ''), chr(160), ' '), E'\r\n', E'\n'))
      ),
      'marks_awarded', CASE
        WHEN trim(replace(replace(coalesce(k.expected_output, ''), chr(160), ' '), E'\r\n', E'\n')) <> ''
         AND trim(replace(replace(coalesce(s.answer_text, ''), chr(160), ' '), E'\r\n', E'\n')) =
             trim(replace(replace(coalesce(k.expected_output, ''), chr(160), ' '), E'\r\n', E'\n'))
        THEN ROUND(100.0 / GREATEST(r.required_question_count, 1), 2)
        ELSE 0
      END,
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

-- 3. Auto-evaluate a single participant for a round (each round out of 100 marks)
--    Round 1: 30 Qs (~3.33 marks/Q) = 100
--    Round 2: 25 Qs (4 marks/Q)     = 100
--    Round 3: 20 Qs (5 marks/Q)     = 100
--    Only exact expected output matches earn marks.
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
  v_round public.rounds;
  v_total_q integer := 1;
  v_correct_count integer := 0;
  v_marks numeric := 0;
  v_max numeric := 100;
  v_remarks text;
BEGIN
  PERFORM public._require_admin_record();

  SELECT * INTO v_round FROM public.rounds WHERE round_number = p_round_number;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Round % not found.', p_round_number;
  END IF;

  v_total_q := GREATEST(v_round.required_question_count, 1);

  SELECT count(*)::integer INTO v_correct_count
  FROM public.participant_answer_submissions s
  JOIN public.questions q ON q.id = s.question_id
  JOIN public.question_answer_keys k ON k.question_id = q.id
  WHERE s.participant_id = p_participant_id
    AND s.round_id = v_round.id
    AND q.is_published = true
    AND trim(replace(replace(coalesce(k.expected_output, ''), chr(160), ' '), E'\r\n', E'\n')) <> ''
    AND trim(replace(replace(coalesce(s.answer_text, ''), chr(160), ' '), E'\r\n', E'\n')) =
        trim(replace(replace(coalesce(k.expected_output, ''), chr(160), ' '), E'\r\n', E'\n'));

  IF p_marks_per_question IS NULL THEN
    v_max := 100;
    IF v_correct_count >= v_total_q THEN
      v_marks := 100;
    ELSE
      v_marks := ROUND((v_correct_count::numeric * 100.0) / v_total_q, 2);
    END IF;
    v_remarks := format(
      'Exact-match auto-graded: %s / %s correct (%s marks/Q) -> %s / 100',
      v_correct_count, v_total_q, ROUND(100.0 / v_total_q, 2), v_marks
    );
  ELSE
    v_max := v_total_q * p_marks_per_question;
    v_marks := ROUND(v_correct_count * p_marks_per_question, 2);
    v_remarks := format(
      'Exact-match auto-graded: %s / %s correct (%s marks/Q)',
      v_correct_count, v_total_q, p_marks_per_question
    );
  END IF;

  PERFORM public.admin_save_evaluation(
    p_participant_id,
    p_round_number,
    v_marks,
    v_max,
    v_remarks,
    'Exact expected-output auto-grading (100 marks per round)'
  );

  RETURN jsonb_build_object(
    'participant_id', p_participant_id,
    'round_number', p_round_number,
    'correct_count', v_correct_count,
    'total_questions', v_total_q,
    'marks_obtained', v_marks,
    'max_marks', v_max
  );
END;
$$;

-- 4. Auto-evaluate all participants who participated in a round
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

REVOKE ALL ON FUNCTION public.admin_auto_evaluate_round(uuid, integer, numeric) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_auto_evaluate_round(uuid, integer, numeric) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_auto_evaluate_all_in_round(integer, numeric) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_auto_evaluate_all_in_round(integer, numeric) TO authenticated;

NOTIFY pgrst, 'reload schema';
