import { z } from 'zod';
import { Analysis, checkEvidenceBounds } from './speech-evidence.mjs';
import { REVIEW_OVERVIEW_CONTEXT, REVIEW_DETAIL_CONTEXT, REVIEW_PRACTICE_CONTEXT } from './review-context.mjs';

const ID = z.string().min(1).max(80);
const Text = z.string().trim().min(1).max(1000);
const Status = z.enum(['clear', 'resolved_after_followup', 'unresolved', 'insufficient']);
const Row = z.object({ id: ID, speaker: z.enum(['candidate', 'interviewer', 'unknown', 'ignore']),
  text: z.string().trim().min(1).max(12000), rawText: z.string().max(12000),
  beginMs: z.number().min(0), endMs: z.number().positive(), timing: z.enum(['asr', 'window']) });
const Quote = z.object({ rowId: ID, quote: z.string().min(1).max(1000) });
const SoundRef = z.object({ rowId: ID, evidenceId: ID });
const EvidenceFields = { evidence: z.array(Quote).min(1).max(6), speechRefs: z.array(SoundRef).max(6).default([]) };
export const ReviewGroup = z.object({ id: ID, title: z.string().min(1).max(100), competency: z.string().min(1).max(100),
  rowIds: z.array(ID).min(1).max(1000), status: Status });
export const ReviewIssue = z.object({ id: ID, groupIds: z.array(ID).min(1).max(80), category: z.enum(['content', 'speech']),
  problem: Text, whyPriority: Text, target: Text, passCriteria: Text, ...EvidenceFields });
const BaseInput = z.object({ confirmed: z.literal(true), resume: z.string().max(20000).default(''), role: z.string().max(200).default(''),
  durationMs: z.number().positive().max(1800000), rows: z.array(Row).min(1).max(1000),
  // Each analysis belongs to one confirmed candidate clip, with clip-local times.
  speech: z.array(z.object({ rowId: ID, analysis: Analysis })).max(80).default([]) });
const OverviewInput = BaseInput.extend({ task: z.literal('overview') });
const DetailInput = BaseInput.extend({ task: z.literal('detail'), expanded: z.literal(true), selectedGroup: ReviewGroup });
const PracticeInput = BaseInput.extend({ task: z.literal('practice'), trainingRequested: z.literal(true),
  referenceRequested: z.boolean().default(false), groups: z.array(ReviewGroup).min(1).max(80), selectedIssue: ReviewIssue });
const Input = z.discriminatedUnion('task', [OverviewInput, DetailInput, PracticeInput]);
const OverviewOutput = z.object({ summary: z.string().min(1).max(400), groups: z.array(ReviewGroup).min(1).max(80),
  priorities: z.array(ReviewIssue).max(3), uncertainties: z.array(Text).max(20) });
const DetailOutput = z.object({ groupId: ID, initialAssessment: Text, finalAssessment: Text, finalStatus: Status,
  feedback: z.object({ category: z.enum(['content', 'speech']), problem: Text, suggestion: Text, ...EvidenceFields }).nullable() });
const PracticeOutput = z.object({ issueId: ID, question: z.string().trim().min(1).max(100), referenceAnswer: z.string().max(3000).nullable() });

function unique(values, label) {
  if (new Set(values).size !== values.length) throw new Error(`${label}重复，未使用本次复盘。`);
}

function checkGroup(group, input) {
  unique(group.rowIds, '题目片段编号');
  let lastIndex = -1;
  for (const id of group.rowIds) {
    const index = input.rows.findIndex((row) => row.id === id);
    const row = input.rows[index];
    if (!row || !['candidate', 'interviewer'].includes(row.speaker) || index <= lastIndex) throw new Error('问答分组引用无效或顺序错误。');
    lastIndex = index;
  }
  const rows = group.rowIds.map((id) => input.rows.find((row) => row.id === id));
  if (group.status !== 'insufficient' && (!rows.some((r) => r.speaker === 'candidate') || !rows.some((r) => r.speaker === 'interviewer'))) throw new Error('缺少双方问答，不能判断本题是否答好。');
  if (group.status === 'resolved_after_followup') {
    let phase = 0;
    for (const row of rows) {
      if (phase === 0 && row.speaker === 'candidate') phase = 1;
      else if (phase === 1 && row.speaker === 'interviewer') phase = 2;
      else if (phase === 2 && row.speaker === 'candidate') phase = 3;
    }
    if (phase < 3) throw new Error('没有本人追问后补充，不能标记缺口已补齐。');
  }
  return rows;
}

function checkedEvidence(feedback, input, allowedIds) {
  unique(feedback.evidence.map((q) => `${q.rowId}:${q.quote}`), '原话依据');
  const evidence = feedback.evidence.map((q) => {
    const row = input.rows.find((r) => r.id === q.rowId);
    if (!row || row.speaker !== 'candidate' || !allowedIds.has(row.id) || !row.text.includes(q.quote)) throw new Error('反馈引文不在对应题目的本人回答中。');
    return { ...q, beginMs: row.beginMs, endMs: row.endMs, timing: row.timing, locator: 'row' };
  });
  unique(feedback.speechRefs.map((r) => `${r.rowId}:${r.evidenceId}`), '声音依据');
  const soundEvidence = feedback.speechRefs.map((ref) => {
    const row = input.rows.find((r) => r.id === ref.rowId);
    const audio = input.speech.find((s) => s.rowId === ref.rowId);
    const e = audio?.analysis.evidence.find((item) => item.id === ref.evidenceId);
    if (!row || !allowedIds.has(row.id) || row.speaker !== 'candidate' || !e) throw new Error('反馈引用了其他题目或不存在的声音依据。');
    const component = { silero_vad: 'vad', pcm_rms: 'metrics', asr_text: 'metrics', asr_timing: 'metrics', audio_model: 'audioModel' }[e.source];
    if (!component || !['ok', 'partial'].includes(audio.analysis.components[component]?.status)) throw new Error('声音依据对应能力尚未完成，不能用于反馈。');
    return { ...ref, evidence: e, recordingBeginMs: e.beginMs === null ? null : row.beginMs + e.beginMs,
      recordingEndMs: e.endMs === null ? null : row.beginMs + e.endMs };
  });
  if (feedback.category === 'speech' && !soundEvidence.length) throw new Error('声音问题缺少实际音频依据。');
  return { ...feedback, evidence, soundEvidence };
}

function checkIssue(issue, groups, input) {
  unique(issue.groupIds, '问题所属题目编号');
  const allowedIds = new Set();
  for (const groupId of issue.groupIds) {
    const group = groups.find((g) => g.id === groupId);
    if (!group || group.status !== 'unresolved') throw new Error('优先问题必须来自仍有缺口的题目，不能重复列已补齐的问题。');
    group.rowIds.forEach((id) => allowedIds.add(id));
  }
  return checkedEvidence(issue, input, allowedIds);
}

export function validateSessionInput(value) {
  const input = Input.parse(value);
  unique(input.rows.map((r) => r.id), '转写片段编号');
  if (input.rows.reduce((sum, row) => sum + row.text.length + row.rawText.length, 0) > 100000) throw new Error('整场转写超过本轮上限，请缩小范围；未截断材料进行判断。');
  if (!input.rows.some((row) => row.speaker === 'candidate')) throw new Error('请先核对至少一段本人的回答。');
  let previous = 0;
  for (const row of input.rows) {
    if (row.endMs <= row.beginMs || row.endMs > input.durationMs || row.beginMs < previous) throw new Error('转写片段时间或顺序无效。');
    // Overlap is possible in ASR windows; do not treat it as a measured pause.
    previous = row.beginMs;
  }
  unique(input.speech.map((s) => s.rowId), '声音片段编号');
  for (const item of input.speech) {
    const row = input.rows.find((r) => r.id === item.rowId);
    if (!row || row.speaker !== 'candidate') throw new Error('声音分析只能绑定已确认的本人片段。');
    checkEvidenceBounds(item.analysis, row.endMs - row.beginMs);
  }
  if (input.task === 'detail') checkGroup(input.selectedGroup, input);
  if (input.task === 'practice') {
    unique(input.groups.map((g) => g.id), '题目编号');
    input.groups.forEach((g) => checkGroup(g, input));
    checkIssue(input.selectedIssue, input.groups, input);
  }
  return input;
}

export function validateSessionOutput(value, input) {
  if (input.task === 'overview') {
    const output = OverviewOutput.parse(value);
    unique(output.groups.map((g) => g.id), '题目编号');
    unique(output.priorities.map((p) => p.id), '问题编号');
    const included = output.groups.flatMap((g) => { checkGroup(g, input); return g.rowIds; });
    unique(included, '跨题片段编号');
    const expected = input.rows.filter((r) => ['candidate', 'interviewer'].includes(r.speaker)).map((r) => r.id);
    if (included.length !== expected.length || expected.some((id) => !included.includes(id))) throw new Error('题目目录遗漏了已核对的问答片段。');
    let last = -1;
    for (const group of output.groups) {
      const firstIndex = input.rows.findIndex((r) => r.id === group.rowIds[0]);
      if (firstIndex <= last) throw new Error('题目目录未按面试顺序排列。');
      last = input.rows.findIndex((r) => r.id === group.rowIds.at(-1));
    }
    output.priorities = output.priorities.map((p) => checkIssue(p, output.groups, input));
    return { ...output, defaultIssueId: output.priorities[0]?.id || null,
      choices: output.priorities.length ? ['练主要问题', '展开其他问题', '结束复盘'] : ['展开逐题详情', '结束复盘'] };
  }
  if (input.task === 'detail') {
    const output = DetailOutput.parse(value);
    if (output.groupId !== input.selectedGroup.id) throw new Error('逐题详情改变了所选题目。');
    checkGroup({ ...input.selectedGroup, status: output.finalStatus }, input);
    if (output.finalStatus !== 'unresolved' && output.feedback) throw new Error('已讲清、已补齐或证据不足时，不能同时断言仍有缺口。');
    if (output.finalStatus === 'unresolved' && !output.feedback) throw new Error('未解决的问题缺少本人回答依据。');
    if (output.feedback) output.feedback = checkedEvidence(output.feedback, input, new Set(input.selectedGroup.rowIds));
    return output;
  }
  const output = PracticeOutput.parse(value);
  if (output.issueId !== input.selectedIssue.id) throw new Error('练习改变了用户选中的问题。');
  const count = [...output.question.replace(/[\p{P}\p{Z}\s]/gu, '')].length;
  if (count > 30) throw new Error('练习题超过30字，请重新生成短题。');
  const normalize = (text) => text.replace(/[\p{P}\p{Z}\s]/gu, '');
  if (input.rows.some((row) => row.speaker === 'interviewer' && normalize(row.text) === normalize(output.question))) throw new Error('练习重复了原题，请生成同考点的新题。');
  if (!input.referenceRequested && output.referenceAnswer !== null) throw new Error('用户未请求参考表达，不应提前生成。');
  return { ...output, target: input.selectedIssue.target, passCriteria: input.selectedIssue.passCriteria,
    choices: ['继续练这个问题', '查看其他问题', '结束复盘'] };
}

export function prepareSessionReview(value) {
  const input = validateSessionInput(value);
  const contexts = { overview: REVIEW_OVERVIEW_CONTEXT, detail: REVIEW_DETAIL_CONTEXT, practice: REVIEW_PRACTICE_CONTEXT };
  return { input, system: contexts[input.task], maxTokens: input.task === 'overview' ? 8000 : input.task === 'detail' ? 2500 : 1500,
    validate: (output) => validateSessionOutput(output, input) };
}
