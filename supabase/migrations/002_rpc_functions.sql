-- ============================================================================
-- MIND DECODE — Migration 002: Server-Side RPC Functions & Atomic Operations
-- ============================================================================

-- Helper: validate participant session token & return participant row
CREATE OR REPLACE FUNCTION public._validate_participant_session(
  p_participant_id uuid,
  p_session_token uuid
)
RETURNS public.participants
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_part public.participants;
BEGIN
  IF p_participant_id IS NULL OR p_session_token IS NULL THEN
    RAISE EXCEPTION 'INVALID_SESSION: Missing participant credentials.' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_part
  FROM public.participants
  WHERE id = p_participant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVALID_SESSION: Participant account not found.' USING ERRCODE = 'P0001';
  END IF;

  IF v_part.disqualified THEN
    RAISE EXCEPTION 'DISQUALIFIED: You have been disqualified by the administrator.' USING ERRCODE = 'P0001';
  END IF;

  IF v_part.session_token IS DISTINCT FROM p_session_token OR NOT v_part.is_active_session THEN
    RAISE EXCEPTION 'SESSION_EXPIRED: Your session is no longer active. Please log in again.' USING ERRCODE = 'P0001';
  END IF;

  RETURN v_part;
END;
$$;

-- Helper: expire any participant round whose server_deadline has passed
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
BEGIN
  SELECT * INTO v_prog
  FROM public.participant_round_progress
  WHERE participant_id = p_participant_id AND round_id = p_round_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_round FROM public.rounds WHERE id = p_round_id;

  -- Do not expire if round is currently paused
  IF v_prog.status = 'in_progress'
     AND NOT v_round.is_paused
     AND v_prog.server_deadline IS NOT NULL
     AND now() >= v_prog.server_deadline THEN

    UPDATE public.participant_round_progress
    SET status = 'expired',
        expired_at = v_prog.server_deadline,
        completion_seconds = EXTRACT(EPOCH FROM (v_prog.server_deadline - started_at))::integer,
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

    SELECT * INTO v_part FROM public.participants WHERE id = p_participant_id;

    INSERT INTO public.notifications (
      participant_id, participant_name, register_number, event_type, round_number, message
    ) VALUES (
      p_participant_id, v_part.full_name, v_part.register_number, 'timer_expired', v_round.round_number,
      format('%s (%s) timer expired for Round %s', v_part.full_name, v_part.register_number, v_round.round_number)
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

-- ============================================================================
-- 1. Participant Login
-- ============================================================================
CREATE OR REPLACE FUNCTION public.participant_login(
  p_full_name text,
  p_register_number text,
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
    SET session_token = v_new_token,
        is_active_session = true,
        last_login_at = now(),
        updated_at = now()
    WHERE id = v_part.id
    RETURNING * INTO v_part;
  ELSE
    INSERT INTO public.participants (full_name, register_number, session_token, is_active_session, last_login_at)
    VALUES (v_clean_name, v_clean_reg, v_new_token, true, now())
    RETURNING * INTO v_part;

    -- Seed permissions for all 3 rounds (Round 1 eligible by default; Round 2 & 3 require explicit admin authorization)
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
    jsonb_build_object('register_number', v_part.register_number)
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
      'disqualified', v_part.disqualified
    ),
    'session_token', v_new_token,
    'server_now', now()
  );
END;
$$;

-- ============================================================================
-- 2. Participant Restore Session & Logout
-- ============================================================================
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
      'disqualified', v_part.disqualified
    ),
    'session_token', v_part.session_token,
    'server_now', now()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.participant_logout(
  p_participant_id uuid,
  p_session_token uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_part public.participants;
BEGIN
  SELECT * INTO v_part
  FROM public.participants
  WHERE id = p_participant_id AND session_token = p_session_token;

  IF FOUND THEN
    UPDATE public.participants
    SET is_active_session = false,
        session_token = NULL,
        updated_at = now()
    WHERE id = v_part.id;

    UPDATE public.participant_live_status
    SET is_online = false,
        activity_status = 'offline',
        updated_at = now()
    WHERE participant_id = v_part.id;

    INSERT INTO public.monitoring_events (participant_id, event_type, details)
    VALUES (v_part.id, 'logout', jsonb_build_object('register_number', v_part.register_number));
  END IF;
END;
$$;

-- ============================================================================
-- 3. Get Participant Portal State (Rounds, Permissions, Progress, Server Now)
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
  v_pub_count integer;
  v_rounds_json jsonb := '[]'::jsonb;
  v_ui_status text;
  v_remaining integer;
BEGIN
  v_part := public._validate_participant_session(p_participant_id, p_session_token);

  FOR v_r IN SELECT * FROM public.rounds ORDER BY round_number ASC LOOP
    -- Ensure permission & progress rows exist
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

    -- Compute effective remaining seconds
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

    -- Determine UI availability status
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
      'current_question_number', v_prog.current_question_number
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

-- ============================================================================
-- 4. Start Participant Round (Server-Side Timer Initialization)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.start_participant_round(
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
  v_prev_prog public.participant_round_progress;
  v_pub_count integer;
  v_deadline timestamptz;
BEGIN
  v_part := public._validate_participant_session(p_participant_id, p_session_token);

  SELECT * INTO v_round FROM public.rounds WHERE round_number = p_round_number;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Round % does not exist.', p_round_number USING ERRCODE = 'P0001';
  END IF;

  IF v_round.is_locked OR NOT v_round.is_active THEN
    RAISE EXCEPTION 'ROUND_LOCKED: Round % is not currently active.', p_round_number USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_perm FROM public.round_permissions
  WHERE participant_id = v_part.id AND round_id = v_round.id;

  IF NOT FOUND OR NOT v_perm.is_authorized THEN
    RAISE EXCEPTION 'UNAUTHORIZED: You are not authorized by the admin for Round %.', p_round_number USING ERRCODE = 'P0001';
  END IF;

  IF v_perm.is_locked THEN
    RAISE EXCEPTION 'PARTICIPANT_LOCKED: Your access to Round % has been locked by the admin.', p_round_number USING ERRCODE = 'P0001';
  END IF;

  -- Check previous round completion for Round 2 and Round 3 unless admin explicitly unlocked
  IF p_round_number > 1 THEN
    SELECT prp.* INTO v_prev_prog
    FROM public.participant_round_progress prp
    JOIN public.rounds r ON r.id = prp.round_id
    WHERE prp.participant_id = v_part.id AND r.round_number = (p_round_number - 1);
    -- Admin authorization already gates Round 2/3, so once admin authorizes, allow start
  END IF;

  SELECT count(*) INTO v_pub_count
  FROM public.questions
  WHERE round_id = v_round.id AND is_published = true;

  IF v_pub_count = 0 THEN
    RAISE EXCEPTION 'NO_QUESTIONS: No questions have been published for Round % yet.', p_round_number USING ERRCODE = 'P0001';
  END IF;

  PERFORM public._expire_if_deadline_passed(v_part.id, v_round.id);

  SELECT * INTO v_prog FROM public.participant_round_progress
  WHERE participant_id = v_part.id AND round_id = v_round.id;

  IF v_prog.status IN ('completed', 'expired', 'locked') THEN
    RAISE EXCEPTION 'ROUND_CLOSED: Round % status is % and cannot be restarted.', p_round_number, v_prog.status USING ERRCODE = 'P0001';
  END IF;

  IF v_prog.status <> 'in_progress' THEN
    v_deadline := now() + make_interval(mins => v_round.duration_minutes);

    UPDATE public.participant_round_progress
    SET status = 'in_progress',
        started_at = now(),
        server_deadline = v_deadline,
        viewed_questions = ARRAY[1],
        current_question_number = 1,
        updated_at = now()
    WHERE id = v_prog.id
    RETURNING * INTO v_prog;

    INSERT INTO public.monitoring_events (participant_id, round_id, round_number, event_type, details)
    VALUES (
      v_part.id, v_round.id, v_round.round_number, 'round_start',
      jsonb_build_object('started_at', v_prog.started_at, 'server_deadline', v_prog.server_deadline)
    );

    INSERT INTO public.notifications (
      participant_id, participant_name, register_number, event_type, round_number, message
    ) VALUES (
      v_part.id, v_part.full_name, v_part.register_number, 'round_started', v_round.round_number,
      format('%s (%s) started Round %s', v_part.full_name, v_part.register_number, v_round.round_number)
    );
  END IF;

  UPDATE public.participant_live_status
  SET current_round_number = v_round.round_number,
      activity_status = 'viewing_questions',
      current_question_number = v_prog.current_question_number,
      is_online = true,
      last_heartbeat = now(),
      last_activity_at = now(),
      updated_at = now()
  WHERE participant_id = v_part.id;

  RETURN jsonb_build_object(
    'round_number', v_round.round_number,
    'started_at', v_prog.started_at,
    'server_deadline', v_prog.server_deadline,
    'is_paused', v_round.is_paused,
    'remaining_seconds', CASE
      WHEN v_round.is_paused AND v_prog.remaining_seconds_at_pause IS NOT NULL THEN v_prog.remaining_seconds_at_pause
      ELSE GREATEST(0, EXTRACT(EPOCH FROM (v_prog.server_deadline - now()))::integer)
    END,
    'server_now', now()
  );
END;
$$;

-- ============================================================================
-- 5. Get Published Questions for Authorized Active Round (NO ANSWERS RETURNED)
-- ============================================================================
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
      'code_content', q.code_content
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

-- ============================================================================
-- 6. Mark Question Viewed & Complete Round
-- ============================================================================
CREATE OR REPLACE FUNCTION public.mark_question_viewed(
  p_participant_id uuid,
  p_session_token uuid,
  p_round_number integer,
  p_question_number integer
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
  v_new_viewed integer[];
BEGIN
  v_part := public._validate_participant_session(p_participant_id, p_session_token);
  SELECT * INTO v_round FROM public.rounds WHERE round_number = p_round_number;

  v_prog := public._expire_if_deadline_passed(v_part.id, v_round.id);
  IF v_prog IS NULL OR v_prog.status <> 'in_progress' THEN
    RAISE EXCEPTION 'ROUND_NOT_ACTIVE: Cannot update viewed question.' USING ERRCODE = 'P0001';
  END IF;

  IF p_question_number = ANY(v_prog.viewed_questions) THEN
    v_new_viewed := v_prog.viewed_questions;
  ELSE
    v_new_viewed := array_append(v_prog.viewed_questions, p_question_number);
  END IF;

  UPDATE public.participant_round_progress
  SET viewed_questions = v_new_viewed,
      current_question_number = p_question_number,
      updated_at = now()
  WHERE id = v_prog.id;

  UPDATE public.participant_live_status
  SET current_round_number = p_round_number,
      current_question_number = p_question_number,
      activity_status = 'viewing_questions',
      last_heartbeat = now(),
      last_activity_at = now(),
      updated_at = now()
  WHERE participant_id = v_part.id;

  RETURN jsonb_build_object('viewed_questions', v_new_viewed, 'current_question_number', p_question_number);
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
        completion_seconds = EXTRACT(EPOCH FROM (now() - started_at))::integer,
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

    INSERT INTO public.notifications (
      participant_id, participant_name, register_number, event_type, round_number, message
    ) VALUES (
      v_part.id, v_part.full_name, v_part.register_number, 'round_completed', v_round.round_number,
      format('%s (%s) completed Round %s', v_part.full_name, v_part.register_number, v_round.round_number)
    );
  END IF;

  RETURN jsonb_build_object('status', v_prog.status, 'completed_at', v_prog.completed_at);
END;
$$;

-- ============================================================================
-- 7. Heartbeat, Monitoring Events (Tab Switching / Blur), & Approval Requests
-- ============================================================================
CREATE OR REPLACE FUNCTION public.participant_heartbeat(
  p_participant_id uuid,
  p_session_token uuid,
  p_round_number integer DEFAULT NULL,
  p_question_number integer DEFAULT NULL,
  p_activity_status text DEFAULT NULL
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
  v_status text := coalesce(p_activity_status, 'online_active');
BEGIN
  v_part := public._validate_participant_session(p_participant_id, p_session_token);

  IF p_round_number IS NOT NULL THEN
    SELECT * INTO v_round FROM public.rounds WHERE round_number = p_round_number;
    IF FOUND THEN
      v_prog := public._expire_if_deadline_passed(v_part.id, v_round.id);
    END IF;
  END IF;

  UPDATE public.participant_live_status
  SET current_round_number = coalesce(p_round_number, current_round_number),
      current_question_number = coalesce(p_question_number, current_question_number),
      activity_status = CASE
        WHEN v_prog.status = 'expired' THEN 'time_expired'
        WHEN v_prog.status = 'locked' THEN 'locked'
        WHEN v_status IN ('online_active', 'viewing_questions', 'inactive', 'round_completed', 'waiting_approval') THEN v_status
        ELSE activity_status
      END,
      is_online = true,
      last_heartbeat = now(),
      last_activity_at = CASE WHEN v_status = 'inactive' THEN last_activity_at ELSE now() END,
      updated_at = now()
  WHERE participant_id = v_part.id;

  RETURN jsonb_build_object(
    'server_now', now(),
    'round_status', v_prog.status,
    'is_round_paused', coalesce(v_round.is_paused, false),
    'server_deadline', v_prog.server_deadline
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
  v_new_count integer;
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

    INSERT INTO public.notifications (
      participant_id, participant_name, register_number, event_type, round_number, message
    ) VALUES (
      v_part.id, v_part.full_name, v_part.register_number, 'tab_switch', p_round_number,
      format('%s (%s) switched tabs or lost window focus in Round %s (Total: %s)',
             v_part.full_name, v_part.register_number, coalesce(p_round_number::text, '-'), v_new_count)
    );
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

  RETURN jsonb_build_object('recorded', true, 'tab_switch_count', coalesce(v_new_count, 0));
END;
$$;

CREATE OR REPLACE FUNCTION public.request_next_round_approval(
  p_participant_id uuid,
  p_session_token uuid,
  p_round_number integer
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_part public.participants;
BEGIN
  v_part := public._validate_participant_session(p_participant_id, p_session_token);

  UPDATE public.participant_live_status
  SET activity_status = 'waiting_approval',
      updated_at = now()
  WHERE participant_id = v_part.id;

  INSERT INTO public.notifications (
    participant_id, participant_name, register_number, event_type, round_number, message
  ) VALUES (
    v_part.id, v_part.full_name, v_part.register_number, 'round_approval_requested', p_round_number,
    format('%s (%s) requested admin approval for Round %s', v_part.full_name, v_part.register_number, p_round_number)
  );
END;
$$;

-- ============================================================================
-- 8. Admin RPC Functions (Strict is_admin() Check + Audit Logging)
-- ============================================================================
CREATE OR REPLACE FUNCTION public._require_admin_record()
RETURNS public.admins
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin public.admins;
BEGIN
  SELECT * INTO v_admin
  FROM public.admins
  WHERE profile_id = auth.uid() AND is_active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'FORBIDDEN: Administrator authorization required.' USING ERRCODE = '42501';
  END IF;

  RETURN v_admin;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_log_action(
  p_action text,
  p_affected_table text,
  p_affected_id uuid,
  p_affected_label text,
  p_previous_value jsonb DEFAULT NULL,
  p_new_value jsonb DEFAULT NULL,
  p_reason text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin public.admins;
BEGIN
  v_admin := public._require_admin_record();

  INSERT INTO public.admin_audit_logs (
    admin_id, admin_email, action, affected_table, affected_id, affected_label,
    previous_value, new_value, reason
  ) VALUES (
    v_admin.id, v_admin.email, p_action, p_affected_table, p_affected_id, p_affected_label,
    p_previous_value, p_new_value, p_reason
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_authorize_round(
  p_participant_ids uuid[],
  p_round_number integer
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin public.admins;
  v_round public.rounds;
  v_pid uuid;
  v_part public.participants;
  v_count integer := 0;
BEGIN
  v_admin := public._require_admin_record();
  SELECT * INTO v_round FROM public.rounds WHERE round_number = p_round_number;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Round % not found.', p_round_number;
  END IF;

  FOREACH v_pid IN ARRAY p_participant_ids LOOP
    SELECT * INTO v_part FROM public.participants WHERE id = v_pid;
    IF NOT FOUND OR v_part.disqualified THEN
      CONTINUE;
    END IF;

    INSERT INTO public.round_permissions (participant_id, round_id, is_authorized, is_locked, authorized_by, authorized_at)
    VALUES (v_pid, v_round.id, true, false, v_admin.id, now())
    ON CONFLICT (participant_id, round_id) DO UPDATE SET
      is_authorized = true,
      is_locked = false,
      authorized_by = v_admin.id,
      authorized_at = now();

    UPDATE public.participant_round_progress
    SET status = CASE WHEN status = 'waiting_approval' THEN 'not_started' ELSE status END,
        updated_at = now()
    WHERE participant_id = v_pid AND round_id = v_round.id;

    INSERT INTO public.admin_audit_logs (
      admin_id, admin_email, action, affected_table, affected_id, affected_label, new_value
    ) VALUES (
      v_admin.id, v_admin.email, 'ROUND_UNLOCKED_PARTICIPANT', 'round_permissions', v_pid,
      format('%s (%s) - Round %s', v_part.full_name, v_part.register_number, p_round_number),
      jsonb_build_object('round_number', p_round_number, 'is_authorized', true)
    );

    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_lock_participant_round(
  p_participant_id uuid,
  p_round_number integer,
  p_lock boolean,
  p_reason text DEFAULT ''
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin public.admins;
  v_round public.rounds;
  v_part public.participants;
BEGIN
  v_admin := public._require_admin_record();
  SELECT * INTO v_round FROM public.rounds WHERE round_number = p_round_number;
  SELECT * INTO v_part FROM public.participants WHERE id = p_participant_id;

  INSERT INTO public.round_permissions (participant_id, round_id, is_authorized, is_locked, locked_by, locked_at)
  VALUES (p_participant_id, v_round.id, NOT p_lock, p_lock, CASE WHEN p_lock THEN v_admin.id ELSE NULL END, CASE WHEN p_lock THEN now() ELSE NULL END)
  ON CONFLICT (participant_id, round_id) DO UPDATE SET
    is_locked = p_lock,
    locked_by = CASE WHEN p_lock THEN v_admin.id ELSE NULL END,
    locked_at = CASE WHEN p_lock THEN now() ELSE NULL END;

  UPDATE public.participant_round_progress
  SET status = CASE
    WHEN p_lock AND status IN ('not_started', 'in_progress') THEN 'locked'
    WHEN NOT p_lock AND status = 'locked' THEN CASE WHEN started_at IS NOT NULL THEN 'in_progress' ELSE 'not_started' END
    ELSE status
  END,
  updated_at = now()
  WHERE participant_id = p_participant_id AND round_id = v_round.id;

  UPDATE public.participant_live_status
  SET activity_status = CASE WHEN p_lock THEN 'locked' ELSE 'online_active' END,
      updated_at = now()
  WHERE participant_id = p_participant_id;

  IF p_lock THEN
    INSERT INTO public.notifications (
      participant_id, participant_name, register_number, event_type, round_number, message
    ) VALUES (
      v_part.id, v_part.full_name, v_part.register_number, 'participant_locked', p_round_number,
      format('%s (%s) locked in Round %s', v_part.full_name, v_part.register_number, p_round_number)
    );
  END IF;

  INSERT INTO public.admin_audit_logs (
    admin_id, admin_email, action, affected_table, affected_id, affected_label, new_value, reason
  ) VALUES (
    v_admin.id, v_admin.email,
    CASE WHEN p_lock THEN 'PARTICIPANT_LOCKED' ELSE 'PARTICIPANT_UNLOCKED' END,
    'round_permissions', p_participant_id,
    format('%s (%s) - Round %s', v_part.full_name, v_part.register_number, p_round_number),
    jsonb_build_object('locked', p_lock, 'round_number', p_round_number),
    p_reason
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_extend_participant_timer(
  p_participant_id uuid,
  p_round_number integer,
  p_extra_minutes integer,
  p_reason text DEFAULT ''
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin public.admins;
  v_round public.rounds;
  v_part public.participants;
  v_prog public.participant_round_progress;
  v_prev_deadline timestamptz;
  v_new_deadline timestamptz;
BEGIN
  v_admin := public._require_admin_record();
  IF p_extra_minutes <= 0 THEN
    RAISE EXCEPTION 'Extra minutes must be positive.';
  END IF;

  SELECT * INTO v_round FROM public.rounds WHERE round_number = p_round_number;
  SELECT * INTO v_part FROM public.participants WHERE id = p_participant_id;
  SELECT * INTO v_prog FROM public.participant_round_progress WHERE participant_id = p_participant_id AND round_id = v_round.id;

  IF NOT FOUND OR v_prog.started_at IS NULL THEN
    RAISE EXCEPTION 'Participant has not started Round % yet.', p_round_number;
  END IF;

  v_prev_deadline := v_prog.server_deadline;
  v_new_deadline := GREATEST(now(), coalesce(v_prog.server_deadline, now())) + make_interval(mins => p_extra_minutes);

  UPDATE public.participant_round_progress
  SET server_deadline = v_new_deadline,
      status = CASE WHEN status IN ('expired', 'locked') THEN 'in_progress' ELSE status END,
      expired_at = NULL,
      extended_seconds = extended_seconds + (p_extra_minutes * 60),
      remaining_seconds_at_pause = CASE
        WHEN remaining_seconds_at_pause IS NOT NULL THEN remaining_seconds_at_pause + (p_extra_minutes * 60)
        ELSE NULL
      END,
      updated_at = now()
  WHERE id = v_prog.id;

  UPDATE public.round_permissions
  SET is_locked = false, locked_at = NULL
  WHERE participant_id = p_participant_id AND round_id = v_round.id;

  INSERT INTO public.admin_audit_logs (
    admin_id, admin_email, action, affected_table, affected_id, affected_label,
    previous_value, new_value, reason
  ) VALUES (
    v_admin.id, v_admin.email, 'TIMER_EXTENDED', 'participant_round_progress', p_participant_id,
    format('%s (%s) - Round %s', v_part.full_name, v_part.register_number, p_round_number),
    jsonb_build_object('server_deadline', v_prev_deadline),
    jsonb_build_object('server_deadline', v_new_deadline, 'extra_minutes', p_extra_minutes),
    p_reason
  );

  RETURN v_new_deadline;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_reset_participant_round(
  p_participant_id uuid,
  p_round_number integer,
  p_reason text DEFAULT ''
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin public.admins;
  v_round public.rounds;
  v_part public.participants;
  v_prev public.participant_round_progress;
BEGIN
  v_admin := public._require_admin_record();
  SELECT * INTO v_round FROM public.rounds WHERE round_number = p_round_number;
  SELECT * INTO v_part FROM public.participants WHERE id = p_participant_id;
  SELECT * INTO v_prev FROM public.participant_round_progress WHERE participant_id = p_participant_id AND round_id = v_round.id;

  UPDATE public.participant_round_progress
  SET status = 'not_started',
      started_at = NULL,
      server_deadline = NULL,
      paused_at = NULL,
      remaining_seconds_at_pause = NULL,
      completed_at = NULL,
      expired_at = NULL,
      extended_seconds = 0,
      viewed_questions = '{}'::integer[],
      current_question_number = 1,
      completion_seconds = NULL,
      updated_at = now()
  WHERE participant_id = p_participant_id AND round_id = v_round.id;

  UPDATE public.round_permissions
  SET is_authorized = true, is_locked = false, locked_at = NULL
  WHERE participant_id = p_participant_id AND round_id = v_round.id;

  INSERT INTO public.admin_audit_logs (
    admin_id, admin_email, action, affected_table, affected_id, affected_label,
    previous_value, new_value, reason
  ) VALUES (
    v_admin.id, v_admin.email, 'ROUND_RESET_PARTICIPANT', 'participant_round_progress', p_participant_id,
    format('%s (%s) - Round %s', v_part.full_name, v_part.register_number, p_round_number),
    to_jsonb(v_prev),
    jsonb_build_object('status', 'not_started'),
    p_reason
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_reset_participant_session(
  p_participant_id uuid,
  p_reason text DEFAULT ''
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin public.admins;
  v_part public.participants;
BEGIN
  v_admin := public._require_admin_record();
  SELECT * INTO v_part FROM public.participants WHERE id = p_participant_id;

  UPDATE public.participants
  SET is_active_session = false,
      session_token = NULL,
      updated_at = now()
  WHERE id = p_participant_id;

  UPDATE public.participant_live_status
  SET is_online = false,
      activity_status = 'offline',
      updated_at = now()
  WHERE participant_id = p_participant_id;

  INSERT INTO public.admin_audit_logs (
    admin_id, admin_email, action, affected_table, affected_id, affected_label, reason
  ) VALUES (
    v_admin.id, v_admin.email, 'SESSION_RESET', 'participants', p_participant_id,
    format('%s (%s)', v_part.full_name, v_part.register_number), p_reason
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_disqualify_participant(
  p_participant_id uuid,
  p_disqualify boolean,
  p_reason text DEFAULT ''
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin public.admins;
  v_part public.participants;
BEGIN
  v_admin := public._require_admin_record();
  SELECT * INTO v_part FROM public.participants WHERE id = p_participant_id;

  UPDATE public.participants
  SET disqualified = p_disqualify,
      disqualification_reason = CASE WHEN p_disqualify THEN p_reason ELSE NULL END,
      is_active_session = CASE WHEN p_disqualify THEN false ELSE is_active_session END,
      session_token = CASE WHEN p_disqualify THEN NULL ELSE session_token END,
      updated_at = now()
  WHERE id = p_participant_id;

  UPDATE public.participant_live_status
  SET activity_status = CASE WHEN p_disqualify THEN 'disqualified' ELSE 'offline' END,
      is_online = CASE WHEN p_disqualify THEN false ELSE is_online END,
      updated_at = now()
  WHERE participant_id = p_participant_id;

  INSERT INTO public.admin_audit_logs (
    admin_id, admin_email, action, affected_table, affected_id, affected_label, new_value, reason
  ) VALUES (
    v_admin.id, v_admin.email,
    CASE WHEN p_disqualify THEN 'PARTICIPANT_DISQUALIFIED' ELSE 'PARTICIPANT_REINSTATED' END,
    'participants', p_participant_id,
    format('%s (%s)', v_part.full_name, v_part.register_number),
    jsonb_build_object('disqualified', p_disqualify), p_reason
  );
END;
$$;

-- ============================================================================
-- 9. Admin Global Round Control
-- ============================================================================
CREATE OR REPLACE FUNCTION public.admin_control_round(
  p_round_number integer,
  p_action text,
  p_extra_minutes integer DEFAULT 0,
  p_reason text DEFAULT ''
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin public.admins;
  v_round public.rounds;
  v_pause_duration interval;
BEGIN
  v_admin := public._require_admin_record();
  SELECT * INTO v_round FROM public.rounds WHERE round_number = p_round_number;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Round % not found.', p_round_number;
  END IF;

  IF p_action = 'start' THEN
    UPDATE public.rounds
    SET is_active = true, is_locked = false, is_paused = false, started_at = coalesce(started_at, now()), ended_at = NULL, updated_at = now()
    WHERE id = v_round.id;
  ELSIF p_action = 'stop' THEN
    UPDATE public.rounds
    SET is_active = false, ended_at = now(), updated_at = now()
    WHERE id = v_round.id;
  ELSIF p_action = 'lock' THEN
    UPDATE public.rounds
    SET is_locked = true, is_active = false, updated_at = now()
    WHERE id = v_round.id;
  ELSIF p_action = 'unlock' THEN
    UPDATE public.rounds
    SET is_locked = false, is_active = true, updated_at = now()
    WHERE id = v_round.id;
  ELSIF p_action = 'pause' THEN
    IF NOT v_round.is_paused THEN
      UPDATE public.rounds SET is_paused = true, paused_at = now(), updated_at = now() WHERE id = v_round.id;
      UPDATE public.participant_round_progress
      SET paused_at = now(),
          remaining_seconds_at_pause = GREATEST(0, EXTRACT(EPOCH FROM (server_deadline - now()))::integer),
          updated_at = now()
      WHERE round_id = v_round.id AND status = 'in_progress';
    END IF;
  ELSIF p_action = 'resume' THEN
    IF v_round.is_paused THEN
      v_pause_duration := now() - coalesce(v_round.paused_at, now());
      UPDATE public.rounds SET is_paused = false, paused_at = NULL, updated_at = now() WHERE id = v_round.id;
      UPDATE public.participant_round_progress
      SET server_deadline = now() + make_interval(secs => coalesce(remaining_seconds_at_pause, 0)),
          paused_at = NULL,
          remaining_seconds_at_pause = NULL,
          updated_at = now()
      WHERE round_id = v_round.id AND status = 'in_progress';
    END IF;
  ELSIF p_action = 'extend_all' THEN
    IF p_extra_minutes <= 0 THEN
      RAISE EXCEPTION 'Extra minutes must be greater than 0.';
    END IF;
    UPDATE public.participant_round_progress
    SET server_deadline = GREATEST(now(), coalesce(server_deadline, now())) + make_interval(mins => p_extra_minutes),
        extended_seconds = extended_seconds + (p_extra_minutes * 60),
        remaining_seconds_at_pause = CASE
          WHEN remaining_seconds_at_pause IS NOT NULL THEN remaining_seconds_at_pause + (p_extra_minutes * 60)
          ELSE NULL
        END,
        updated_at = now()
    WHERE round_id = v_round.id AND status = 'in_progress';
  ELSIF p_action = 'lock_all_participants' THEN
    UPDATE public.round_permissions
    SET is_locked = true, locked_by = v_admin.id, locked_at = now()
    WHERE round_id = v_round.id;

    UPDATE public.participant_round_progress
    SET status = 'locked', updated_at = now()
    WHERE round_id = v_round.id AND status IN ('not_started', 'in_progress');
  ELSIF p_action = 'approve_all_eligible' THEN
    INSERT INTO public.round_permissions (participant_id, round_id, is_authorized, is_locked, authorized_by, authorized_at)
    SELECT p.id, v_round.id, true, false, v_admin.id, now()
    FROM public.participants p
    WHERE p.disqualified = false
    ON CONFLICT (participant_id, round_id) DO UPDATE SET
      is_authorized = true,
      is_locked = false,
      authorized_by = v_admin.id,
      authorized_at = now();

    UPDATE public.participant_round_progress
    SET status = 'not_started', updated_at = now()
    WHERE round_id = v_round.id AND status = 'waiting_approval';
  ELSE
    RAISE EXCEPTION 'Unsupported round control action: %', p_action;
  END IF;

  INSERT INTO public.admin_audit_logs (
    admin_id, admin_email, action, affected_table, affected_id, affected_label,
    previous_value, new_value, reason
  ) VALUES (
    v_admin.id, v_admin.email,
    'ROUND_CONTROL_' || upper(p_action),
    'rounds', v_round.id, v_round.name,
    jsonb_build_object('is_active', v_round.is_active, 'is_locked', v_round.is_locked, 'is_paused', v_round.is_paused),
    jsonb_build_object('action', p_action, 'extra_minutes', p_extra_minutes),
    p_reason
  );
END;
$$;

-- ============================================================================
-- 10. Admin Save Evaluation + History + Audit Log
-- ============================================================================
CREATE OR REPLACE FUNCTION public.admin_save_evaluation(
  p_participant_id uuid,
  p_round_number integer,
  p_marks_obtained numeric,
  p_max_marks numeric,
  p_remarks text DEFAULT '',
  p_reason text DEFAULT ''
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin public.admins;
  v_round public.rounds;
  v_part public.participants;
  v_existing public.participant_round_results;
  v_result_id uuid;
BEGIN
  v_admin := public._require_admin_record();

  IF p_marks_obtained < 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Marks cannot be negative.';
  END IF;
  IF p_max_marks <= 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Maximum marks must be greater than zero.';
  END IF;
  IF p_marks_obtained > p_max_marks THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Obtained marks (%) cannot exceed maximum marks (%).', p_marks_obtained, p_max_marks;
  END IF;

  SELECT * INTO v_round FROM public.rounds WHERE round_number = p_round_number;
  SELECT * INTO v_part FROM public.participants WHERE id = p_participant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Participant not found.';
  END IF;

  SELECT * INTO v_existing
  FROM public.participant_round_results
  WHERE participant_id = p_participant_id AND round_id = v_round.id;

  IF FOUND THEN
    UPDATE public.participant_round_results
    SET marks_obtained = p_marks_obtained,
        max_marks = p_max_marks,
        remarks = coalesce(p_remarks, ''),
        updated_by = v_admin.id,
        updated_at = now()
    WHERE id = v_existing.id
    RETURNING id INTO v_result_id;

    INSERT INTO public.evaluation_history (
      result_id, participant_id, round_id, previous_marks, updated_marks, max_marks,
      reason, evaluator_id, evaluator_email
    ) VALUES (
      v_result_id, p_participant_id, v_round.id, v_existing.marks_obtained, p_marks_obtained, p_max_marks,
      coalesce(p_reason, ''), v_admin.id, v_admin.email
    );

    INSERT INTO public.admin_audit_logs (
      admin_id, admin_email, action, affected_table, affected_id, affected_label,
      previous_value, new_value, reason
    ) VALUES (
      v_admin.id, v_admin.email, 'SCORE_MODIFIED', 'participant_round_results', v_result_id,
      format('%s (%s) - Round %s', v_part.full_name, v_part.register_number, p_round_number),
      jsonb_build_object('marks_obtained', v_existing.marks_obtained, 'max_marks', v_existing.max_marks),
      jsonb_build_object('marks_obtained', p_marks_obtained, 'max_marks', p_max_marks),
      p_reason
    );
  ELSE
    INSERT INTO public.participant_round_results (
      participant_id, round_id, marks_obtained, max_marks, remarks, evaluated_by, updated_by
    ) VALUES (
      p_participant_id, v_round.id, p_marks_obtained, p_max_marks, coalesce(p_remarks, ''), v_admin.id, v_admin.id
    )
    RETURNING id INTO v_result_id;

    INSERT INTO public.evaluation_history (
      result_id, participant_id, round_id, previous_marks, updated_marks, max_marks,
      reason, evaluator_id, evaluator_email
    ) VALUES (
      v_result_id, p_participant_id, v_round.id, NULL, p_marks_obtained, p_max_marks,
      coalesce(p_reason, 'Initial evaluation'), v_admin.id, v_admin.email
    );

    INSERT INTO public.admin_audit_logs (
      admin_id, admin_email, action, affected_table, affected_id, affected_label,
      new_value, reason
    ) VALUES (
      v_admin.id, v_admin.email, 'SCORE_ENTERED', 'participant_round_results', v_result_id,
      format('%s (%s) - Round %s', v_part.full_name, v_part.register_number, p_round_number),
      jsonb_build_object('marks_obtained', p_marks_obtained, 'max_marks', p_max_marks),
      p_reason
    );
  END IF;

  RETURN v_result_id;
END;
$$;

-- ============================================================================
-- 11. Leaderboard Query Functions (Admin + Public)
-- Tie-breakers:
--   1. Highest total marks
--   2. Highest Round 3 marks
--   3. Highest Round 2 marks
--   4. Lowest total completion time
-- Incomplete evaluations are returned with is_complete = false and rank = NULL
-- ============================================================================
CREATE OR REPLACE FUNCTION public._compute_leaderboard_rows(p_round_number integer DEFAULT NULL)
RETURNS TABLE (
  rank integer,
  participant_id uuid,
  full_name text,
  register_number text,
  round1_marks numeric,
  round1_max numeric,
  round2_marks numeric,
  round2_max numeric,
  round3_marks numeric,
  round3_max numeric,
  total_marks numeric,
  max_marks numeric,
  percentage numeric,
  completion_time_seconds integer,
  is_evaluation_complete boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH per_part AS (
    SELECT
      p.id AS pid,
      p.full_name AS pname,
      p.register_number AS preg,
      MAX(CASE WHEN r.round_number = 1 THEN res.marks_obtained END) AS r1_m,
      MAX(CASE WHEN r.round_number = 1 THEN res.max_marks END) AS r1_max,
      MAX(CASE WHEN r.round_number = 2 THEN res.marks_obtained END) AS r2_m,
      MAX(CASE WHEN r.round_number = 2 THEN res.max_marks END) AS r2_max,
      MAX(CASE WHEN r.round_number = 3 THEN res.marks_obtained END) AS r3_m,
      MAX(CASE WHEN r.round_number = 3 THEN res.max_marks END) AS r3_max,
      COALESCE(SUM(CASE
        WHEN p_round_number IS NULL THEN COALESCE(prp.completion_seconds, 0)
        WHEN r.round_number = p_round_number THEN COALESCE(prp.completion_seconds, 0)
        ELSE 0
      END), 0)::integer AS total_secs
    FROM public.participants p
    LEFT JOIN public.participant_round_results res ON res.participant_id = p.id
    LEFT JOIN public.rounds r ON r.id = res.round_id
    LEFT JOIN public.participant_round_progress prp ON prp.participant_id = p.id AND prp.round_id = r.id
    WHERE p.disqualified = false
    GROUP BY p.id, p.full_name, p.register_number
  ),
  filtered AS (
    SELECT
      pid, pname, preg,
      r1_m, r1_max, r2_m, r2_max, r3_m, r3_max,
      CASE
        WHEN p_round_number = 1 THEN COALESCE(r1_m, 0)
        WHEN p_round_number = 2 THEN COALESCE(r2_m, 0)
        WHEN p_round_number = 3 THEN COALESCE(r3_m, 0)
        ELSE COALESCE(r1_m, 0) + COALESCE(r2_m, 0) + COALESCE(r3_m, 0)
      END AS t_marks,
      CASE
        WHEN p_round_number = 1 THEN COALESCE(r1_max, 0)
        WHEN p_round_number = 2 THEN COALESCE(r2_max, 0)
        WHEN p_round_number = 3 THEN COALESCE(r3_max, 0)
        ELSE COALESCE(r1_max, 0) + COALESCE(r2_max, 0) + COALESCE(r3_max, 0)
      END AS t_max,
      total_secs,
      CASE
        WHEN p_round_number = 1 THEN (r1_m IS NOT NULL)
        WHEN p_round_number = 2 THEN (r2_m IS NOT NULL)
        WHEN p_round_number = 3 THEN (r3_m IS NOT NULL)
        ELSE (r1_m IS NOT NULL AND r2_m IS NOT NULL AND r3_m IS NOT NULL)
      END AS is_complete
    FROM per_part
    WHERE (
      (p_round_number IS NULL AND (r1_m IS NOT NULL OR r2_m IS NOT NULL OR r3_m IS NOT NULL))
      OR (p_round_number = 1 AND r1_m IS NOT NULL)
      OR (p_round_number = 2 AND r2_m IS NOT NULL)
      OR (p_round_number = 3 AND r3_m IS NOT NULL)
    )
  ),
  ranked AS (
    SELECT
      f.*,
      CASE
        WHEN f.is_complete THEN
          RANK() OVER (
            PARTITION BY f.is_complete
            ORDER BY
              f.t_marks DESC,
              COALESCE(f.r3_m, -1) DESC,
              COALESCE(f.r2_m, -1) DESC,
              f.total_secs ASC
          )::integer
        ELSE NULL
      END AS computed_rank
    FROM filtered f
  )
  SELECT
    rk.computed_rank,
    rk.pid,
    rk.pname,
    rk.preg,
    rk.r1_m,
    rk.r1_max,
    rk.r2_m,
    rk.r2_max,
    rk.r3_m,
    rk.r3_max,
    rk.t_marks,
    rk.t_max,
    CASE WHEN rk.t_max > 0 THEN ROUND((rk.t_marks / rk.t_max) * 100, 2) ELSE 0 END,
    rk.total_secs,
    rk.is_complete
  FROM ranked rk
  ORDER BY rk.is_complete DESC, rk.computed_rank ASC NULLS LAST, rk.t_marks DESC, rk.preg ASC;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_admin_leaderboard(p_round_number integer DEFAULT NULL)
RETURNS SETOF record
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public._require_admin_record();
  RETURN QUERY SELECT * FROM public._compute_leaderboard_rows(p_round_number);
END;
$$;

-- Better strongly-typed RPC returning jsonb so Supabase JS client calls it cleanly without column-definition lists
CREATE OR REPLACE FUNCTION public.get_leaderboard_json(p_round_number integer DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rows jsonb;
BEGIN
  PERFORM public._require_admin_record();
  SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb)
  INTO v_rows
  FROM public._compute_leaderboard_rows(p_round_number) t;
  RETURN v_rows;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_public_leaderboard(p_round_number integer DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settings public.leaderboard_settings;
  v_rows jsonb;
BEGIN
  SELECT * INTO v_settings FROM public.leaderboard_settings WHERE singleton = true LIMIT 1;

  IF NOT FOUND OR NOT v_settings.public_leaderboard_enabled OR NOT v_settings.results_published THEN
    RETURN jsonb_build_object(
      'enabled', coalesce(v_settings.public_leaderboard_enabled, false),
      'published', coalesce(v_settings.results_published, false),
      'competition_title', coalesce(v_settings.competition_title, 'MIND DECODE'),
      'competition_subtitle', coalesce(v_settings.competition_subtitle, 'CODE PREDICTION CHALLENGE'),
      'rows', '[]'::jsonb
    );
  END IF;

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'rank', t.rank,
      'full_name', t.full_name,
      'register_number', t.register_number,
      'round1_marks', t.round1_marks,
      'round2_marks', t.round2_marks,
      'round3_marks', t.round3_marks,
      'total_marks', t.total_marks,
      'max_marks', t.max_marks,
      'percentage', t.percentage,
      'completion_time_seconds', t.completion_time_seconds,
      'is_evaluation_complete', t.is_evaluation_complete
    )
  ), '[]'::jsonb)
  INTO v_rows
  FROM public._compute_leaderboard_rows(p_round_number) t
  WHERE t.is_evaluation_complete = true;

  RETURN jsonb_build_object(
    'enabled', true,
    'published', true,
    'competition_title', v_settings.competition_title,
    'competition_subtitle', v_settings.competition_subtitle,
    'rows', v_rows
  );
END;
$$;
