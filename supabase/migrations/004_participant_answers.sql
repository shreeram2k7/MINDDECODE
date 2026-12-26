-- ============================================================================
-- MIND DECODE — Migration 004: Confidential Participant Text Answer Storage
-- Stores typed participant predictions in a strictly admin-visible table.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.participant_answer_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  participant_id uuid NOT NULL REFERENCES public.participants(id) ON DELETE CASCADE,
  round_id uuid NOT NULL REFERENCES public.rounds(id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
  question_number integer NOT NULL CHECK (question_number >= 1),
  answer_text text NOT NULL DEFAULT '',
  submitted_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (participant_id, question_id)
);

CREATE INDEX IF NOT EXISTS idx_answer_submissions_part_round
  ON public.participant_answer_submissions(participant_id, round_id, question_number);

DROP TRIGGER IF EXISTS trg_touch_participant_answer_submissions ON public.participant_answer_submissions;
CREATE TRIGGER trg_touch_participant_answer_submissions
  BEFORE UPDATE ON public.participant_answer_submissions
  FOR EACH ROW EXECUTE FUNCTION public._touch_updated_at();

-- Strict RLS: ONLY active admins can query this table directly
ALTER TABLE public.participant_answer_submissions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage participant answer submissions" ON public.participant_answer_submissions;
CREATE POLICY "Admins manage participant answer submissions" ON public.participant_answer_submissions
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

REVOKE ALL ON public.participant_answer_submissions FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.participant_answer_submissions TO authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.participant_answer_submissions;
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END;
  END IF;
END $$;

-- ============================================================================
-- RPC: Save / Update Participant's Own Text Answer (Session & Deadline Validated)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.save_participant_answer(
  p_participant_id uuid,
  p_session_token uuid,
  p_round_number integer,
  p_question_id uuid,
  p_answer_text text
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
    participant_id, round_id, question_id, question_number, answer_text
  ) VALUES (
    v_part.id, v_round.id, v_q.id, v_q.question_number, coalesce(p_answer_text, '')
  )
  ON CONFLICT (participant_id, question_id) DO UPDATE SET
    question_number = EXCLUDED.question_number,
    answer_text = EXCLUDED.answer_text,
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

-- ============================================================================
-- RPC: Retrieve Participant's Own Saved Answers for Active Round Restore
-- ============================================================================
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
      'updated_at', s.updated_at
    ) ORDER BY s.question_number ASC
  ), '[]'::jsonb)
  INTO v_rows
  FROM public.participant_answer_submissions s
  WHERE s.participant_id = v_part.id AND s.round_id = v_round.id;

  RETURN v_rows;
END;
$$;

-- ============================================================================
-- RPC: Admin Confidential View of Participant Answers + Expected Output Reference
-- ============================================================================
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

GRANT EXECUTE ON FUNCTION public.save_participant_answer(uuid, uuid, integer, uuid, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_participant_own_answers(uuid, uuid, integer) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.admin_get_participant_answers(uuid, integer) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_get_participant_answers(uuid, integer) TO authenticated;

NOTIFY pgrst, 'reload schema';
