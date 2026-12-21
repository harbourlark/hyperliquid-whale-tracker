import { appendFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

export type ExportFormat = 'jsonl' | 'csv';

export function resolveExportFormat(outPath: string, explicitFormat?: ExportFormat): ExportFormat {
  if (explicitFormat) {
    return explicitFormat;
  }
  return outPath.trim().toLowerCase().endsWith('.csv') ? 'csv' : 'jsonl';
}

export function formatJsonlLine(record: Record<string, unknown>): string {
  return JSON.stringify(record) + '\n';
}

export function escapeCsvField(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  const str = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (/[",\r\n]/.test(str)) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

export function formatCsvRow(
  columns: readonly string[],
  record: Record<string, unknown>,
): string {
  return columns.map((col) => escapeCsvField(record[col])).join(',') + '\n';
}

export class StructuredExporter {
  readonly filePath: string;
  readonly format: ExportFormat;
  readonly columns: readonly string[];
  private headerWritten = false;
  private exportedCount = 0;

  constructor(filePath: string, format: ExportFormat, columns: readonly string[]) {
    this.filePath = filePath;
    this.format = format;
    this.columns = columns;
  }

  get count(): number {
    return this.exportedCount;
  }

  append(record: Record<string, unknown>): void {
    const dir = dirname(this.filePath);
    if (dir && dir !== '.') {
      mkdirSync(dir, { recursive: true });
    }

    if (this.format === 'csv') {
      if (!this.headerWritten) {
        const needsHeader = !existsSync(this.filePath) || statSync(this.filePath).size === 0;
        if (needsHeader) {
          const headerLine = this.columns.map((c) => escapeCsvField(c)).join(',') + '\n';
          appendFileSync(this.filePath, headerLine, 'utf8');
        }
        this.headerWritten = true;
      }
      appendFileSync(this.filePath, formatCsvRow(this.columns, record), 'utf8');
    } else {
      appendFileSync(this.filePath, formatJsonlLine(record), 'utf8');
    }
    this.exportedCount += 1;
  }
}
