-- ============================================================================
-- MIND DECODE — Migration 009: Return Participant's Own Evaluated Round Result
-- Safely displays a participant's own score after completing/expiring a round.
-- ============================================================================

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
      'register_number', v_part.register_number
    ),
    'server_now', now(),
    'rounds', v_rounds_json
  );
END;
$$;

NOTIFY pgrst, 'reload schema';
