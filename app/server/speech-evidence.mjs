import { z } from 'zod';

export const Evidence = z.object({
  id: z.string().min(1).max(50),
  category: z.enum(['pace', 'pause', 'filler', 'repetition', 'volume', 'delivery', 'emotion', 'language']),
  source: z.enum(['asr_timing', 'asr_text', 'silero_vad', 'pcm_rms', 'audio_model']),
  kind: z.enum(['measurement', 'candidate']),
  beginMs: z.number().min(0).nullable(), endMs: z.number().min(0).nullable(),
  text: z.string().min(1).max(800), value: z.number().finite().nullable().default(null),
  unit: z.string().max(40).default(''),
});
const Component = z.object({
  status: z.enum(['ok', 'partial', 'pending', 'failed', 'unconfigured']), model: z.string().max(100),
  message: z.string().max(300).default(''),
});
export const Analysis = z.object({
  version: z.literal(1), status: z.enum(['ready', 'partial']),
  components: z.object({ vad: Component, metrics: Component, audioModel: Component }),
  evidence: z.array(Evidence).max(240),
  speechRanges: z.array(z.object({ beginMs: z.number().min(0), endMs: z.number().min(0) })).max(400).default([]),
  language: z.object({ status: z.literal('unconfirmed'), note: z.string().max(300) }),
  notes: z.array(z.string().max(300)).max(12),
});
export const SpeechFeedback = z.object({
  evidenceIds: z.array(z.string().min(1).max(50)).min(1).max(3),
  observation: z.string().min(1).max(1000), action: z.string().min(1).max(1000),
  check: z.string().min(1).max(1000),
});

export function checkEvidenceBounds(analysis, durationMs) {
  let previousEnd = 0;
  for (const range of analysis.speechRanges || []) {
    if (range.beginMs < previousEnd || range.beginMs >= range.endMs || range.endMs > durationMs) throw new Error('说话区间无效。');
    previousEnd = range.endMs;
  }
  const ids = new Set();
  for (const e of analysis.evidence) {
    if (ids.has(e.id) || (e.beginMs === null) !== (e.endMs === null) ||
      (e.beginMs !== null && (e.beginMs >= e.endMs || e.endMs > durationMs))) {
      throw new Error('声音依据的编号或时间范围无效，请重新分析录音。');
    }
    ids.add(e.id);
  }
  return analysis;
}
