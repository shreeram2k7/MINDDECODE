import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { LeaderboardEntry } from '../types/database';
import { formatCompletionDuration } from './timer';

function buildExportRows(rows: LeaderboardEntry[]) {
  return rows.map((row) => ({
    Rank: row.rank ?? 'Pending',
    'Participant Name': row.full_name,
    'Register Number': row.register_number,
    'Round 1 Marks': row.round1_marks ?? '—',
    'Round 2 Marks': row.round2_marks ?? '—',
    'Round 3 Marks': row.round3_marks ?? '—',
    'Total Marks': row.total_marks,
    'Maximum Marks': row.max_marks,
    'Percentage (%)': `${row.percentage.toFixed(2)}%`,
    'Completion Time': formatCompletionDuration(row.completion_time_seconds),
    Status: row.is_evaluation_complete ? 'Final' : 'Pending Evaluation'
  }));
}

export function exportLeaderboardToExcel(rows: LeaderboardEntry[], title = 'MindDecode_Leaderboard'): void {
  const data = buildExportRows(rows);
  const worksheet = XLSX.utils.json_to_sheet(data);
  worksheet['!cols'] = [
    { wch: 8 },
    { wch: 24 },
    { wch: 18 },
    { wch: 14 },
    { wch: 14 },
    { wch: 14 },
    { wch: 14 },
    { wch: 14 },
    { wch: 14 },
    { wch: 16 },
    { wch: 18 }
  ];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Leaderboard');
  XLSX.writeFile(workbook, `${title}.xlsx`);
}

export function generateCsvString(rows: LeaderboardEntry[]): string {
  const data = buildExportRows(rows);
  if (data.length === 0) return '';
  const headers = Object.keys(data[0]);
  const escapeCell = (val: unknown): string => {
    const str = String(val ?? '');
    if (/[",\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const lines = [
    headers.map(escapeCell).join(','),
    ...data.map((row) => headers.map((h) => escapeCell(row[h as keyof typeof row])).join(','))
  ];
  return lines.join('\n');
}

export function exportLeaderboardToCsv(rows: LeaderboardEntry[], title = 'MindDecode_Leaderboard'): void {
  const csv = generateCsvString(rows);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${title}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function exportLeaderboardToPdf(
  rows: LeaderboardEntry[],
  title = 'MIND DECODE — Official Competition Leaderboard'
): void {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });

  doc.setFillColor(10, 20, 40);
  doc.rect(0, 0, doc.internal.pageSize.getWidth(), 64, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(18);
  doc.text(title, 36, 32);
  doc.setFontSize(10);
  doc.setTextColor(103, 232, 249);
  doc.text(`Generated on ${new Date().toLocaleString()} • Code Prediction Challenge`, 36, 50);

  const tableRows = rows.map((row) => [
    row.rank !== null ? `#${row.rank}` : 'Pending',
    row.full_name,
    row.register_number,
    row.round1_marks !== null ? String(row.round1_marks) : '—',
    row.round2_marks !== null ? String(row.round2_marks) : '—',
    row.round3_marks !== null ? String(row.round3_marks) : '—',
    String(row.total_marks),
    String(row.max_marks),
    `${row.percentage.toFixed(2)}%`,
    formatCompletionDuration(row.completion_time_seconds)
  ]);

  autoTable(doc, {
    startY: 80,
    head: [[
      'Rank',
      'Participant Name',
      'Register No.',
      'R1 Marks',
      'R2 Marks',
      'R3 Marks',
      'Total',
      'Max',
      'Percentage',
      'Completion Time'
    ]],
    body: tableRows,
    styles: { fontSize: 9, cellPadding: 6 },
    headStyles: { fillColor: [16, 32, 61], textColor: [255, 255, 255], fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 252] }
  });

  doc.save(`${title.replace(/[^a-z0-9]+/gi, '_')}.pdf`);
}
