# MIND DECODE — Supabase & Deployment Setup Guide

## 1. Credentials Required From Owner
Create a `.env` file in the project root (copy `.env.example`) and supply:

```env
VITE_SUPABASE_URL=https://YOUR_PROJECT_ID.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR_PUBLIC_ANON_KEY
```

> **Security Rule:** NEVER place `SUPABASE_SERVICE_ROLE_KEY` in `.env` or any `VITE_*` variable. The service role key belongs strictly in Supabase Edge Function secrets.

---

## 2. Database Schema & RPC Setup
Open your Supabase Dashboard → **SQL Editor** and run these three migration files in exact order:
1. `supabase/migrations/001_initial_schema.sql` — Creates all 13+ core tables, constraints, indexes, seed rounds, RLS policies, and Realtime publications.
2. `supabase/migrations/002_rpc_functions.sql` — Creates server-side RPCs for participant login, session restore, server-enforced round timers, secure question delivery (without answer keys), live monitoring, evaluation, and tie-broken leaderboard computation.
3. `supabase/migrations/003_grants_and_triggers.sql` — Attaches `updated_at` triggers and least-privilege `EXECUTE` grants.

---

## 3. Creating Your First Administrator Account
Admin accounts are protected by Supabase Authentication + the `admins` table (`is_admin()` RLS check). No credentials are hardcoded in source code.

1. In Supabase Dashboard → **Authentication → Users**, click **Add User** and create an admin user (e.g., `admin@college.edu` with a strong password). Copy the created user's `UUID`.
2. Run the following SQL in the **SQL Editor** (replace the UUID, email, and name):

```sql
INSERT INTO public.profiles (id, role, full_name, email)
VALUES ('YOUR-AUTH-USER-UUID', 'admin', 'Chief Competition Admin', 'admin@college.edu');

INSERT INTO public.admins (profile_id, email, full_name, role_level, is_active)
VALUES ('YOUR-AUTH-USER-UUID', 'admin@college.edu', 'Chief Competition Admin', 'super_admin', true);
```

3. Sign in at `/admin/login`.

---

## 4. Deploying the Edge Function (Optional / Recommended)
If using the Supabase CLI:
```bash
supabase functions deploy competition-admin-action
```
The built-in Supabase Edge Runtime automatically injects `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY`.

---

## 5. Running Locally & Testing
```bash
npm install
npm run test
npm run build
npm run dev
```
