// PDF drawing order is not reading order. Rebuild rows from coordinates and
// detect a repeated vertical gutter before choosing column-wise reading.
export function pdfReadingText(items, width) {
  const rows = [];
  for (const item of items.filter((i) => i.str?.trim() && i.transform).sort((a, b) => b.transform[5] - a.transform[5])) {
    const y = item.transform[5];
    const tolerance = Math.min(2, Math.max(0.5, Math.abs(item.height || item.transform[3] || 10) * 0.2));
    let row = rows.find((r) => Math.abs(r.y - y) <= tolerance);
    if (!row) { row = { y, items: [] }; rows.push(row); }
    row.items.push(item);
  }
  rows.sort((a, b) => b.y - a.y);
  rows.forEach((r) => r.items.sort((a, b) => a.transform[4] - b.transform[4]));
  const candidates = [];
  for (const row of rows) for (let i = 1; i < row.items.length; i++) {
    const left = row.items[i - 1], right = row.items[i];
    const from = left.transform[4] + (left.width || 0), to = right.transform[4];
    if (to - from > Math.max(24, width * 0.07) && from > width * 0.15 && to < width * 0.85) candidates.push((from + to) / 2);
  }
  let gutter = null, score = 0;
  for (const x of candidates) {
    const matched = rows.filter((r) => r.items.some((i) => i.transform[4] + (i.width || 0) < x - 10)
      && r.items.some((i) => i.transform[4] > x + 10)
      && !r.items.some((i) => i.transform[4] < x && i.transform[4] + (i.width || 0) > x)).length;
    if (matched > score) { gutter = x; score = matched; }
  }
  const columnMode = score >= Math.max(3, rows.length * 0.2);
  const line = (row) => row.items.map((i, index) => {
    if (!index) return i.str;
    const previous = row.items[index - 1];
    const gap = i.transform[4] - previous.transform[4] - (previous.width || 0);
    // Adjacent PDF fragments of a date or number must not acquire spaces.
    return (gap > Math.max(1, Math.abs(i.height || 10) * 0.15) ? ' ' : '') + i.str;
  }).join('');
  if (!columnMode) return { text: rows.map(line).join('\n'), columns: 1 };
  const output = [], block = [];
  function flush() {
    for (const side of [0, 1]) for (const row of block) {
      const selected = row.items.filter((i) => side === 0 ? i.transform[4] < gutter : i.transform[4] >= gutter);
      if (selected.length) output.push(line({ items: selected }));
    }
    block.length = 0;
  }
  for (const row of rows) {
    if (row.items.some((i) => i.transform[4] < gutter && i.transform[4] + (i.width || 0) > gutter)) { flush(); output.push(line(row)); }
    else block.push(row);
  }
  flush();
  return { text: output.join('\n'), columns: 2 };
}
