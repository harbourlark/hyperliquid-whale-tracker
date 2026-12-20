export interface Column {
  header: string;
  align?: 'left' | 'right';
}

export function renderTable(columns: Column[], rows: string[][]): string {
  const widths = columns.map((col, idx) => {
    let max = col.header.length;
    for (const row of rows) {
      const cell = row[idx] ?? '';
      if (cell.length > max) {
        max = cell.length;
      }
    }
    return max;
  });

  const pad = (text: string, width: number, align: 'left' | 'right' = 'left'): string =>
    align === 'right' ? text.padStart(width) : text.padEnd(width);

  const headerLine = columns.map((col, idx) => pad(col.header, widths[idx] ?? 0, col.align)).join('  ');
  const dividerLine = widths.map((w) => '-'.repeat(w)).join('  ');
  const bodyLines = rows.map((row) =>
    columns.map((col, idx) => pad(row[idx] ?? '', widths[idx] ?? 0, col.align)).join('  '),
  );

  return [headerLine, dividerLine, ...bodyLines].join('\n');
}
