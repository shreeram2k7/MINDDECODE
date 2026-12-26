-- ============================================================================
-- MIND DECODE — Migration 011: Participant College Name Support
-- Adds college_name to participants and updates participant login/session RPCs.
-- ============================================================================

ALTER TABLE public.participants
  ADD COLUMN IF NOT EXISTS college_name text NOT NULL DEFAULT '';

-- Replace 3-arg participant_login with 4-arg version including p_college_name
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

    -- Prevent duplicate active session unless same browser token or stale heartbeat (> 90s)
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
      'register_number', v_part.register_number,
      'college_name', v_part.college_name
    ),
    'server_now', now(),
    'rounds', v_rounds_json
  );
END;
$$;

NOTIFY pgrst, 'reload schema';
