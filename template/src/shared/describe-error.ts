const MAX_CAUSES = 5;

export function describeError(thrown: unknown): string {
  const lines: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = thrown;
  while (lines.length <= MAX_CAUSES) {
    const prefix = lines.length === 0 ? '' : 'Caused by: ';
    if (!(current instanceof Error)) {
      const isObject =
        (typeof current === 'object' && current !== null) || typeof current === 'function';
      lines.push(prefix + (isObject ? 'A non-Error object was thrown' : String(current)));
      break;
    }
    if (seen.has(current)) break;
    seen.add(current);
    lines.push(prefix + (current.stack ?? `${current.name}: ${current.message}`));
    if (current.cause === undefined) break;
    current = current.cause;
  }
  return lines.join('\n');
}
