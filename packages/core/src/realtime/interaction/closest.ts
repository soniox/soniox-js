/**
 * The options closest to what Omnio said, for the message of a value that matches no option, so that a long list
 * (such as all countries) still tells Omnio the right spelling: "Slovenian" gives "Slovenia, Slovakia, …".
 *
 * @param labels - The options, as Omnio may fill them.
 * @param wanted - The value that matched no option.
 * @param count - How many to give.
 * @returns The closest options, closest first.
 * @internal
 */
export function closestOptions(labels: readonly string[], wanted: string, count = 5): string[] {
  const w = wanted.trim().toLowerCase();
  if (!w) return labels.slice(0, count);
  const scored = labels.map((label, index) => {
    const l = label.toLowerCase();
    const words = l.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    // The longest start that the value shares with the option or with one of its words.
    const prefix = Math.max(sharedStart(l, w), ...words.map((x) => sharedStart(x, w)));
    const distance = Math.min(editDistance(l, w), ...words.map((x) => editDistance(x, w)));
    return { label, index, score: distance - 2 * prefix + (l.includes(w) ? -w.length : 0) };
  });
  scored.sort((a, b) => a.score - b.score || a.index - b.index);
  return scored.slice(0, count).map((s) => s.label);
}

/**
 * The message for a value that matches no option: all options when they are few, else the closest ones.
 *
 * @internal
 */
export function noOptionMessage(field: string, wanted: string, labels: readonly string[]): string {
  const list = labels.filter((l) => l.trim() !== '');
  if (list.length <= 20) return `"${field}" has no option "${wanted}". Options: ${list.join(', ')}.`;
  return (
    `"${field}" has no option "${wanted}". Closest of its ${list.length} options: ` +
    `${closestOptions(list, wanted).join(', ')}. Fill in one of them as written, or ask the user.`
  );
}

/**
 * The one item whose words start with the words said, such as "Restaurant or cafe" for "restaurant", or "New York" for
 * "york"; none when no item or several items fit.
 *
 * @internal
 */
export function onlyWordMatch<T>(items: readonly T[], wanted: string, textOf: (item: T) => string): T | undefined {
  const words = wanted
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  if (words.length === 0) return undefined;
  const hits = items.filter((item) => {
    const own = textOf(item)
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u);
    return words.every((w) => own.some((x) => x.startsWith(w)));
  });
  return hits.length === 1 ? hits[0] : undefined;
}

/**
 * Gives spelled-out letters the case of the letters they replace: Omnio hears
 * "V" and "W", so "Novak" with "v" → "W" becomes "Nowak", not "NoWak". Mixed
 * case in `replacement` is deliberate, and is kept.
 *
 * @internal
 */
export function matchCase(found: string, replacement: string): string {
  const letters = replacement.replace(/[^\p{L}]/gu, '');
  const oneCase = letters === letters.toUpperCase() || letters === letters.toLowerCase();
  if (!letters || !oneCase) return replacement;
  const chars = [...replacement];
  const was = [...found];
  return chars
    .map((c, i) => {
      const ref = was[Math.min(i, was.length - 1)] ?? '';
      if (ref !== ref.toLowerCase()) return c.toUpperCase();
      if (ref !== ref.toUpperCase()) return c.toLowerCase();
      return c;
    })
    .join('');
}

/**
 * A text letter by letter, such as "N-o-w-a-k", so that Omnio can read back a spelling.
 *
 * @internal
 */
export function spell(value: string): string {
  return Array.from(value)
    .map((c) => (c === ' ' ? 'space' : c))
    .join('-');
}

function sharedStart(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

/**
 * The edit distance (Levenshtein) of two short texts, such as names or options.
 *
 * @internal
 */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        (prev[j] as number) + 1,
        (row[j - 1] as number) + 1,
        (prev[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    prev = row;
  }
  return prev[b.length] as number;
}
