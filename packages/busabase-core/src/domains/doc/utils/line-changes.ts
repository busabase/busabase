/** Which lines of a text changed. Pure, so the server and the browser agree. */

export interface TextLine {
  kind: "same" | "removed" | "added";
  text: string;
}

/** A run of unchanged lines that is only counted. */
export interface FoldedLines {
  kind: "folded";
  count: number;
}

/** Comparing takes the product of both sides; past this the middle is shown as replaced. */
const MAX_COMPARISONS = 4_000_000;

const splitLines = (text: string): string[] => {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
};

const as = (kind: TextLine["kind"], lines: readonly string[]): TextLine[] =>
  lines.map((text) => ({ kind, text }));

/** The longest run of lines both sides share stays; the rest was removed or added. */
const compareMiddle = (before: readonly string[], after: readonly string[]): TextLine[] => {
  if (before.length * after.length > MAX_COMPARISONS) {
    return [...as("removed", before), ...as("added", after)];
  }
  const width = after.length + 1;
  const shared = new Uint32Array((before.length + 1) * width);
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      shared[i * width + j] =
        before[i] === after[j]
          ? shared[(i + 1) * width + j + 1] + 1
          : Math.max(shared[(i + 1) * width + j], shared[i * width + j + 1]);
    }
  }
  const lines: TextLine[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      lines.push({ kind: "same", text: before[i] });
      i++;
      j++;
    } else if (shared[(i + 1) * width + j] >= shared[i * width + j + 1]) {
      lines.push({ kind: "removed", text: before[i++] });
    } else {
      lines.push({ kind: "added", text: after[j++] });
    }
  }
  return [...lines, ...as("removed", before.slice(i)), ...as("added", after.slice(j))];
};

export const compareLines = (before: string, after: string): TextLine[] => {
  const old = splitLines(before);
  const next = splitLines(after);
  let start = 0;
  while (start < old.length && start < next.length && old[start] === next[start]) start++;
  let end = 0;
  while (
    end < old.length - start &&
    end < next.length - start &&
    old[old.length - 1 - end] === next[next.length - 1 - end]
  ) {
    end++;
  }
  return [
    ...as("same", old.slice(0, start)),
    ...compareMiddle(old.slice(start, old.length - end), next.slice(start, next.length - end)),
    ...as("same", end > 0 ? old.slice(-end) : []),
  ];
};

/** Keeps a few unchanged lines around each change, so it can be found in the text. */
export const foldUnchanged = (
  lines: readonly TextLine[],
  around = 2,
): (TextLine | FoldedLines)[] => {
  const kept = new Set<number>();
  lines.forEach(({ kind }, index) => {
    if (kind === "same") return;
    for (let near = index - around; near <= index + around; near++) kept.add(near);
  });
  const shown: (TextLine | FoldedLines)[] = [];
  lines.forEach((line, index) => {
    const last = shown.at(-1);
    if (kept.has(index)) shown.push(line);
    else if (last?.kind === "folded") last.count++;
    else shown.push({ kind: "folded", count: 1 });
  });
  return shown;
};
