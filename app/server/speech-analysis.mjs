import { detectSpeech, VAD_MODEL } from './vad.mjs';
import { describeAudio, AUDIO_MODEL, audioModelEnabled } from './audio-model.mjs';
import { Analysis, checkEvidenceBounds } from './speech-evidence.mjs';

const round = (n, digits = 1) => Number(n.toFixed(digits));
const clean = (t) => t.replace(/[\p{P}\p{Z}\s]/gu, '');
const characters = (t) => (t.match(/\p{Script=Han}|[A-Za-z0-9]+/gu) || []).length;
const validRange = (w, d) => Number.isFinite(w.beginMs) && Number.isFinite(w.endMs) && w.beginMs >= 0 && w.endMs > w.beginMs && w.endMs <= d;
const evidence = (id, category, source, kind, beginMs, endMs, text, value = null, unit = '') =>
  ({ id, category, source, kind, beginMs, endMs, text, value, unit });

export function languageHabits(asr, durationMs) {
  const allWords = asr.words || [];
  const words = allWords.filter((w) => validRange(w, durationMs));
  const output = [];
  let group = [];
  function flush() {
    if (!group.length) return;
    const begin = group[0].beginMs, end = group.at(-1).endMs;
    const text = group.map((w) => w.text + (w.punctuation || '')).join('');
    const count = characters(text);
    if (count && end > begin) {
      const pace = round(count * 60000 / (end - begin));
      output.push(evidence(`pace-${output.length + 1}`, 'pace', 'asr_timing', 'measurement', begin, end,
        `「${text.slice(0, 140)}」${count}个计数单位，${round((end - begin) / 1000, 2)}秒，约${pace}单位/分钟；按ASR字词时间计算，含组内停顿，不是流利度评分。`, pace, 'units/min'));
    }
    group = [];
  }
  for (const word of words) {
    if (group.length && (word.beginMs - group.at(-1).endMs >= 600 || word.endMs - group[0].beginMs > 8000)) flush();
    group.push(word);
    if (/[，,。！？!?；;]/u.test((word.punctuation || '') + word.text)) flush();
  }
  flush();

  // Text candidates only: words such as “就是/然后/对吧” can carry real meaning.
  // Do not remove them, declare them errors or invent times by proportionally
  // mapping characters. Missing alignment remains null.
  const raw = asr.rawText || '';
  const joined = allWords.map((w) => w.text + (w.punctuation || '')).join('');
  const matchOffsets = (begin, end) => {
    if (joined !== raw) return [null, null];
    let offset = 0;
    const selected = [];
    for (const w of allWords) {
      const next = offset + w.text.length + (w.punctuation || '').length;
      if (next > begin && offset < end) selected.push(w);
      offset = next;
    }
    if (!selected.length || selected.some((w) => !validRange(w, durationMs))) return [null, null];
    return [selected[0].beginMs, selected.at(-1).endMs];
  };
  for (const m of raw.matchAll(/嗯+|呃+|额+|那个|就是|然后|对吧|咋说呢|怎么说呢|就是说/gu)) {
    const [begin, end] = matchOffsets(m.index, m.index + m[0].length);
    output.push(evidence(`habit-${output.length + 1}`, 'filler', 'asr_text', 'candidate', begin, end,
      `候选词「${m[0]}」，原转写第${m.index + 1}个字符附近；可能有实际含义或属于方言用法，须结合上下文和回听确认，不能直接计为错误。`, 1, 'occurrence'));
    if (output.length >= 160) break;
  }
  for (const m of raw.matchAll(/([\p{Script=Han}]{1,6})(?:[，,、\s]*\1)+/gu)) {
    const [begin, end] = matchOffsets(m.index, m.index + m[0].length);
    output.push(evidence(`repeat-${output.length + 1}`, 'repetition', 'asr_text', 'candidate', begin, end,
      `连续重复候选「${m[0].slice(0, 100)}」；可能是强调、修正或转写错误，需回听确认。`));
    if (output.length >= 180) break;
  }
  return output.slice(0, 180);
}

export function pcmMetrics(audio, ranges = []) {
  const durationMs = audio.length / 32;
  const output = [];
  // dBFS is a recording level, not calibrated sound pressure or a measure of
  // how loudly a person speaks. Browser gain and distance also affect it.
  for (let offset = 0; offset < audio.length; offset += 32000) {
    const end = Math.min(audio.length, offset + 32000);
    let square = 0, clipped = 0;
    for (let n = offset; n < end; n += 2) {
      const v = audio.readInt16LE(n) / 32768;
      square += v * v; if (Math.abs(v) >= 0.999) clipped++;
    }
    const db = round(20 * Math.log10(Math.max(Math.sqrt(square / ((end - offset) / 2)), 1e-6)));
    const startMs = offset / 32, endMs = end / 32;
    if (ranges.some((r) => r.beginMs < endMs && r.endMs > startMs)) {
      output.push(evidence(`volume-${output.length + 1}`, 'volume', 'pcm_rms', 'measurement', startMs, endMs,
        `录音电平${db} dBFS${clipped ? `，接近削波的样本${clipped}个` : ''}；仅供同段比较，受麦克风、距离和自动增益影响，不等于真实声压或用户说话音量。`, db, 'dBFS'));
    }
  }
  // Bound long recordings while keeping windows spread over the entire clip.
  const step = Math.max(1, Math.ceil(output.length / 30));
  return output.filter((_, i) => i % step === 0).slice(0, 30);
}

export function pauseEvidence(ranges, durationMs) {
  const output = [];
  if (!ranges.length) return output;
  const gaps = [{ beginMs: 0, endMs: ranges[0].beginMs, label: '开头' },
    ...ranges.slice(1).map((r, i) => ({ beginMs: ranges[i].endMs, endMs: r.beginMs, label: '语音段之间' })),
    { beginMs: ranges.at(-1).endMs, endMs: durationMs, label: '结尾' }];
  for (const gap of gaps) {
    if (gap.endMs - gap.beginMs < 500) continue;
    output.push(evidence(`pause-${output.length + 1}`, 'pause', 'silero_vad', 'measurement', gap.beginMs, gap.endMs,
      `${gap.label}，VAD未检测到语音${round((gap.endMs - gap.beginMs) / 1000, 2)}秒；可能包含呼吸或背景声。尚不能区分组织节奏、思考或卡住。`, round(gap.endMs - gap.beginMs), 'ms'));
  }
  return output.slice(0, 20);
}

// This starts in parallel with ASR. Every optional component resolves to an
// explicit status, so an audio-model failure cannot discard a good transcript.
export async function inspectAudio({ audio, apiKey, signal }, { vad = detectSpeech, describe = describeAudio, enabled = audioModelEnabled(), onLocal } = {}) {
  const vadPending = Promise.resolve().then(() => vad(audio, { signal })).then((value) => ({ status: 'fulfilled', value }), (reason) => ({ status: 'rejected', reason }));
  const modelPending = Promise.resolve().then(() => enabled && apiKey ? describe({ audio, apiKey, signal }) : null)
    .then((value) => ({ status: 'fulfilled', value }), (reason) => ({ status: 'rejected', reason }));
  const vadResult = await vadPending;
  if (onLocal) {
    const ranges = vadResult.status === 'fulfilled' ? vadResult.value : [];
    onLocal({ ranges, components: {
      vad: { status: vadResult.status === 'fulfilled' ? 'ok' : 'failed', model: VAD_MODEL, message: vadResult.status === 'fulfilled' ? `检测到${ranges.length}段语音；不判断停顿意图。` : '停顿检测失败，未使用停顿结论。' },
      metrics: { status: 'ok', model: 'pcm-rms-and-asr-rules-v1', message: '局部统计已完成，声音观察稍后补回。' },
      audioModel: { status: enabled && apiKey ? 'pending' : 'unconfigured', model: AUDIO_MODEL, message: enabled && apiKey ? '音频理解进行中；可先核对文字并提交。' : '音频理解未启用。' },
    }, evidence: [...pauseEvidence(ranges, audio.length / 32), ...pcmMetrics(audio, ranges)] });
  }
  const modelResult = await modelPending;
  const ranges = vadResult.status === 'fulfilled' ? vadResult.value : [];
  return {
    ranges,
    components: {
      vad: { status: vadResult.status === 'fulfilled' ? 'ok' : 'failed', model: VAD_MODEL,
        message: vadResult.status === 'fulfilled' ? `检测到${ranges.length}段语音；不判断停顿意图。` : '停顿检测失败，未使用停顿结论。' },
      metrics: { status: 'ok', model: 'pcm-rms-and-asr-rules-v1', message: '局部统计与候选词规则，不是表达评分。' },
      audioModel: { status: modelResult.status === 'rejected' ? 'failed' : modelResult.value === null ? 'unconfigured' : 'ok', model: AUDIO_MODEL,
        message: modelResult.status === 'rejected' ? modelResult.reason.message : modelResult.value === null ? '音频理解未启用或缺少密钥，本轮没有语调和情绪观察。' : '已分析实际音频，返回内容仍是待核对的模型观察。' },
    },
    evidence: [...pauseEvidence(ranges, audio.length / 32), ...pcmMetrics(audio, ranges),
      ...(modelResult.status === 'fulfilled' && modelResult.value ? modelResult.value : [])],
  };
}

export function combineSpeechAnalysis(audio, asr, inspected) {
  const durationMs = audio.length / 32;
  const analysis = {
    version: 1, status: Object.values(inspected.components).every((c) => c.status === 'ok') ? 'ready' : 'partial',
    components: inspected.components,
    speechRanges: inspected.ranges,
    evidence: [...languageHabits(asr, durationMs), ...inspected.evidence].slice(0, 240),
    language: { status: 'unconfirmed', note: '尚未由用户确认语言背景；方言与口音不作为错误或扣分项。' },
    notes: ['统计依据原始转写，错字或漏掉语气词会影响候选结果；修改文字不会重新对齐音频。',
      '语速按标点、600ms间隔或最多8秒分组；汉字逐字计数，连续英文或数字记一个单位，不用整段平均判断快慢。',
      '音频模型观察定位到最多15秒的回听片段，不是精确字词对齐；情绪候选不是用户真实心理。',
      ...(!rangesAvailable(inspected) ? ['未检测到可用语音段，未输出音量窗口；不能据此认定用户没有说话。'] : [])],
  };
  return checkEvidenceBounds(Analysis.parse(analysis), durationMs);
}
const rangesAvailable = (inspected) => inspected.ranges.length > 0;
