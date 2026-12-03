import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer } from 'ws';
import { ASR_MODEL, ASR_URL, localAsrUrl, decodeAudioInput, normalizeSentence, transcribePcm } from './asr.mjs';
import { createAppServer } from './index.mjs';
import { encodePcm16, pcmToWav } from '../src/audio.js';

const sample = { begin_time: 170, end_time: null, sentence_end: true, text: '嗯，我，我负责调研。',
  words: [{ begin_time: 170, end_time: 295, text: '嗯', punctuation: '，' },
    { begin_time: 503, end_time: 711, text: '我', punctuation: '，' },
    { begin_time: 800, end_time: 920, text: '我', punctuation: '' },
    { begin_time: 920, end_time: 1300, text: '负责调研', punctuation: '。' }] };

test('新版业务空间地址仅允许百炼北京官方域名，不接受其他密钥接收地址', () => {
  assert.equal(localAsrUrl({}), ASR_URL);
  const workspaceUrl = 'wss://llm-test.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference';
  assert.equal(localAsrUrl({ DASHSCOPE_ASR_URL: workspaceUrl }), workspaceUrl);
  for (const address of ['https://llm-test.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference',
    'wss://evil.example/api-ws/v1/inference', `${workspaceUrl}?key=unsafe`,
    'wss://llm-test.cn-beijing.maas.aliyuncs.com.evil.example/api-ws/v1/inference']) {
    assert.throws(() => localAsrUrl({ DASHSCOPE_ASR_URL: address }));
  }
});

async function fixture(onMessage) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((resolve) => server.once('listening', resolve));
  server.on('connection', (socket, request) => {
    let taskId;
    socket.on('message', (data, binary) => {
      const body = binary ? data : JSON.parse(data.toString());
      if (!binary && body.header.action === 'run-task') taskId = body.header.task_id;
      const emit = (event, payload = {}, header = {}) => socket.send(JSON.stringify({ header: { task_id: taskId, event, ...header }, payload }));
      onMessage({ body, binary, socket, emit, request });
    });
  });
  return { url: `ws://127.0.0.1:${server.address().port}`, close: async () => {
    for (const socket of server.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  } };
}

test('浏览器 PCM 编码为小端16位；无效、超长和错误采样率音频在调用前被拒绝', () => {
  assert.deepEqual([...encodePcm16(new Float32Array([-1, 0, 1]))], [0, 128, 0, 0, 255, 127]);
  const audio = Buffer.alloc(3200);
  assert.equal(decodeAudioInput({ sampleRate: 16000, audio: audio.toString('base64') }).durationMs, 100);
  for (const invalid of [{ sampleRate: 8000, audio: 'AAAA' }, { sampleRate: 16000, audio: '?' },
    { sampleRate: 16000, audio: 'AA==' }, { sampleRate: 16000, audio: '' },
    { sampleRate: 16000, audio: Buffer.alloc(5760002).toString('base64') }]) {
    assert.throws(() => decodeAudioInput(invalid));
  }
});

test('时间使用接口绝对毫秒值，缺失时间保持为空，不按汉字平分词时间', () => {
  const result = normalizeSentence(sample);
  assert.equal(result.endMs, null);
  assert.deepEqual(result.words[3], { text: '负责调研', punctuation: '。', beginMs: 920, endMs: 1300 });
  assert.equal(normalizeSentence({ text: '测试', words: [{ text: '测试' }] }).words[0].beginMs, null);
});

test('回放WAV头包含实际采样率、声道和数据长度，便于浏览器准确跳转', async () => {
  const bytes = encodePcm16(new Float32Array(16000));
  const wav = new DataView(await pcmToWav(bytes).arrayBuffer());
  assert.equal(wav.getUint16(22, true), 1);
  assert.equal(wav.getUint32(24, true), 16000);
  assert.equal(wav.getUint32(40, true), 32000);
  assert.equal(wav.byteLength, 32044);
});

test('识别协议等待任务启动，发送原始PCM，合并最终结果并保留语气词和重复', async () => {
  const actions = [];
  const frames = [];
  const audio = Buffer.alloc(6400, 3);
  const stub = await fixture(({ body, binary, emit, request }) => {
    assert.equal(request.headers.authorization, 'Bearer contract-test-key');
    if (binary) { frames.push(body); return; }
    actions.push(body.header.action);
    if (body.header.action === 'run-task') {
      assert.equal(frames.length, 0);
      assert.equal(body.payload.model, ASR_MODEL);
      assert.equal(body.payload.parameters.disfluency_removal_enabled, false);
      assert.equal(body.payload.parameters.format, 'pcm');
      emit('task-started');
      emit('result-generated', { output: { sentence: { ...sample, sentence_end: false, text: '未定稿' } } });
    } else {
      assert.deepEqual(Buffer.concat(frames), audio);
      emit('result-generated', { output: { sentence: sample } });
      emit('result-generated', { output: { sentence: sample } });
      emit('task-finished');
    }
  });
  try {
    const result = await transcribePcm({ audio, apiKey: 'contract-test-key' }, { url: stub.url, frameIntervalMs: 0 });
    assert.deepEqual(actions, ['run-task', 'finish-task']);
    assert.equal(result.rawText, sample.text);
    assert.equal(result.segments.length, 1);
    assert.equal(result.words.length, 4);
    assert.equal(result.confidence, null);
    assert.ok(!JSON.stringify(result).includes('contract-test-key'));
  } finally { await stub.close(); }
});

test('服务任务失败和无语音时明确报错，不以固定转写冒充结果', async () => {
  for (const failure of [true, false]) {
    const stub = await fixture(({ body, binary, emit }) => {
      if (binary) return;
      if (body.header.action === 'run-task') emit('task-started');
      else if (failure) emit('task-failed', {}, { error_code: 'InvalidApiKey', error_message: 'do-not-echo-private-key' });
      else emit('task-finished');
    });
    try {
      await assert.rejects(transcribePcm({ audio: Buffer.alloc(32), apiKey: 'private-key' }, { url: stub.url, frameIntervalMs: 0 }),
        (error) => failure ? /拒绝/.test(error.message) && !error.message.includes('private-key') : /没有识别到文字/.test(error.message));
    } finally { await stub.close(); }
  }
});

test('超时与取消会关闭识别，不返回半截文字', async () => {
  const stub = await fixture(() => {});
  try {
    await assert.rejects(transcribePcm({ audio: Buffer.alloc(32), apiKey: 'test' }, { url: stub.url, timeoutMs: 40 }), /超时/);
    const controller = new AbortController();
    const request = transcribePcm({ audio: Buffer.alloc(32), apiKey: 'test', signal: controller.signal }, { url: stub.url });
    controller.abort();
    await assert.rejects(request, /取消/);
  } finally { await stub.close(); }
});

test('HTTP接口检查配置和来源；密钥不出现在健康响应或转写结果中', async () => {
  let received;
  const server = createAppServer({ configuredProvider: null, asrKey: 'server-only-test-key', inspect: async () => { throw new Error('test unavailable'); }, recognize: async (input) => {
    received = input;
    return { rawText: sample.text, model: ASR_MODEL, words: [], segments: [], confidence: null };
  } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const body = { sampleRate: 16000, audio: Buffer.alloc(32).toString('base64') };
  try {
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.asrConfigured, true);
    assert.ok(!JSON.stringify(health).includes('server-only-test-key'));
    const response = await fetch(`${base}/api/asr`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(response.status, 200);
    assert.equal(received.apiKey, 'server-only-test-key');
    assert.deepEqual(received.audio, Buffer.alloc(32));
    assert.ok(!(await response.text()).includes('server-only-test-key'));
    const denied = await fetch(`${base}/api/asr`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://untrusted.example' }, body: JSON.stringify(body) });
    assert.equal(denied.status, 403);
  } finally { await new Promise((resolve) => server.close(resolve)); }
  const unconfigured = createAppServer({ configuredProvider: null, asrKey: '' });
  await new Promise((resolve) => unconfigured.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${unconfigured.address().port}/api/asr`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /尚未配置/);
  } finally { await new Promise((resolve) => unconfigured.close(resolve)); }
});
