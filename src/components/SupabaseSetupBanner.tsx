import React from 'react';
import { Database, KeyRound, Terminal } from 'lucide-react';
import { BrandLogo } from './BrandLogo';

export const SupabaseSetupBanner: React.FC = () => {
  return (
    <div className="min-h-screen bg-navy-950 text-slate-100 flex items-center justify-center p-6">
      <div className="max-w-2xl w-full rounded-2xl border border-cyan-500/30 bg-navy-900/90 p-8 shadow-2xl space-y-6">
        <BrandLogo variant="dark" size="lg" />

        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 flex items-start gap-3">
          <KeyRound className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <h2 className="font-bold text-amber-200 text-sm">Supabase Configuration Required</h2>
            <p className="text-xs text-amber-100/80 mt-1">
              MIND DECODE is ready, but <code>VITE_SUPABASE_URL</code> and{' '}
              <code>VITE_SUPABASE_ANON_KEY</code> have not been configured in <code>.env</code>.
            </p>
          </div>
        </div>

        <div className="space-y-4 text-sm text-slate-300">
          <div className="flex items-start gap-3">
            <Database className="w-5 h-5 text-cyan-400 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-white">1. Run Database Migrations in Supabase</p>
              <p className="text-xs text-slate-400 mt-0.5">
                Execute <code>supabase/migrations/001_initial_schema.sql</code>,{' '}
                <code>002_rpc_functions.sql</code>, and <code>003_grants_and_triggers.sql</code>{' '}
                in your Supabase SQL Editor.
              </p>
            </div>
          </div>

          <div className="flex items-start gap-3">
            <Terminal className="w-5 h-5 text-purple-400 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-white">2. Supply Frontend Credentials in .env</p>
              <pre className="mt-2 rounded-lg bg-slate-950 border border-slate-800 p-3 text-xs text-cyan-300 overflow-x-auto">
{`VITE_SUPABASE_URL=https://YOUR_PROJECT_ID.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR_PUBLIC_ANON_KEY`}
              </pre>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
