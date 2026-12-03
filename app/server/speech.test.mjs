import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { detectSpeech, speechIntervals } from './vad.mjs';
import { describeAudio, audioModelUrl, AUDIO_MODEL, audioClips, pcmWav } from './audio-model.mjs';
import { languageHabits, pauseEvidence, pcmMetrics, inspectAudio, combineSpeechAnalysis } from './speech-analysis.mjs';
import { createAppServer } from './index.mjs';
import { Input, validateOutput, runTurn } from './agent.mjs';

const pcm = Buffer.alloc(32000 * 3);
const transcript = { rawText: '嗯，我负责访谈。然后改了表单。', model: 'test-asr',
  words: [
    { text: '嗯', punctuation: '，', beginMs: 0, endMs: 200 },
    { text: '我负责访谈', punctuation: '。', beginMs: 200, endMs: 1200 },
    { text: '然后改了表单', punctuation: '。', beginMs: 2200, endMs: 3000 },
  ] };
const card = { basis: '我负责访谈和表单。', competency: '个人贡献', observe: '说明本人动作', passCriteria: '有具体动作', followupWhen: '只有团队行为' };
const input = { mode: 'api', background: card.basis, role: '产品经理', stage: 'answer',
  answer: transcript.rawText, question: '你做了什么？', target: '说明本人动作', questionCard: card };
const output = { message: '反馈', feedback: null, speechFeedback: null, nextStage: 'answer',
  question: '你怎么发现问题的？', target: '说明问题来源', questionCard: card };
const fakeInspect = (opts = {}) => inspectAudio({ audio: pcm, apiKey: 'test' }, {
  vad: async () => [{ beginMs: 0, endMs: 1200 }, { beginMs: 2200, endMs: 3000 }],
  describe: async () => [], ...opts,
});

async function fixture(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('Silero实际ONNX能处理静音，重复和并发调用不串递归状态', async () => {
  const results = await Promise.all([detectSpeech(pcm), detectSpeech(pcm)]);
  assert.deepEqual(results, [[], []]);
});

test('VAD滞回按连续静音切段，末尾不足最短语音不保留', () => {
  const frames = Array.from({ length: 40 }, (_, i) => ({ beginMs: i * 32, endMs: (i + 1) * 32,
    probability: i < 10 || i >= 27 ? 0.9 : 0.1 }));
  assert.deepEqual(speechIntervals(frames, 1280), [{ beginMs: 0, endMs: 320 }, { beginMs: 864, endMs: 1280 }]);
  assert.deepEqual(speechIntervals(frames.slice(0, 2), 64), []);
});

test('语速按意群变化，不以整段平均替代；口癖只标候选，无法对齐不造时间', () => {
  const items = languageHabits(transcript, 3000);
  const pace = items.filter((e) => e.category === 'pace');
  assert.deepEqual(pace.map((e) => [e.beginMs, e.endMs, e.value]), [[0, 200, 300], [200, 1200, 300], [2200, 3000, 450]]);
  assert.equal(items.filter((e) => e.category === 'filler').length, 2);
  assert.ok(items.filter((e) => e.category === 'filler').every((e) => e.kind === 'candidate'));
  const mismatch = languageHabits({ ...transcript, rawText: '嗯然后。' }, 3000);
  assert.ok(mismatch.filter((e) => e.category === 'filler').every((e) => e.beginMs === null && e.endMs === null));
  const missing = languageHabits({ rawText: '我我我负责。', words: [] }, 3000);
  assert.equal(missing.filter((e) => e.category === 'pace').length, 0);
  assert.equal(missing.find((e) => e.category === 'repetition').beginMs, null);
});

test('停顿区分开头结尾与段间，电平是dBFS，不推断心理或声压', () => {
  const pauses = pauseEvidence([{ beginMs: 500, endMs: 1000 }, { beginMs: 2000, endMs: 2500 }], 3000);
  assert.deepEqual(pauses.map((p) => p.value), [500, 1000, 500]);
  assert.match(pauses[1].text, /尚不能区分/);
  const signal = Buffer.alloc(64000);
  for (let i = 0; i < signal.length; i += 2) signal.writeInt16LE(i < 32000 ? 8192 : 16384, i);
  const levels = pcmMetrics(signal, [{ beginMs: 0, endMs: 2000 }]);
  assert.deepEqual(levels.map((e) => e.value), [-12, -6]);
  assert.equal(levels[0].unit, 'dBFS');
});

test('Omni合同直传WAV片段，禁思考、不生成语音，位置由服务器补回且密钥不回传', async () => {
  let request;
  const mock = await fixture(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer contract-secret');
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    request = JSON.parse(Buffer.concat(chunks));
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ observations: [
      { clipId: 'C2', category: 'delivery', description: '第二片段句尾变轻，需回听确认。' },
    ] }) } }] }));
  });
  try {
    const audio = Buffer.alloc(32000 * 16);
    const result = await describeAudio({ audio, apiKey: 'contract-secret' }, { url: mock.url });
    assert.equal(request.model, AUDIO_MODEL);
    assert.equal(request.reasoning_effort, 'none');
    assert.deepEqual(request.modalities, ['text']);
    assert.equal(request.stream, false);
    const chunks = request.messages[0].content.filter((c) => c.type === 'input_audio');
    assert.equal(chunks.length, 2);
    const wav = Buffer.from(chunks[0].input_audio.data.split(',')[1], 'base64');
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.readUInt32LE(40), 480000);
    assert.deepEqual([result[0].beginMs, result[0].endMs], [15000, 16000]);
    assert.ok(!JSON.stringify(result).includes('contract-secret'));
    assert.equal(audioClips(audio).length, 2);
    assert.equal(pcmWav(audio).length, audio.length + 44);
  } finally { await mock.close(); }
  assert.throws(() => audioModelUrl({ DASHSCOPE_ASR_URL: 'wss://foreign.example/api-ws/v1/inference' }), /官方/);
});

test('音频理解拒绝伪造片段、截断输出和鉴权错误，失败消息不带服务端正文', async () => {
  for (const kind of ['fake', 'length', 'http']) {
    const mock = await fixture((_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (kind === 'http') { res.writeHead(403); res.end('contract-secret'); return; }
      res.end(JSON.stringify({ choices: [{ finish_reason: kind === 'length' ? 'length' : 'stop', message: { content: JSON.stringify({ observations: [
        { clipId: 'C99', category: 'emotion', description: '没有这一段' },
      ] }) } }] }));
    });
    try {
      await assert.rejects(describeAudio({ audio: pcm, apiKey: 'contract-secret' }, { url: mock.url }), (e) => !e.message.includes('contract-secret') && /未使用|失败|未完成/.test(e.message));
    } finally { await mock.close(); }
  }
});

test('音频理解超时与主动取消均中止请求，不返回半截观察', async () => {
  const mock = await fixture((_req, _res) => {});
  try {
    await assert.rejects(describeAudio({ audio: pcm, apiKey: 'test' }, { url: mock.url, timeoutMs: 35 }), /超时/);
    const cancellation = new AbortController();
    const pending = describeAudio({ audio: pcm, apiKey: 'test', signal: cancellation.signal }, { url: mock.url });
    cancellation.abort();
    await assert.rejects(pending, /取消/);
  } finally { mock.close(); }
});

test('可选音频模型失败仍保留停顿和统计，关闭时明确未启用', async () => {
  const inspected = await fakeInspect({ describe: async () => { throw new Error('音频理解超时，转写仍可使用。'); } });
  const analysis = combineSpeechAnalysis(pcm, transcript, inspected);
  assert.equal(analysis.status, 'partial');
  assert.equal(analysis.components.audioModel.status, 'failed');
  assert.ok(analysis.evidence.some((e) => e.category === 'pause'));
  assert.ok(!analysis.evidence.some((e) => e.category === 'emotion'));
  const disabled = await fakeInspect({ enabled: false });
  assert.equal(disabled.components.audioModel.status, 'unconfigured');
});

test('HTTP完整返回声音依据，音频模型失败不丢转写；来源和并发限制保持', async () => {
  let unblock, cancelled;
  const server = createAppServer({ configuredProvider: null, asrKey: 'server-only-secret',
    recognize: async () => ({ ...transcript, segments: [] }),
    inspect: async ({ signal }) => { cancelled = signal; await new Promise((resolve) => { unblock = resolve; }); return fakeInspect({ enabled: false }); },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = () => fetch(`${base}/api/asr`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ audio: pcm.toString('base64'), sampleRate: 16000 }) });
  try {
    const pending = request();
    while (!unblock) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal((await request()).status, 429);
    unblock();
    const response = await pending, result = await response.json();
    assert.equal(response.status, 200); assert.equal(result.rawText, transcript.rawText);
    assert.equal(result.analysis.components.audioModel.status, 'unconfigured');
    assert.equal(cancelled.aborted, true);
    assert.ok(!JSON.stringify(result).includes('server-only-secret'));
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('DeepSeek接收声音依据，服务端拦截无依据反馈和越界时间；文字改稿不改录音位置', async () => {
  const analysis = combineSpeechAnalysis(pcm, transcript, await fakeInspect());
  const current = { ...input, speech: { ...transcript, textEdited: true, durationMs: 3000, analysis } };
  const parsed = Input.parse(current);
  assert.deepEqual(parsed.speech.analysis, analysis);
  const feedback = { evidenceIds: ['pause-1'], observation: '这处停顿先回听判断是否影响理解。', action: '在同一处先说结论。', check: '下一轮能否说明依据。' };
  const result = validateOutput({ ...output, speechFeedback: feedback }, parsed);
  assert.equal(result.speechFeedback.evidence[0].beginMs, 1200);
  assert.equal(validateOutput({ ...output, speechFeedback: { ...feedback, action: '两个分点之间停顿不超过一秒，直接接下一点。' } }, parsed).speechFeedback, null);
  assert.throws(() => validateOutput({ ...output, speechFeedback: { ...feedback, evidenceIds: ['invented'] } }, parsed), /不存在/);
  assert.throws(() => validateOutput({ ...output, speechFeedback: feedback }, input), /没有可用声音依据/);
  assert.throws(() => Input.parse({ ...current, speech: { ...current.speech, durationMs: 2 } }), /声音依据/);

  let sent;
  const mock = await fixture(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    sent = JSON.parse(Buffer.concat(chunks));
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ ...output, speechFeedback: feedback }) } }] }));
  });
  try {
    const live = await runTurn(current, { baseUrl: mock.url, apiKey: 'contract', model: 'contract' });
    assert.equal(live.speechFeedback.evidence[0].source, 'silero_vad');
    assert.deepEqual(JSON.parse(sent.messages[1].content).speech.analysis, analysis);
    assert.match(sent.messages[0].content, /情绪只作听感候选/);
  } finally { await mock.close(); }
});
