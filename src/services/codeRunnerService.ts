import type { SupportedCodeLanguage } from '../components/CCodeViewer';
import { getSupabaseClient, isSupabaseConfigured } from '../lib/supabase';

export interface CodeExecutionResult {
  success: boolean;
  stdout: string;
  stderr: string;
  exitCode: number;
  runner: string;
  durationMs: number;
}

const WANDBOX_COMPILER: Record<SupportedCodeLanguage, string> = {
  c: 'gcc-head-c',
  java: 'openjdk-jdk-22+36',
  python: 'cpython-head'
};

export async function executeSourceCode(params: {
  language: SupportedCodeLanguage;
  code: string;
  stdin?: string;
}): Promise<CodeExecutionResult> {
  const { language, code, stdin = '' } = params;
  if (!code.trim()) {
    throw new Error('Source code cannot be empty.');
  }

  // 1. Try Vite dev/preview local runner endpoint (/api/execute-code)
  try {
    const res = await fetch('/api/execute-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language, code, stdin })
    });
    if (res.ok) {
      return (await res.json()) as CodeExecutionResult;
    }
    if (res.status !== 404 && res.status !== 405) {
      const errData = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errData.error || `Execution error (HTTP ${res.status})`);
    }
  } catch (err) {
    // Only fall through on network/404 unavailability; surface explicit compiler/runtime errors
    if (err instanceof Error && err.message.startsWith('Execution error')) {
      throw err;
    }
  }

  // 2. Try Supabase Edge Function (production deployment)
  if (isSupabaseConfigured) {
    try {
      const supabase = getSupabaseClient();
      const { data, error } = await supabase.functions.invoke('execute-code', {
        body: { language, code, stdin }
      });
      if (!error && data) {
        return data as CodeExecutionResult;
      }
    } catch {
      // Fallback to Wandbox directly below
    }
  }

  // 3. Direct Wandbox sandbox fallback
  const started = Date.now();
  const wbRes = await fetch('https://wandbox.org/api/compile.json', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      compiler: WANDBOX_COMPILER[language],
      code,
      stdin
    })
  });
  if (!wbRes.ok) {
    throw new Error(`Code execution service unavailable (HTTP ${wbRes.status}).`);
  }
  const wbData = (await wbRes.json()) as {
    status?: string;
    program_output?: string;
    program_error?: string;
    compiler_error?: string;
  };
  const exitCode = Number(wbData.status ?? 0);
  const stderr = [wbData.compiler_error, wbData.program_error].filter(Boolean).join('\n').trim();

  return {
    success: exitCode === 0 && !wbData.compiler_error,
    stdout: wbData.program_output ?? '',
    stderr,
    exitCode,
    runner: `Wandbox (${WANDBOX_COMPILER[language]})`,
    durationMs: Date.now() - started
  };
}
