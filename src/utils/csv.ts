import type { QueryResult } from '../protocol.ts';

export function toCsv(result: QueryResult): string {
  return '\uFEFF' + [result.columns, ...result.rows].map(row => row.map(value => {
    const text = value ?? '';
    const safe = /^[=+@\-\t\r]/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  }).join(',')).join('\r\n');
}
