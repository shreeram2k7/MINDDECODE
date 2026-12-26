import mammoth from 'mammoth';
import { ROUND_SPECS, type RoundNumber } from '../types/database';

export interface ParsedQuestionDraft {
  question_number: number;
  title: string;
  description: string;
  code_content: string;
  warnings: string[];
}

export interface DocxParseResult {
  questions: ParsedQuestionDraft[];
  warnings: string[];
  rawText: string;
}

const QUESTION_HEADER_REGEX =
  /^(?:Q(?:uestion)?\s*[-#.:]?\s*(\d+)|(\d+)\s*[.)\]:-])\s*(.*)$/i;

const CODE_LINE_HINT =
  /^\s*(#include|#define|int\s+|void\s+|char\s+|float\s+|double\s+|long\s+|short\s+|unsigned\s+|struct\s+|typedef\s+|printf\s*\(|scanf\s*\(|public\s+class\b|public\s+static\s+void|System\.out\.|import\s+|from\s+\w+\s+import|def\s+\w+\s*\(|print\s*\(|elif\b|for\s*\(|for\s+\w+\s+in\b|while\s*\(|while\s+.+:|do\s*\{|if\s*\(|if\s+.+:|else\b|switch\s*\(|case\s+|return\b|break;|continue;|[{};]|\w+\s*=\s*.+)/;

/**
 * Normalizes HTML blocks extracted by Mammoth into raw text while preserving
 * indentation, line breaks, and special characters (<, >, &, quotes).
 */
function htmlToStructuredLines(html: string): string[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const lines: string[] = [];

  function pushTextPreservingIndent(raw: string) {
    const normalized = raw.replace(/\r\n/g, '\n').replace(/\u00a0/g, ' ');
    for (const line of normalized.split('\n')) {
      lines.push(line);
    }
  }

  function walk(node: Node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent ?? '';
      if (text.length > 0) {
        pushTextPreservingIndent(text);
      }
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();

    if (tag === 'pre' || tag === 'code') {
      pushTextPreservingIndent(el.textContent ?? '');
      return;
    }

    if (tag === 'br') {
      lines.push('');
      return;
    }

    if (['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'tr'].includes(tag)) {
      const blockText = extractInlineText(el);
      pushTextPreservingIndent(blockText);
      return;
    }

    for (const child of Array.from(el.childNodes)) {
      walk(child);
    }
  }

  function extractInlineText(el: HTMLElement): string {
    let acc = '';
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        acc += (child.textContent ?? '').replace(/\u00a0/g, ' ');
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const cEl = child as HTMLElement;
        if (cEl.tagName.toLowerCase() === 'br') {
          acc += '\n';
        } else {
          acc += extractInlineText(cEl);
        }
      }
    }
    return acc;
  }

  walk(doc.body);
  return lines;
}

/**
 * Parses raw text (or Mammoth lines) into structured C prediction questions.
 * Preserves indentation, line breaks, and special symbols. Never silently drops content.
 */
export function parseQuestionsFromText(
  rawText: string,
  roundNumber: RoundNumber,
  expectedQuestionCount?: number
): DocxParseResult {
  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\u00a0/g, ' ');
  const lines = normalized.split('\n');
  const globalWarnings: string[] = [];

  interface RawChunk {
    questionNumber: number;
    headerTitle: string;
    bodyLines: string[];
  }

  const chunks: RawChunk[] = [];
  let preHeaderLines: string[] = [];
  let current: RawChunk | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    // Avoid mistaking C expressions or line numbers inside code braces for a new question header
    const match = trimmed.match(QUESTION_HEADER_REGEX);
    const isCodeLookingNumber =
      trimmed.startsWith('1)') || trimmed.startsWith('0)') ? false : false;
    void isCodeLookingNumber;

    // Only treat as question boundary if not indented deeply and matches Q1 / 1. / Question 1
    const leadingSpaces = line.length - line.trimStart().length;
    const isLikelyHeader =
      match !== null &&
      leadingSpaces <= 2 &&
      !/[;{}]$/.test(trimmed) &&
      (trimmed.toLowerCase().startsWith('q') || /^\d+\s*[.):\-]/.test(trimmed));

    if (isLikelyHeader && match) {
      if (current) {
        chunks.push(current);
      }
      const num = Number(match[1] ?? match[2]);
      const titleRest = (match[3] ?? '').trim();
      current = {
        questionNumber: num,
        headerTitle: titleRest,
        bodyLines: []
      };
    } else if (current) {
      current.bodyLines.push(line);
    } else if (trimmed.length > 0) {
      preHeaderLines.push(line);
    }
  }

  if (current) {
    chunks.push(current);
  }

  if (preHeaderLines.length > 0) {
    globalWarnings.push(
      `Found ${preHeaderLines.length} line(s) before the first numbered question header; please verify if anything needs to be attached to Question 1.`
    );
  }

  if (chunks.length === 0) {
    globalWarnings.push(
      'No numbered question headers (e.g. "1.", "Q1.", "Question 1:") were detected. Entire document content was placed into Question 1 for manual review.'
    );
    if (normalized.trim().length > 0) {
      chunks.push({
        questionNumber: 1,
        headerTitle: 'Imported Question 1',
        bodyLines: lines
      });
    }
  }

  const questions: ParsedQuestionDraft[] = chunks.map((chunk, idx) => {
    const qWarnings: string[] = [];
    const expectedNum = idx + 1;
    if (chunk.questionNumber !== expectedNum) {
      qWarnings.push(
        `Detected question number ${chunk.questionNumber} (expected ${expectedNum}). Verify numbering.`
      );
    }

    // Separate fenced ```c / ```java / ```python blocks if present, else heuristic split description vs code
    const bodyText = chunk.bodyLines.join('\n');
    const fenceMatch = bodyText.match(/```(?:c|cpp|java|python|py)?\s*\n([\s\S]*?)```/i);

    let description = '';
    let codeContent = '';

    if (fenceMatch) {
      codeContent = fenceMatch[1].replace(/\n+$/, '');
      description = bodyText.replace(fenceMatch[0], '').trim();
    } else {
      const descLines: string[] = [];
      const codeLines: string[] = [];
      let inCode = false;

      for (const l of chunk.bodyLines) {
        if (!inCode) {
          if (CODE_LINE_HINT.test(l) || /^\s{2,}/.test(l) || l.includes('\t')) {
            inCode = true;
            codeLines.push(l);
          } else {
            descLines.push(l);
          }
        } else {
          codeLines.push(l);
        }
      }

      // Trim leading/trailing blank lines around code WITHOUT trimming indentation!
      while (codeLines.length > 0 && codeLines[0].trim() === '') codeLines.shift();
      while (codeLines.length > 0 && codeLines[codeLines.length - 1].trim() === '') codeLines.pop();

      description = descLines.join('\n').trim();
      codeContent = codeLines.join('\n');
    }

    if (!codeContent.trim()) {
      qWarnings.push('No C code block detected automatically; please verify description vs code.');
      if (description) {
        codeContent = description;
        description = 'Predict the output of the following C program:';
      }
    }

    const title =
      chunk.headerTitle ||
      `Question ${chunk.questionNumber}`;

    if (!description) {
      description = 'Predict the exact output of the C program below.';
    }

    return {
      question_number: chunk.questionNumber,
      title,
      description,
      code_content: codeContent,
      warnings: qWarnings
    };
  });

  const requiredCount = expectedQuestionCount ?? ROUND_SPECS[roundNumber].requiredQuestions;
  if (questions.length !== requiredCount) {
    globalWarnings.push(
      `Round ${roundNumber} requires ${requiredCount} questions, but ${questions.length} question(s) were extracted.`
    );
  }

  return {
    questions,
    warnings: globalWarnings,
    rawText: normalized
  };
}

/**
 * Reads a .docx File in the browser (or ArrayBuffer in tests) using Mammoth.js,
 * extracting both raw text and structured HTML to preserve indentation and line breaks.
 */
export async function parseDocxQuestions(
  input: File | ArrayBuffer,
  roundNumber: RoundNumber,
  expectedQuestionCount?: number
): Promise<DocxParseResult> {
  const arrayBuffer = input instanceof ArrayBuffer ? input : await input.arrayBuffer();

  if (arrayBuffer.byteLength === 0) {
    throw new Error('The uploaded Word document is empty.');
  }

  const mammothInput = (
    typeof Buffer !== 'undefined'
      ? { buffer: Buffer.from(arrayBuffer) }
      : { arrayBuffer }
  ) as { arrayBuffer: ArrayBuffer };

  const [rawResult, htmlResult] = await Promise.all([
    mammoth.extractRawText(mammothInput),
    mammoth.convertToHtml(mammothInput)
  ]);

  const rawText = rawResult.value || '';
  const htmlLines = htmlResult.value ? htmlToStructuredLines(htmlResult.value) : [];
  const combinedSource =
    rawText.trim().length >= htmlLines.join('\n').trim().length ? rawText : htmlLines.join('\n');

  if (!combinedSource.trim()) {
    throw new Error('No readable text or code could be extracted from the .docx file.');
  }

  const parsed = parseQuestionsFromText(combinedSource, roundNumber, expectedQuestionCount);

  if (rawResult.messages.length > 0) {
    const mammothMsgs = rawResult.messages
      .filter((m) => m.type === 'warning' || m.type === 'error')
      .map((m) => `DOCX notice: ${m.message}`);
    parsed.warnings.push(...mammothMsgs);
  }

  return parsed;
}
