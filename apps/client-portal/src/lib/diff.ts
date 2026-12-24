/** One line of a comparison between two versions of a text. */
export interface DiffLine { kind: 'same' | 'added' | 'removed'; text: string }

/**
 * Line-by-line comparison (longest common subsequence). Texts of editorial
 * items are short enough for the quadratic table; longer ones are compared
 * as a whole replacement rather than freezing the page.
 */
export function diffLines(before: string, after: string, maxCells = 4_000_000): DiffLine[] {
  const a = before.split('\n');
  const b = after.split('\n');
  if (a.length * b.length > maxCells) {
    return [...a.map((text) => ({ kind: 'removed' as const, text })), ...b.map((text) => ({ kind: 'added' as const, text }))];
  }
  const n = a.length, m = b.length;
  const table: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ kind: 'same', text: a[i]! }); i++; j++; }
    else if (table[i + 1]![j]! >= table[i]![j + 1]!) { out.push({ kind: 'removed', text: a[i]! }); i++; }
    else { out.push({ kind: 'added', text: b[j]! }); j++; }
  }
  while (i < n) out.push({ kind: 'removed', text: a[i++]! });
  while (j < m) out.push({ kind: 'added', text: b[j++]! });
  return out;
}

/** One row of a side-by-side comparison: the earlier line, the later line, or both when unchanged. */
export interface SideRow { kind: 'same' | 'changed' | 'removed' | 'added'; left: string | null; right: string | null }

/**
 * The comparison as two columns (M21): unchanged lines side by side; a run
 * of removed lines next to the run of added lines that replaced it.
 */
export function sideBySide(lines: readonly DiffLine[]): SideRow[] {
  const out: SideRow[] = [];
  for (let i = 0; i < lines.length;) {
    if (lines[i]!.kind === 'same') { out.push({ kind: 'same', left: lines[i]!.text, right: lines[i]!.text }); i++; continue; }
    const removed: string[] = [], added: string[] = [];
    while (i < lines.length && lines[i]!.kind === 'removed') removed.push(lines[i++]!.text);
    while (i < lines.length && lines[i]!.kind === 'added') added.push(lines[i++]!.text);
    for (let k = 0; k < Math.max(removed.length, added.length); k++) {
      const left = removed[k] ?? null, right = added[k] ?? null;
      out.push({ kind: left !== null && right !== null ? 'changed' : left !== null ? 'removed' : 'added', left, right });
    }
  }
  return out;
}
