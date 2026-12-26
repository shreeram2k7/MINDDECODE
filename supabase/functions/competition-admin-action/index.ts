import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.47.10';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

/**
 * Supabase Edge Function: competition-admin-action
 * Handles privileged admin operations & server-validated competition controls
 * using SUPABASE_SERVICE_ROLE_KEY stored strictly in Edge Function secrets.
 */
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY');

    if (!supabaseUrl || !serviceKey || !anonKey) {
      return new Response(JSON.stringify({ error: 'Server configuration missing.' }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Missing Authorization header.' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // Verify caller identity with user-scoped client
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } }
    });
    const {
      data: { user },
      error: authError
    } = await userClient.auth.getUser();

    if (authError || !user) {
      return new Response(JSON.stringify({ error: 'Unauthorized caller.' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const serviceClient = createClient(supabaseUrl, serviceKey);

    // Confirm active admin record
    const { data: adminRecord, error: adminError } = await serviceClient
      .from('admins')
      .select('id, email, full_name, role_level, is_active')
      .eq('profile_id', user.id)
      .eq('is_active', true)
      .maybeSingle();

    if (adminError || !adminRecord) {
      return new Response(JSON.stringify({ error: 'Forbidden: Active admin role required.' }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const body = await req.json();
    const { action } = body as { action: string };

    if (action === 'expire_overdue_participants') {
      const { data: overdue } = await serviceClient
        .from('participant_round_progress')
        .select('id, participant_id, round_id, server_deadline, started_at')
        .eq('status', 'in_progress')
        .lte('server_deadline', new Date().toISOString());

      let expiredCount = 0;
      for (const row of overdue ?? []) {
        await serviceClient.rpc('_expire_if_deadline_passed', {
          p_participant_id: row.participant_id,
          p_round_id: row.round_id
        });
        expiredCount += 1;
      }

      return new Response(JSON.stringify({ ok: true, expiredCount }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    if (action === 'health_summary') {
      return new Response(
        JSON.stringify({
          ok: true,
          admin: { email: adminRecord.email, role_level: adminRecord.role_level },
          serverTime: new Date().toISOString()
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ error: `Unknown action: ${action}` }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
