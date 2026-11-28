export interface DiffLine {
  kind: 'context' | 'add' | 'del' | 'meta';
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface SplitDiffRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: DiffLine[];
  splitRows: SplitDiffRow[];
}

export interface ParsedDiffFile {
  headerLines: string[];
  oldPath: string;
  newPath: string;
  isBinary: boolean;
  hunks: DiffHunk[];
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function stripDiffPrefix(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === '/dev/null') return '';
  return trimmed.replace(/^[ab]\//, '');
}

function buildSplitRows(lines: DiffLine[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.kind === 'context') {
      rows.push({ left: line, right: line });
      i += 1;
      continue;
    }
    if (line.kind === 'meta') {
      rows.push({ left: line, right: null });
      i += 1;
      continue;
    }

    const dels: DiffLine[] = [];
    while (i < lines.length && lines[i].kind === 'del') {
      dels.push(lines[i]);
      i += 1;
    }
    const adds: DiffLine[] = [];
    while (i < lines.length && lines[i].kind === 'add') {
      adds.push(lines[i]);
      i += 1;
    }

    const pairCount = Math.max(dels.length, adds.length);
    for (let k = 0; k < pairCount; k += 1) {
      rows.push({ left: dels[k] ?? null, right: adds[k] ?? null });
    }
  }

  return rows;
}

function finalizeHunk(hunk: DiffHunk | null): void {
  if (!hunk) return;
  hunk.splitRows = buildSplitRows(hunk.lines);
}

/**
 * 将 git unified diff 解析为文件、hunk、逐行统一视图与对齐并排（Split）行。
 */
export function parseUnifiedDiff(patch: string): ParsedDiffFile[] {
  if (!patch || !patch.trim()) return [];

  const rawLines = patch.replace(/\r\n/g, '\n').split('\n');
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  const files: ParsedDiffFile[] = [];
  let currentFile: ParsedDiffFile | null = null;
  let currentHunk: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  const ensureFile = (): ParsedDiffFile => {
    if (!currentFile) {
      currentFile = {
        headerLines: [],
        oldPath: '',
        newPath: '',
        isBinary: false,
        hunks: [],
      };
      files.push(currentFile);
    }
    return currentFile;
  };

  for (const raw of rawLines) {
    if (raw.startsWith('diff --git ')) {
      finalizeHunk(currentHunk);
      currentHunk = null;
      const parts = raw.slice('diff --git '.length).split(' ');
      currentFile = {
        headerLines: [raw],
        oldPath: stripDiffPrefix(parts[0] || ''),
        newPath: stripDiffPrefix(parts[1] || ''),
        isBinary: false,
        hunks: [],
      };
      files.push(currentFile);
      continue;
    }

    const hunkMatch = HUNK_HEADER_RE.exec(raw);
    if (hunkMatch) {
      finalizeHunk(currentHunk);
      const file = ensureFile();
      const oldStart = Number(hunkMatch[1]);
      const oldCount = hunkMatch[2] === undefined ? 1 : Number(hunkMatch[2]);
      const newStart = Number(hunkMatch[3]);
      const newCount = hunkMatch[4] === undefined ? 1 : Number(hunkMatch[4]);
      oldLine = oldStart;
      newLine = newStart;
      currentHunk = {
        header: raw,
        oldStart,
        oldCount,
        newStart,
        newCount,
        lines: [],
        splitRows: [],
      };
      file.hunks.push(currentHunk);
      continue;
    }

    if (!currentHunk) {
      const file = ensureFile();
      file.headerLines.push(raw);
      if (raw.startsWith('--- ')) {
        file.oldPath = stripDiffPrefix(raw.slice(4));
      } else if (raw.startsWith('+++ ')) {
        file.newPath = stripDiffPrefix(raw.slice(4));
      } else if (raw.startsWith('Binary files ') || raw === 'GIT binary patch') {
        file.isBinary = true;
      }
      continue;
    }

    if (raw.startsWith('+')) {
      currentHunk.lines.push({
        kind: 'add',
        oldLine: null,
        newLine: newLine++,
        text: raw.slice(1),
      });
    } else if (raw.startsWith('-')) {
      currentHunk.lines.push({
        kind: 'del',
        oldLine: oldLine++,
        newLine: null,
        text: raw.slice(1),
      });
    } else if (raw.startsWith('\\')) {
      currentHunk.lines.push({
        kind: 'meta',
        oldLine: null,
        newLine: null,
        text: raw,
      });
    } else {
      currentHunk.lines.push({
        kind: 'context',
        oldLine: oldLine++,
        newLine: newLine++,
        text: raw.startsWith(' ') ? raw.slice(1) : raw,
      });
    }
  }

  finalizeHunk(currentHunk);
  return files;
}
