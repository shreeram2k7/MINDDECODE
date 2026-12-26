import { describe, expect, it, vi } from 'vitest';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import {
  computeRemainingSeconds,
  computeServerClockOffsetMs,
  formatCountdown,
  getTimerWarningLevel
} from '../utils/timer';
import { calculateLeaderboardRankings } from '../utils/leaderboard';
import { parseDocxQuestions, parseQuestionsFromText } from '../utils/docxParser';
import { generateCsvString } from '../utils/exportResults';
import { detectCodeLanguage } from '../components/CCodeViewer';
import { calculateRoundScoreFromCorrectCount } from '../types/database';

describe('Server-Side Countdown Timer Utilities', () => {
  it('computes clock skew offset and remaining seconds accurately', () => {
    const clientNow = new Date('2026-12-09T10:00:00.000Z').getTime();
    const serverNow = '2026-12-09T10:00:10.000Z'; // Server 10s ahead
    const offset = computeServerClockOffsetMs(serverNow, clientNow);
    expect(offset).toBe(10000);

    const deadline = '2026-12-09T10:45:10.000Z';
    const remaining = computeRemainingSeconds(deadline, offset, clientNow);
    expect(remaining).toBe(45 * 60);
    expect(formatCountdown(remaining)).toBe('45:00');
  });

  it('triggers 5-minute, 1-minute, and expired warning levels', () => {
    expect(getTimerWarningLevel(301)).toBe('normal');
    expect(getTimerWarningLevel(300)).toBe('warning_5m');
    expect(getTimerWarningLevel(61)).toBe('warning_5m');
    expect(getTimerWarningLevel(60)).toBe('critical_1m');
    expect(getTimerWarningLevel(1)).toBe('critical_1m');
    expect(getTimerWarningLevel(0)).toBe('expired');
  });
});

describe('Leaderboard Tie-Breaking & Ranking Rules', () => {
  it('ranks by Total Marks -> Round 3 -> Round 2 -> Lowest Time, ties share rank, incomplete unranked', () => {
    const ranked = calculateLeaderboardRankings([
      {
        participant_id: 'p1',
        full_name: 'Alice',
        register_number: '22CSE01',
        round1_marks: 18,
        round1_max: 20,
        round2_marks: 12,
        round2_max: 15,
        round3_marks: 10,
        round3_max: 10,
        completion_time_seconds: 3000
      },
      {
        participant_id: 'p2',
        full_name: 'Bob',
        register_number: '22CSE02',
        round1_marks: 19,
        round1_max: 20,
        round2_marks: 13,
        round2_max: 15,
        round3_marks: 8,
        round3_max: 10,
        completion_time_seconds: 2500
      },
      {
        participant_id: 'p3',
        full_name: 'Charlie',
        register_number: '22CSE03',
        round1_marks: 18,
        round1_max: 20,
        round2_marks: 12,
        round2_max: 15,
        round3_marks: 10,
        round3_max: 10,
        completion_time_seconds: 3000
      },
      {
        participant_id: 'p4',
        full_name: 'Diana',
        register_number: '22CSE04',
        round1_marks: 20,
        round1_max: 20,
        round2_marks: 15,
        round2_max: 15,
        round3_marks: null,
        round3_max: null,
        completion_time_seconds: 1500
      }
    ]);

    // Alice & Charlie both have 40 total, 10 R3, 12 R2, 3000s -> both Rank 1
    expect(ranked[0].full_name).toBe('Alice');
    expect(ranked[0].rank).toBe(1);
    expect(ranked[1].full_name).toBe('Charlie');
    expect(ranked[1].rank).toBe(1);

    // Bob also has 40 total, but R3=8 < 10 -> Rank 3
    expect(ranked[2].full_name).toBe('Bob');
    expect(ranked[2].rank).toBe(3);

    // Diana is missing Round 3 -> rank must be null
    expect(ranked[3].full_name).toBe('Diana');
    expect(ranked[3].is_evaluation_complete).toBe(false);
    expect(ranked[3].rank).toBeNull();
  });

  it('generates valid CSV output with all columns', () => {
    const ranked = calculateLeaderboardRankings([
      {
        participant_id: 'p1',
        full_name: 'Alice, Jr.',
        register_number: '22CSE01',
        round1_marks: 18,
        round1_max: 20,
        round2_marks: 14,
        round2_max: 15,
        round3_marks: 9,
        round3_max: 10,
        completion_time_seconds: 2450
      }
    ]);
    const csv = generateCsvString(ranked);
    expect(csv).toContain('Rank,Participant Name,Register Number');
    expect(csv).toContain('"Alice, Jr."');
    expect(csv).toContain('22CSE01');
    expect(csv).toContain('41');
  });
});

describe('Word (.docx) C Question Extraction & Formatting Preservation', () => {
  it('extracts questions from a real .docx buffer preserving indentation & special symbols', async () => {
    const doc = new Document({
      sections: [
        {
          children: [
            new Paragraph({ children: [new TextRun('1. Pointer Arithmetic')] }),
            new Paragraph({ children: [new TextRun('#include <stdio.h>')] }),
            new Paragraph({ children: [new TextRun('int main() {')] }),
            new Paragraph({ children: [new TextRun('    int x = 10;')] }),
            new Paragraph({ children: [new TextRun('    printf("%d\\n", ++x);')] }),
            new Paragraph({ children: [new TextRun('    return 0;')] }),
            new Paragraph({ children: [new TextRun('}')] }),
            new Paragraph({ children: [new TextRun('2. Bitwise Shift')] }),
            new Paragraph({ children: [new TextRun('#include <stdio.h>')] }),
            new Paragraph({ children: [new TextRun('int main() {')] }),
            new Paragraph({ children: [new TextRun('    printf("%d", 1 << 3);')] }),
            new Paragraph({ children: [new TextRun('    return 0;')] }),
            new Paragraph({ children: [new TextRun('}')] })
          ]
        }
      ]
    });

    const nodeBuffer = await Packer.toBuffer(doc);
    const copy = new Uint8Array(nodeBuffer.byteLength);
    copy.set(nodeBuffer);
    const parsed = await parseDocxQuestions(copy.buffer, 1);
    expect(parsed.questions).toHaveLength(2);
    expect(parsed.questions[0].question_number).toBe(1);
    expect(parsed.questions[0].code_content).toContain('#include <stdio.h>');
    expect(parsed.questions[0].code_content).toContain('    int x = 10;');
    expect(parsed.questions[0].code_content).toContain('printf("%d\\n", ++x);');
    // Round 1 expects 5 questions, so parser must emit count mismatch warning
    expect(parsed.warnings.some((w) => w.includes('requires 5 questions'))).toBe(true);
  });

  it('never silently drops unparsed pre-header content and emits warning', () => {
    const res = parseQuestionsFromText(
      'Competition Header Notice\nQ1. Sample\n#include <stdio.h>\nint main() { return 0; }',
      3
    );
    expect(res.questions).toHaveLength(1);
    expect(res.warnings.some((w) => w.includes('before the first numbered question'))).toBe(true);
    expect(res.warnings.some((w) => w.includes('requires 3 questions'))).toBe(true);
  });

  it('auto-detects C, Java, and Python source code for syntax highlighting', () => {
    expect(detectCodeLanguage('#include <stdio.h>\nint main(){ printf("hi"); }')).toBe('c');
    expect(
      detectCodeLanguage('public class Main {\n  public static void main(String[] a) {\n    System.out.println(42);\n  }\n}')
    ).toBe('java');
    expect(detectCodeLanguage('def solve(n):\n    print(n * 2)\nsolve(5)')).toBe('python');
  });

  it('computes 100-mark round totals for Round 1 (5 Qs), Round 2 (3 Qs), and Round 3 (3 Qs)', () => {
    expect(calculateRoundScoreFromCorrectCount(1, 5)).toBe(20);
    expect(calculateRoundScoreFromCorrectCount(5, 5)).toBe(100);
    expect(calculateRoundScoreFromCorrectCount(1, 3)).toBe(33.33);
    expect(calculateRoundScoreFromCorrectCount(2, 3)).toBe(66.67);
    expect(calculateRoundScoreFromCorrectCount(3, 3)).toBe(100);
    expect(calculateRoundScoreFromCorrectCount(0, 5)).toBe(0);
  });
});

// Keep vi referenced cleanly
vi.fn();
