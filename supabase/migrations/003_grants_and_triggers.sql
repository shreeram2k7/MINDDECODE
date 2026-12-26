-- ============================================================================
-- MIND DECODE — Migration 003: Triggers, Execution Grants & Admin Bootstrap Helper
-- ============================================================================

CREATE OR REPLACE FUNCTION public._touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['profiles', 'participants', 'rounds', 'questions', 'participant_round_progress', 'participant_live_status', 'participant_round_results', 'leaderboard_settings'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_touch_%I ON public.%I;', t, t);
    EXECUTE format('CREATE TRIGGER trg_touch_%I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public._touch_updated_at();', t, t);
  END LOOP;
END $$;

-- Grant schema & table permissions safely (RLS enforces row-level authorization)
GRANT USAGE ON SCHEMA public TO anon, authenticated;

-- Authenticated role table grants (RLS policies restrict sensitive tables to is_admin())
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.profiles,
  public.admins,
  public.participants,
  public.rounds,
  public.questions,
  public.question_answer_keys,
  public.round_permissions,
  public.participant_round_progress,
  public.participant_live_status,
  public.monitoring_events,
  public.participant_round_results,
  public.evaluation_history,
  public.notifications,
  public.admin_audit_logs,
  public.leaderboard_settings
TO authenticated;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;

-- Anon role: ONLY public metadata & publish settings; sensitive tables are revoked
REVOKE ALL ON
  public.profiles,
  public.admins,
  public.participants,
  public.questions,
  public.question_answer_keys,
  public.round_permissions,
  public.participant_round_progress,
  public.participant_live_status,
  public.monitoring_events,
  public.participant_round_results,
  public.evaluation_history,
  public.notifications,
  public.admin_audit_logs
FROM anon;

GRANT SELECT ON public.rounds, public.leaderboard_settings TO anon;

GRANT EXECUTE ON FUNCTION public.is_admin() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.current_admin_id() TO authenticated;

-- Public & Participant session-validated RPCs
GRANT EXECUTE ON FUNCTION public.participant_login(text, text, uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.participant_restore_session(uuid, uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.participant_logout(uuid, uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_participant_portal_state(uuid, uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_participant_round(uuid, uuid, integer) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_round_questions(uuid, uuid, integer) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_question_viewed(uuid, uuid, integer, integer) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_participant_round(uuid, uuid, integer) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.participant_heartbeat(uuid, uuid, integer, integer, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_monitoring_event(uuid, uuid, integer, text, jsonb) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_next_round_approval(uuid, uuid, integer) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_leaderboard(integer) TO anon, authenticated;

-- Admin-only RPCs (internal _require_admin_record() enforces active admin role)
REVOKE ALL ON FUNCTION public.admin_log_action(text, text, uuid, text, jsonb, jsonb, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_log_action(text, text, uuid, text, jsonb, jsonb, text) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_authorize_round(uuid[], integer) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_authorize_round(uuid[], integer) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_lock_participant_round(uuid, integer, boolean, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_lock_participant_round(uuid, integer, boolean, text) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_extend_participant_timer(uuid, integer, integer, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_extend_participant_timer(uuid, integer, integer, text) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_reset_participant_round(uuid, integer, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_reset_participant_round(uuid, integer, text) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_reset_participant_session(uuid, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_reset_participant_session(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_disqualify_participant(uuid, boolean, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_disqualify_participant(uuid, boolean, text) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_control_round(integer, text, integer, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_control_round(integer, text, integer, text) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_save_evaluation(uuid, integer, numeric, numeric, text, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.admin_save_evaluation(uuid, integer, numeric, numeric, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.get_leaderboard_json(integer) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_leaderboard_json(integer) TO authenticated;
