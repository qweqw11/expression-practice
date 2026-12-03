export const REVIEW_STORAGE = 'expression-practice.reviews.v1';
export const SESSION_REVIEW_STORAGE = 'expression-practice.session-reviews.v1';
export const MAX_FILE_BYTES = 100 * 1024 * 1024;
export const MAX_FILE_MS = 30 * 60 * 1000;
export const CHUNK_MS = 120000;
export const MAX_ANSWER_MS = 180000;
export const MAX_SESSION_CHARS = 100000;
export const MAX_SESSION_SPEECH = 80;

export function chunkWindows(durationMs) {
  if (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > MAX_FILE_MS) throw new Error('录音须在 30 分钟以内。');
  const parts = [];
  for (let beginMs = 0; beginMs < durationMs; beginMs += CHUNK_MS) parts.push({ beginMs, endMs: Math.min(durationMs, beginMs + CHUNK_MS) });
  return parts;
}

export function transcriptRows(result, window, chunkId) {
  const valid = (begin, end) => Number.isFinite(begin) && Number.isFinite(end) && begin >= 0 && end > begin && end <= window.endMs - window.beginMs;
  const segments = result.segments?.length ? result.segments : result.rawText?.trim() ? [{ text: result.rawText, words: result.words || [] }] : [];
  return segments.map((segment, index) => {
    const aligned = valid(segment.beginMs, segment.endMs);
    return { id: `${chunkId}-${index}`, speaker: 'unknown', text: segment.text, rawText: segment.text,
      beginMs: window.beginMs + (aligned ? segment.beginMs : 0),
      endMs: aligned ? window.beginMs + segment.endMs : window.endMs,
      timing: aligned ? 'asr' : 'window', chunkId,
      words: (segment.words || []).map((word) => ({ ...word,
        beginMs: valid(word.beginMs, word.endMs) ? word.beginMs + window.beginMs : null,
        endMs: valid(word.beginMs, word.endMs) ? word.endMs + window.beginMs : null,
      })),
    };
  });
}

export function selectAnswer(rows, selectedIds, durationMs) {
  const selected = rows.filter((row) => selectedIds.includes(row.id));
  if (!selected.length || selected.length !== new Set(selectedIds).size) throw new Error('请勾选这道题中你自己的回答。');
  if (selected.some((row) => row.speaker !== 'candidate' || !row.text.trim())) throw new Error('只可复盘已标为「我」且有文字的片段。');
  const indexes = selected.map((row) => rows.indexOf(row));
  if (indexes.at(-1) - indexes[0] + 1 !== indexes.length) throw new Error('请选中连续的一题回答，不要跨过面试官或未选片段。');
  const beginMs = selected[0].beginMs, endMs = selected.at(-1).endMs;
  if (!Number.isFinite(beginMs) || !Number.isFinite(endMs) || beginMs < 0 || endMs <= beginMs || endMs > durationMs || endMs - beginMs > MAX_ANSWER_MS) throw new Error('每次复盘连续的一题回答，时长最多 3 分钟。');
  if (selected.some((row) => row.beginMs < beginMs || row.endMs > endMs || row.endMs <= row.beginMs)
    || selected.some((row, index) => index > 0 && row.beginMs < selected[index - 1].endMs)) throw new Error('片段时间重叠或顺序无效，请先核对起止时间。');
  return { rows: selected, beginMs, endMs, rawText: selected.map((row) => row.rawText).join(''),
    answer: selected.map((row) => row.text).join('\n'),
    textEdited: selected.some((row) => row.text !== row.rawText),
    words: selected.flatMap((row) => row.words || []).filter((word) => Number.isFinite(word.beginMs) && Number.isFinite(word.endMs)
      && word.beginMs >= beginMs && word.endMs <= endMs && word.endMs > word.beginMs)
      .map((word) => ({ ...word, beginMs: word.beginMs - beginMs, endMs: word.endMs - beginMs })),
  };
}

export function precedingQuestion(rows, selectedIds) {
  const first = rows.findIndex((row) => selectedIds.includes(row.id));
  const questions = [];
  for (let i = first - 1; i >= 0 && rows[i].speaker === 'interviewer'; i--) questions.unshift(rows[i].text);
  return questions.join('');
}

// Persist a text snapshot only. Never serialize the file, PCM, credentials or URLs.
export function reviewSnapshot({ id, createdAt, fileName, durationMs, question, role, selection, report, analysis, analysisError }) {
  return { id, createdAt, fileName, durationMs, question, role,
    selection: { beginMs: selection.beginMs, endMs: selection.endMs, textEdited: selection.textEdited,
      rows: selection.rows.map(({ id, speaker, text, rawText, beginMs, endMs, timing }) => ({ id, speaker, text, rawText, beginMs, endMs, timing })) },
    report, ...(analysis ? { analysis } : {}), ...(analysisError ? { analysisError } : {}) };
}

export function clipWordsForRow(row) {
  return (row.words || [])
    .filter((word) => Number.isFinite(word.beginMs) && Number.isFinite(word.endMs)
      && word.beginMs >= row.beginMs && word.endMs <= row.endMs && word.endMs > word.beginMs)
    .map((word) => ({ ...word, beginMs: word.beginMs - row.beginMs, endMs: word.endMs - row.beginMs }));
}

export function normalizeSessionRows(rows, durationMs) {
  if (!Array.isArray(rows) || !rows.length) throw new Error('请先转写录音。');
  const active = rows.filter((row) => row.speaker !== 'ignore' || row.text.trim());
  if (!active.some((row) => row.speaker === 'candidate' && row.text.trim())) {
    throw new Error('请至少将一段你的回答标为「我」并保留文字。');
  }
  const empty = active.find((row) => !row.text.trim());
  if (empty) throw new Error('存在文字为空的片段，请补充文字或改为「不分析」。');
  if (active.length > 1000) throw new Error('转写片段超过 1000 条上限，请缩小转写范围。');
  const totalChars = active.reduce((sum, row) => sum + row.text.trim().length + (row.rawText || '').length, 0);
  if (totalChars > MAX_SESSION_CHARS) throw new Error('整场转写超过 100,000 字符上限，请缩小范围；未截断材料。');
  const clean = active.map(({ id, speaker, text, rawText, beginMs, endMs, timing }) => ({
    id, speaker, text: text.trim(), rawText: rawText || text.trim(), beginMs, endMs, timing,
  }));
  let previous = 0;
  for (const row of clean) {
    if (!Number.isFinite(row.beginMs) || !Number.isFinite(row.endMs) || row.endMs <= row.beginMs
      || row.endMs > durationMs || row.beginMs < previous) {
      throw new Error('转写片段时间或顺序无效，请重新转写或核对片段。');
    }
    previous = row.beginMs;
  }
  return clean;
}

export function buildSessionPayload({ task, resume = '', role = '', durationMs, rows, speech = [], ...extras }) {
  const cleanRows = normalizeSessionRows(rows, durationMs);
  const candidateIds = new Set(cleanRows.filter((row) => row.speaker === 'candidate').map((row) => row.id));
  const cleanSpeech = speech.filter((item) => candidateIds.has(item.rowId) && item.analysis).slice(0, MAX_SESSION_SPEECH);
  return { task, confirmed: true, resume: resume.slice(0, 20000), role: role.slice(0, 200), durationMs, rows: cleanRows, speech: cleanSpeech, ...extras };
}

export function sessionReviewSnapshot({ id, createdAt, fileName, durationMs, role, resume, rows, speech, overview, detailsByGroupId, practice }) {
  return {
    id, createdAt, fileName, durationMs, role, resume,
    rows: rows.map(({ id, speaker, text, rawText, beginMs, endMs, timing }) => ({ id, speaker, text, rawText, beginMs, endMs, timing })),
    ...(speech?.length ? { speech } : {}),
    overview,
    ...(detailsByGroupId && Object.keys(detailsByGroupId).length ? { detailsByGroupId } : {}),
    ...(practice ? { practice } : {}),
  };
}
