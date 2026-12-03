import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkWindows, transcriptRows, selectAnswer, precedingQuestion, reviewSnapshot } from '../shared-review.js';
import { validateReviewInput, validateReviewOutput, runReview } from './review.mjs';
import { createAppServer } from './index.mjs';
import { transcribePcm } from './asr.mjs';
import { WebSocketServer } from 'ws';

const row = { id: 'r1', speaker: 'candidate', text: '我负责访谈。', rawText: '我负责访谈。', beginMs: 120500, endMs: 123000, timing: 'asr', words: [] };
const input = () => ({ confirmed: true, question: '你负责什么？', role: '产品实习', beginMs: 120500, endMs: 123000, rows: [{ ...row }], analysis: null });
const output = () => ({ assessment: 'clear', summary: '说清了负责访谈，尚未提供访谈对象。', contentFeedback: null, speechFeedback: null,
  referenceAnswer: null, practice: { action: '用一句话补充访谈对象。', check: '听者能否说出你访谈了谁。' } });
const analysis = () => ({ version: 1, status: 'partial', components: Object.fromEntries(['vad', 'metrics', 'audioModel'].map((key) => [key, { status: 'ok', model: 'contract', message: '' }])),
  evidence: [{ id: 'e1', category: 'pause', source: 'silero_vad', kind: 'measurement', beginMs: 0, endMs: 500, text: '500ms未检测到语音。', value: 500, unit: 'ms' }], speechRanges: [], language: { status: 'unconfirmed', note: '语言背景待确认。' }, notes: [] });

test('长录音分段完整覆盖，末段不截掉；超过30分钟拒绝', () => {
  const windows = chunkWindows(301234);
  assert.deepEqual(windows, [{ beginMs: 0, endMs: 120000 }, { beginMs: 120000, endMs: 240000 }, { beginMs: 240000, endMs: 301234 }]);
  assert.equal(chunkWindows(1800000).at(-1).endMs, 1800000);
  assert.throws(() => chunkWindows(1800001));
});

test('转写句词时间加分段偏移；缺失时间只标处理窗口，角色待核对', () => {
  const rows = transcriptRows({ segments: [{ text: '你好', beginMs: 500, endMs: 2000,
    words: [{ text: '你好', punctuation: '', beginMs: 500, endMs: 2000 }] }] }, { beginMs: 120000, endMs: 240000 }, 1);
  assert.equal(rows[0].beginMs, 120500); assert.equal(rows[0].words[0].endMs, 122000); assert.equal(rows[0].speaker, 'unknown');
  const fallback = transcriptRows({ rawText: '无对齐', words: [{ text: '无对齐', beginMs: null, endMs: null }] }, { beginMs: 240000, endMs: 250000 }, 2)[0];
  assert.equal(fallback.timing, 'window'); assert.equal(fallback.beginMs, 240000); assert.equal(fallback.endMs, 250000); assert.equal(fallback.words[0].beginMs, null);
});

test('复盘不允许混入面试官、跨过片段、超时、空文字或重叠时间', () => {
  const question = { ...row, id: 'q', text: '你负责什么？', speaker: 'interviewer', beginMs: 120000, endMs: 120500 };
  const second = { ...row, id: 'r2', beginMs: 124000, endMs: 126000 };
  const last = { ...row, id: 'r3', beginMs: 126000, endMs: 129000 };
  assert.throws(() => selectAnswer([question, row], ['q', 'r1'], 300000), /只可复盘/);
  assert.throws(() => selectAnswer([row, second, last], ['r1', 'r3'], 300000), /连续/);
  assert.throws(() => selectAnswer([{ ...row, endMs: 400000 }], ['r1'], 500000), /3 分钟/);
  assert.throws(() => selectAnswer([{ ...row, text: '' }], ['r1'], 300000), /有文字/);
  assert.throws(() => selectAnswer([row, { ...second, beginMs: row.endMs - 1 }], ['r1', 'r2'], 300000), /重叠/);
  assert.equal(precedingQuestion([question, row], ['r1']), question.text);
});

test('本人选择生成片段相对时间，修改稿不覆盖原始文字', () => {
  const picked = selectAnswer([{ ...row, text: '我负责用户访谈。', words: [{ text: '我', beginMs: 120500, endMs: 121000 }, { text: '越界', beginMs: 125000, endMs: 126000 }] }], ['r1'], 300000);
  assert.equal(picked.textEdited, true); assert.equal(picked.rawText, row.rawText);
  assert.equal(picked.words.length, 1); assert.equal(picked.words[0].beginMs, 0); assert.equal(picked.words[0].endMs, 500);
});

test('服务端拒绝未确认角色、外部声音时间和重复片段编号', () => {
  assert.throws(() => validateReviewInput({ ...input(), confirmed: false }));
  assert.throws(() => validateReviewInput({ ...input(), rows: [{ ...row, speaker: 'interviewer' }] }));
  const sound = analysis(); sound.evidence[0].endMs = 999999;
  assert.throws(() => validateReviewInput({ ...input(), analysis: sound }), /时间范围/);
  assert.throws(() => validateReviewInput({ ...input(), rows: [row, row] }));
});

test('反馈逐条核对本人引文，不接受面试官原话或杜撰声音依据', () => {
  assert.throws(() => validateReviewOutput({ ...output(), contentFeedback: { rowId: 'r1', quote: '你负责什么', problem: 'test', suggestion: 'test' } }, input()), /本人回答/);
  const feedback = { evidenceIds: ['unknown'], observation: 'test', action: 'test', check: 'test' };
  assert.throws(() => validateReviewOutput({ ...output(), speechFeedback: feedback }, input()), /没有声音依据/);
  assert.throws(() => validateReviewOutput({ ...output(), speechFeedback: feedback }, { ...input(), analysis: analysis() }), /不存在/);
  const result = validateReviewOutput({ ...output(), speechFeedback: { ...feedback, evidenceIds: ['e1'], action: '停顿控制在一秒以内' } }, { ...input(), analysis: analysis() });
  assert.equal(result.speechFeedback, null);
});

test('复盘快照与导出只保留所选文字和反馈，排除音频、背景和密钥', () => {
  const record = reviewSnapshot({ id: 'test', createdAt: new Date().toISOString(), fileName: '合成.wav', durationMs: 300000,
    selection: { ...selectAnswer([row], ['r1'], 300000), audio: 'private-bytes' }, question: '', role: '', report: output(),
    apiKey: 'private-key', bytes: 'private-bytes', audioUrl: 'blob:private-url', background: 'private-background' });
  const serialized = JSON.stringify(record);
  for (const excluded of ['private-bytes', 'private-key', 'blob:private-url', 'private-background', 'words']) assert.ok(!serialized.includes(excluded));
  assert.equal(record.selection.rows[0].rawText, row.rawText);
});

test('已讲清不能同时列内容缺陷，有问题必须给实际依据', () => {
  assert.throws(() => validateReviewOutput({ ...output(), contentFeedback: { rowId: 'r1', quote: row.text, problem: '额外索要指标', suggestion: '再补数字' } }, input()), /不一致/);
  assert.throws(() => validateReviewOutput({ ...output(), assessment: 'gap' }, input()), /没有有效依据/);
});

test('复盘模型只发送确认片段、使用单独提示词并验证结构；截断和取消不产出反馈', async () => {
  const provider = { baseUrl: 'https://api.deepseek.com', model: 'contract-model', apiKey: 'private-key' };
  let sent;
  const report = await runReview(input(), provider, { request: async (url, init) => {
    assert.equal(url, 'https://api.deepseek.com/chat/completions'); sent = JSON.parse(init.body);
    assert.equal(init.headers.Authorization, 'Bearer private-key');
    return Response.json({ choices: [{ message: { content: JSON.stringify(output()) } }] });
  } });
  assert.equal(report.assessment, 'clear'); assert.equal(sent.messages[0].role, 'system'); assert.ok(sent.messages[0].content.includes('不是模拟面试'));
  assert.ok(!sent.messages[1].content.includes('private-key'));
  await assert.rejects(runReview(input(), provider, { request: async () => Response.json({ choices: [{ finish_reason: 'length' }] }) }), /截断/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(runReview(input(), provider, { signal: controller.signal, request: async (_url, init) => { init.signal.throwIfAborted(); } }), /取消/);
});

test('复盘HTTP入口隔离来源与大小，服务端密钥不返回；断连取消上游', async () => {
  let cancelled;
  const server = createAppServer({ configuredProvider: { baseUrl: 'https://api.deepseek.com', model: 'contract', apiKey: 'server-private' }, asrKey: '',
    review: async (value, provider, { signal }) => {
      assert.equal(provider.apiKey, 'server-private'); validateReviewInput(value);
      if (value.question === 'wait') { cancelled = signal; await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true })); return output(); }
      return output();
    } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/review`;
  const headers = { 'Content-Type': 'application/json' };
  try {
    assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, Origin: 'https://outside.example' }, body: '{}' })).status, 403);
    assert.equal((await fetch(url, { method: 'POST', headers, body: 'malformed' })).status, 400);
    assert.equal((await fetch(url, { method: 'POST', headers, body: JSON.stringify({ padding: 'x'.repeat(1024 * 1024) }) })).status, 413);
    const result = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ input: input() }) });
    assert.equal(result.status, 200); assert.ok(!(await result.text()).includes('server-private'));
    const controller = new AbortController();
    const pending = fetch(url, { method: 'POST', headers, body: JSON.stringify({ input: { ...input(), question: 'wait' } }), signal: controller.signal }).catch(() => {});
    for (let n = 0; n < 50 && !cancelled; n++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(cancelled); controller.abort(); await pending;
    for (let n = 0; n < 50 && !cancelled.aborted; n++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(cancelled.aborted, true);
  } finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
});

test('整段录音未识别窗口允许留空；陪练原有无语音错误保持', async () => {
  const upstream = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((resolve) => upstream.once('listening', resolve));
  upstream.on('connection', (ws) => ws.on('message', (bytes, binary) => {
    if (binary) return;
    const event = JSON.parse(bytes);
    ws.send(JSON.stringify({ header: { event: event.header.action === 'run-task' ? 'task-started' : 'task-finished', task_id: event.header.task_id } }));
  }));
  const options = { url: `ws://127.0.0.1:${upstream.address().port}`, frameIntervalMs: 1 };
  try {
    assert.equal((await transcribePcm({ audio: Buffer.alloc(3200), apiKey: 'contract', allowEmpty: true }, options)).rawText, '');
    await assert.rejects(transcribePcm({ audio: Buffer.alloc(3200), apiKey: 'contract' }, options), /没有识别到文字/);
  } finally { for (const ws of upstream.clients) ws.terminate(); await new Promise((resolve) => upstream.close(resolve)); }
});
