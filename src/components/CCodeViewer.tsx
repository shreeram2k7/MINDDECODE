import React, { useEffect, useState } from 'react';
import Editor, { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import 'monaco-editor/esm/vs/basic-languages/cpp/cpp.contribution';
import 'monaco-editor/esm/vs/basic-languages/java/java.contribution';
import 'monaco-editor/esm/vs/basic-languages/python/python.contribution';

// Configure Monaco locally so it works reliably offline/in college labs without external CDN
loader.config({ monaco });

export type SupportedCodeLanguage = 'c' | 'java' | 'python';

export function detectCodeLanguage(code: string): SupportedCodeLanguage {
  const src = code.trim();
  if (
    /\bSystem\.out\.print|\bpublic\s+class\b|\bpublic\s+static\s+void\s+main\b|\bimport\s+java\./.test(
      src
    )
  ) {
    return 'java';
  }
  if (
    !/#include\b/.test(src) &&
    (/(^|\n)\s*def\s+\w+\s*\(/.test(src) ||
      /\bprint\s*\(/.test(src) ||
      /(^|\n)\s*(from\s+\w+\s+import|import\s+\w+\s*$)/m.test(src) ||
      /(^|\n)\s*elif\b/.test(src) ||
      /\bif\s+__name__\s*==/.test(src))
  ) {
    return 'python';
  }
  return 'c';
}

interface CCodeViewerProps {
  code: string;
  language?: SupportedCodeLanguage;
  fontSize?: number;
  height?: string;
  readOnly?: boolean;
  onChange?: (value: string) => void;
}

class EditorErrorBoundary extends React.Component<
  { fallback: React.ReactNode; children: React.ReactNode },
  { hasError: boolean }
> {
  constructor(props: { fallback: React.ReactNode; children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  render() {
    if (this.state.hasError) return this.props.fallback;
    return this.props.children;
  }
}

export const CCodeViewer: React.FC<CCodeViewerProps> = ({
  code,
  language,
  fontSize = 15,
  height = '440px',
  readOnly = true,
  onChange
}) => {
  const [useFallback, setUseFallback] = useState(() => {
    if (typeof window === 'undefined') return true;
    if (import.meta.env.MODE === 'test' || navigator.userAgent.toLowerCase().includes('jsdom')) {
      return true;
    }
    return false;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || import.meta.env.MODE === 'test') {
      setUseFallback(true);
    }
  }, []);

  const fallbackPre = (
    <div
      style={{ maxHeight: height, minHeight: '220px' }}
      className="overflow-auto rounded-xl bg-[#0b1220] border border-slate-800 p-4 font-mono text-slate-100"
    >
      <table className="w-full border-collapse">
        <tbody>
          {code.split('\n').map((line, idx) => (
            <tr key={idx} className="leading-relaxed hover:bg-slate-800/30">
              <td className="select-none pr-4 text-right text-xs text-slate-500 w-10 align-top">
                {idx + 1}
              </td>
              <td
                style={{ fontSize: `${fontSize}px` }}
                className="whitespace-pre text-cyan-100 align-top"
              >
                {line || ' '}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  if (useFallback && readOnly) {
    return fallbackPre;
  }

  if (useFallback && !readOnly) {
    return (
      <textarea
        value={code}
        onChange={(e) => onChange?.(e.target.value)}
        style={{ height, fontSize: `${fontSize}px` }}
        spellCheck={false}
        className="w-full rounded-xl bg-[#0b1220] text-cyan-100 border border-slate-700 p-4 font-mono focus:border-cyan-500 focus:outline-none"
      />
    );
  }

  const detectedLanguage = language ?? detectCodeLanguage(code);

  return (
    <EditorErrorBoundary fallback={fallbackPre}>
      <div className="rounded-xl overflow-hidden border border-slate-800 bg-[#0b1220]">
        <Editor
          height={height}
          language={detectedLanguage}
          theme="vs-dark"
          value={code}
          onChange={(val) => {
            if (!readOnly && onChange) {
              onChange(val ?? '');
            }
          }}
          loading={fallbackPre}
          options={{
            readOnly,
            domReadOnly: readOnly,
            fontSize,
            fontFamily: "'JetBrains Mono', 'Fira Code', Consolas, monospace",
            lineNumbers: 'on',
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            wordWrap: 'off',
            automaticLayout: true,
            tabSize: 4,
            insertSpaces: false,
            renderWhitespace: 'selection',
            contextmenu: !readOnly,
            scrollbar: {
              vertical: 'auto',
              horizontal: 'auto'
            },
            padding: { top: 14, bottom: 14 }
          }}
        />
      </div>
    </EditorErrorBoundary>
  );
};
