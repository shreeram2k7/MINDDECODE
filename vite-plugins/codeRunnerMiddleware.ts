import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';

type SupportedLanguage = 'c' | 'java' | 'python';

interface ExecResult {
  success: boolean;
  stdout: string;
  stderr: string;
  exitCode: number;
  runner: string;
  durationMs: number;
}

const WANDBOX_COMPILER: Record<SupportedLanguage, string> = {
  c: 'gcc-head-c',
  java: 'openjdk-jdk-22+36',
  python: 'cpython-head'
};

function runProcess(
  cmd: string,
  args: string[],
  cwd: string,
  stdinData: string,
  timeoutMs = 6000
): Promise<{ stdout: string; stderr: string; exitCode: number; notFound?: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, windowsHide: true });
    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      resolve({
        stdout,
        stderr: (stderr ? stderr + '\n' : '') + 'Execution timed out (limit: 6 seconds).',
        exitCode: 124
      });
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        stdout: '',
        stderr: err.message,
        exitCode: 1,
        notFound: err.code === 'ENOENT'
      });
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        stdout,
        stderr,
        exitCode: code ?? 0
      });
    });

    if (stdinData) {
      child.stdin.write(stdinData);
    }
    child.stdin.end();
  });
}

async function runViaWandbox(
  language: SupportedLanguage,
  code: string,
  stdin: string
): Promise<ExecResult> {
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
    throw new Error(`Sandbox compiler HTTP ${res.status}`);
  }

  const data = (await res.json()) as {
    status?: string;
    program_output?: string;
    program_error?: string;
    compiler_error?: string;
    compiler_message?: string;
  };

  const exitCode = Number(data.status ?? 0);
  const stderrParts = [data.compiler_error, data.program_error].filter(Boolean);
  const stderr = stderrParts.join('\n').trim();
  const stdout = data.program_output ?? '';

  return {
    success: exitCode === 0 && !data.compiler_error,
    stdout,
    stderr,
    exitCode,
    runner: `Wandbox (${WANDBOX_COMPILER[language]})`,
    durationMs: Date.now() - started
  };
}

async function executeCodeLocallyOrSandbox(
  language: SupportedLanguage,
  code: string,
  stdin: string
): Promise<ExecResult> {
  const started = Date.now();
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mind-decode-run-'));

  try {
    if (language === 'python') {
      const pyFile = path.join(tmpDir, 'main.py');
      await fs.writeFile(pyFile, code, 'utf8');
      const res = await runProcess('python', [pyFile], tmpDir, stdin);
      if (!res.notFound) {
        return {
          success: res.exitCode === 0,
          stdout: res.stdout,
          stderr: res.stderr,
          exitCode: res.exitCode,
          runner: 'Local Python',
          durationMs: Date.now() - started
        };
      }
      return await runViaWandbox('python', code, stdin);
    }

    if (language === 'java') {
      const classMatch = code.match(/\bpublic\s+class\s+([A-Za-z_][A-Za-z0-9_]*)/);
      const className = classMatch ? classMatch[1] : 'Main';
      const javaFile = path.join(tmpDir, `${className}.java`);
      await fs.writeFile(javaFile, code, 'utf8');

      const compileRes = await runProcess('javac', [javaFile], tmpDir, '');
      if (compileRes.notFound) {
        return await runViaWandbox('java', code, stdin);
      }
      if (compileRes.exitCode !== 0) {
        return {
          success: false,
          stdout: compileRes.stdout,
          stderr: compileRes.stderr,
          exitCode: compileRes.exitCode,
          runner: 'Local Java (javac)',
          durationMs: Date.now() - started
        };
      }

      const runRes = await runProcess('java', ['-cp', tmpDir, className], tmpDir, stdin);
      return {
        success: runRes.exitCode === 0,
        stdout: runRes.stdout,
        stderr: runRes.stderr,
        exitCode: runRes.exitCode,
        runner: 'Local Java',
        durationMs: Date.now() - started
      };
    }

    // C language: try gcc, then clang, then Wandbox sandbox
    const cFile = path.join(tmpDir, 'main.c');
    const exeFile = path.join(tmpDir, process.platform === 'win32' ? 'main.exe' : 'main');
    await fs.writeFile(cFile, code, 'utf8');

    let compileRes = await runProcess('gcc', [cFile, '-o', exeFile], tmpDir, '');
    if (compileRes.notFound) {
      compileRes = await runProcess('clang', [cFile, '-o', exeFile], tmpDir, '');
    }
    if (compileRes.notFound) {
      return await runViaWandbox('c', code, stdin);
    }

    if (compileRes.exitCode !== 0) {
      return {
        success: false,
        stdout: compileRes.stdout,
        stderr: compileRes.stderr,
        exitCode: compileRes.exitCode,
        runner: 'Local C Compiler',
        durationMs: Date.now() - started
      };
    }

    const runRes = await runProcess(exeFile, [], tmpDir, stdin);
    return {
      success: runRes.exitCode === 0,
      stdout: runRes.stdout,
      stderr: runRes.stderr,
      exitCode: runRes.exitCode,
      runner: 'Local C Compiler',
      durationMs: Date.now() - started
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

function attachMiddleware(middlewares: {
  use: (
    route: string,
    handler: (req: IncomingMessage, res: ServerResponse, next: () => void) => void
  ) => void;
}) {
  middlewares.use('/api/execute-code', (req, res, next) => {
    if (req.method !== 'POST') {
      next();
      return;
    }

    let rawBody = '';
    req.on('data', (chunk: Buffer) => {
      rawBody += chunk.toString('utf8');
    });
    req.on('end', () => {
      void (async () => {
        try {
          const body = JSON.parse(rawBody || '{}') as {
            language?: SupportedLanguage;
            code?: string;
            stdin?: string;
          };
          const language: SupportedLanguage =
            body.language === 'java' || body.language === 'python' ? body.language : 'c';
          const code = String(body.code ?? '');
          const stdin = String(body.stdin ?? '');

          if (!code.trim()) {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: 'Source code cannot be empty.' }));
            return;
          }

          const result = await executeCodeLocallyOrSandbox(language, code, stdin);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(result));
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: (err as Error).message || 'Code execution failed.' }));
        }
      })();
    });
  });
}

export function codeRunnerPlugin(): Plugin {
  return {
    name: 'mind-decode-code-runner',
    configureServer(server) {
      attachMiddleware(server.middlewares);
    },
    configurePreviewServer(server) {
      attachMiddleware(server.middlewares);
    }
  };
}
