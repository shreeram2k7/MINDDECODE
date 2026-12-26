const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

type SupportedLanguage = 'c' | 'java' | 'python';

const WANDBOX_COMPILER: Record<SupportedLanguage, string> = {
  c: 'gcc-head-c',
  java: 'openjdk-jdk-22+36',
  python: 'cpython-head'
};

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const body = (await req.json()) as {
      language?: SupportedLanguage;
      code?: string;
      stdin?: string;
    };
    const language: SupportedLanguage =
      body.language === 'java' || body.language === 'python' ? body.language : 'c';
    const code = String(body.code ?? '');
    const stdin = String(body.stdin ?? '');

    if (!code.trim()) {
      return new Response(JSON.stringify({ error: 'Source code cannot be empty.' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const started = Date.now();
    const res = await fetch('https://wandbox.org/api/compile.json', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        compiler: WANDBOX_COMPILER[language],
        code,
        stdin
      })
    });

    if (!res.ok) {
      throw new Error(`Sandbox compiler returned HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      status?: string;
      program_output?: string;
      program_error?: string;
      compiler_error?: string;
    };

    const exitCode = Number(data.status ?? 0);
    const stderr = [data.compiler_error, data.program_error].filter(Boolean).join('\n').trim();

    return new Response(
      JSON.stringify({
        success: exitCode === 0 && !data.compiler_error,
        stdout: data.program_output ?? '',
        stderr,
        exitCode,
        runner: `Wandbox (${WANDBOX_COMPILER[language]})`,
        durationMs: Date.now() - started
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
