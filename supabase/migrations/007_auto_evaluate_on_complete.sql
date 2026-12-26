-- ============================================================================
-- MIND DECODE — Migration 007: Automatic Evaluation on Round Completion
-- Automatically evaluates participant answers (100 marks/round, exact match)
-- whenever a round is finished, expired, or auto-finished on 3 tab switches,
-- immediately updating participant_round_results & Leaderboard in real time.
-- ============================================================================

-- Internal SECURITY DEFINER helper callable by both participant completion RPCs and admin RPCs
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
      'Auto-evaluated on completion: %s / %s correct (%s marks/Q) -> %s / 100',
      v_correct_count, v_total_q, ROUND(100.0 / v_total_q, 2), v_marks
    );
  ELSE
    v_max := v_total_q * p_marks_per_question;
    v_marks := ROUND(v_correct_count * p_marks_per_question, 2);
    v_remarks := format(
      'Auto-evaluated on completion: %s / %s correct (%s marks/Q)',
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

-- 1. Auto-evaluate when participant clicks Finish Round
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
  IF v_prog.status = 'expired' THEN
    RETURN jsonb_build_object('status', 'expired', 'completed_at', v_prog.expired_at);
  END IF;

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

    -- Automatically evaluate submitted answers and update leaderboard
    v_eval := public._auto_evaluate_participant_round_internal(v_part.id, v_round.id);

    INSERT INTO public.notifications (
      participant_id, participant_name, register_number, event_type, round_number, message
    ) VALUES (
      v_part.id, v_part.full_name, v_part.register_number, 'round_completed', v_round.round_number,
      format('%s (%s) completed Round %s — Auto-evaluated: %s / %s',
             v_part.full_name, v_part.register_number, v_round.round_number,
             coalesce(v_eval->>'marks_obtained', '0'), coalesce(v_eval->>'max_marks', '100'))
    );
  END IF;

  RETURN jsonb_build_object('status', v_prog.status, 'completed_at', v_prog.completed_at, 'evaluation', v_eval);
END;
$$;

-- 2. Auto-evaluate when timer expires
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

    -- Auto-evaluate saved answers on expiry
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

-- 3. Auto-evaluate on 3-strike tab-switch malpractice finish as well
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
    'auto_finished', v_auto_finished
  );
END;
$$;

-- Also ensure admin_auto_evaluate_round & admin_auto_evaluate_all_in_round exist cleanly in 007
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

REVOKE ALL ON FUNCTION public.admin_auto_evaluate_round(uuid, integer, numeric) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_auto_evaluate_round(uuid, integer, numeric) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_auto_evaluate_all_in_round(integer, numeric) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_auto_evaluate_all_in_round(integer, numeric) TO authenticated;

NOTIFY pgrst, 'reload schema';
