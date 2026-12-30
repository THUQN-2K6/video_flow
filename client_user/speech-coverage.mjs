export function uncoveredSpeech(gaps, rows) {
  const covered = rows.filter(({ start, end }) => Number.isFinite(start) && Number.isFinite(end) && end > start)
    .sort((first, second) => first.start - second.start);
  const result = [];
  let next = 0;
  for (const gap of [...gaps].sort((first, second) => first.start - second.start)) {
    let start = gap.start;
    const end = gap.end;
    while (next < covered.length && covered[next].end <= start) next++;
    for (let index = next; index < covered.length && covered[index].start < end && start < end; index++) {
      const row = covered[index];
      if (row.start - start >= .15) result.push({ start, end: row.start });
      start = Math.max(start, row.end);
    }
    if (end - start >= .15) result.push({ start, end });
  }
  return result;
}
