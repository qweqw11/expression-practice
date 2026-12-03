import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import WebSocket, { WebSocketServer } from 'ws';
import { AudioQueue, transcribeStream } from './asr-stream.mjs';
import { createAppServer } from './index.mjs';
import { inspectAudio } from './speech-analysis.mjs';
import { describeAudio } from './audio-model.mjs';
import { pdfReadingText } from './pdf-reading-order.mjs';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sentence = { text: '嗯，我负责调研。', begin_time: 0, end_time: 100, sentence_end: true,
  words: [{ text: '嗯', punctuation: '，', begin_time: 0, end_time: 30 }, { text: '我负责调研', punctuation: '。', begin_time: 40, end_time: 100 }] };

test('实时ASR在录音未结束时发送音频并收到临时文字，结束后只发送finish，不重放录音', async () => {
  const upstream = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((resolve) => upstream.once('listening', resolve));
  const actions = [], frames = []; let firstFrame;
  const receiving = new Promise((resolve) => { firstFrame = resolve; });
  upstream.on('connection', (ws, req) => {
    assert.equal(req.headers.authorization, 'Bearer contract-secret');
    let id;
    const emit = (event, payload = {}) => ws.send(JSON.stringify({ header: { event, task_id: id }, payload }));
    ws.on('message', (bytes, binary) => {
      if (binary) { frames.push(Buffer.from(bytes)); firstFrame(); emit('result-generated', { output: { sentence: { ...sentence, sentence_end: false } } }); return; }
      const e = JSON.parse(bytes); id = e.header.task_id; actions.push(e.header.action);
      if (e.header.action === 'run-task') {
        assert.equal(e.payload.parameters.disfluency_removal_enabled, false);
        emit('task-started');
      } else { emit('result-generated', { output: { sentence } }); emit('task-finished'); }
    });
  });
  const queue = new AudioQueue(), partials = [], controller = new AbortController();
  const result = transcribeStream({ chunks: queue, apiKey: 'contract-secret', signal: controller.signal, onPartial: (t) => partials.push(t) }, { url: `ws://127.0.0.1:${upstream.address().port}` });
  try {
    queue.push(Buffer.alloc(3200, 1));
    await receiving;
    assert.equal(queue.ended, false);
    assert.deepEqual(actions, ['run-task']);
    queue.push(Buffer.alloc(3200, 2)); queue.finish();
    const transcript = await result;
    assert.equal(transcript.transport, 'live'); assert.equal(transcript.durationMs, 200);
    assert.equal(transcript.rawText, sentence.text); assert.equal(frames.length, 2);
    assert.ok(partials.length > 0); assert.deepEqual(actions, ['run-task', 'finish-task']);
    assert.ok(!JSON.stringify(transcript).includes('contract-secret'));
  } finally { controller.abort(); queue.finish(); for (const ws of upstream.clients) ws.terminate(); await new Promise((resolve) => upstream.close(resolve)); }
});

test('实时ASR取消时关闭上游，不返回临时文字', async () => {
  const upstream = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((resolve) => upstream.once('listening', resolve));
  const cancellation = new AbortController(), queue = new AudioQueue();
  const result = transcribeStream({ chunks: queue, apiKey: 'contract', signal: cancellation.signal }, { url: `ws://127.0.0.1:${upstream.address().port}` });
  cancellation.abort(); queue.finish();
  await assert.rejects(result, /取消/);
  for (const ws of upstream.clients) ws.terminate(); await new Promise((resolve) => upstream.close(resolve));
});

test('本机实时代理使用服务端密钥，拒绝外站Origin与查询参数，断开即取消', async () => {
  let suppliedKey, cancelled;
  const server = createAppServer({ configuredProvider: null, asrKey: 'only-server-secret', recognizeStream: async ({ chunks, apiKey, signal, onReady, onPartial }) => {
    suppliedKey = apiKey; cancelled = signal; onReady();
    let size = 0; for await (const part of chunks) { size += part.length; onPartial('临时'); }
    return { rawText: sentence.text, durationMs: size / 32, words: [], segments: [], model: 'contract' };
  } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `ws://127.0.0.1:${server.address().port}/api/asr-live`;
  const ws = new WebSocket(url); const seen = [];
  try {
    const done = new Promise((resolve, reject) => {
      ws.on('open', () => ws.send(JSON.stringify({ type: 'start' })));
      ws.on('message', (bytes) => {
        const e = JSON.parse(bytes); seen.push(e);
        if (e.type === 'ready') { ws.send(Buffer.alloc(3200)); ws.send(JSON.stringify({ type: 'finish' })); }
        if (e.type === 'transcript') resolve(e.result);
      }); ws.on('error', reject);
    });
    assert.equal((await done).rawText, sentence.text); assert.equal(suppliedKey, 'only-server-secret');
    assert.ok(!JSON.stringify(seen).includes('only-server-secret'));
    for (const endpoint of [url, `${url}?key=forbidden`]) {
      const denied = new WebSocket(endpoint, { origin: 'https://untrusted.example' });
      await new Promise((resolve, reject) => { denied.on('unexpected-response', (_req, res) => { assert.equal(res.statusCode, 403); res.resume(); denied.terminate(); resolve(); }); denied.on('open', () => reject(new Error('unexpected open'))); denied.on('error', () => {}); });
    }
    await delay(10); assert.equal(cancelled.aborted, true);
  } finally { ws.terminate(); await new Promise((resolve) => server.close(resolve)); }
});

test('声音分析先返回本机结果，慢模型尚未完成时文字用户不必等待；随后补全', async () => {
  let finishModel;
  const model = new Promise((resolve) => { finishModel = resolve; });
  let local;
  const pending = inspectAudio({ audio: Buffer.alloc(32000), apiKey: 'contract' }, {
    vad: async () => [{ beginMs: 0, endMs: 1000 }], describe: async () => model, onLocal: (result) => { local = result; },
  });
  await delay(10);
  assert.equal(local.components.audioModel.status, 'pending');
  assert.equal(local.components.vad.status, 'ok');
  finishModel([]);
  assert.equal((await pending).components.audioModel.status, 'ok');
});

test('声音HTTP逐行先交付局部结果，后交付完整结果；关闭客户端取消后台模型', async () => {
  let finishModel, signal;
  const server = createAppServer({ configuredProvider: null, asrKey: 'contract', inspect: async (args, { onLocal }) => {
    signal = args.signal;
    const base = { ranges: [], components: { vad: { status: 'ok', model: 'contract', message: '' }, metrics: { status: 'ok', model: 'contract', message: '' }, audioModel: { status: 'pending', model: 'contract', message: '' } }, evidence: [] };
    onLocal(base); await new Promise((resolve) => { finishModel = resolve; args.signal.addEventListener('abort', resolve, { once: true }); });
    return { ...base, components: { ...base.components, audioModel: { status: 'ok', model: 'contract', message: '' } } };
  } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const controller = new AbortController();
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/speech-analysis`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ audio: Buffer.alloc(32000).toString('base64'), sampleRate: 16000, transcript: { rawText: '测试', words: [] } }), signal: controller.signal });
    const reader = response.body.getReader();
    const first = JSON.parse(new TextDecoder().decode((await reader.read()).value).trim());
    assert.equal(first.type, 'local'); assert.equal(first.analysis.components.audioModel.status, 'pending');
    finishModel();
    const final = JSON.parse(new TextDecoder().decode((await reader.read()).value).trim()); assert.equal(final.type, 'complete');
    controller.abort(); await delay(10);
    assert.equal(signal.aborted, false); // Normal completion is not a cancellation.
    const cancelSecond = new AbortController();
    const second = await fetch(`http://127.0.0.1:${server.address().port}/api/speech-analysis`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ audio: Buffer.alloc(32000).toString('base64'), sampleRate: 16000, transcript: { rawText: '测试', words: [] } }), signal: cancelSecond.signal });
    const secondReader = second.body.getReader(); await secondReader.read();
    cancelSecond.abort(); await delay(30);
    assert.equal(signal.aborted, true);
  } finally { controller.abort(); await new Promise((resolve) => server.close(resolve)); }
});

test('Omni仅对格式错误最多重试一次，成功后使用真实片段；鉴权错误不重试', async () => {
  let calls = 0, denied = false;
  const mock = createServer((req, res) => {
    req.resume(); res.setHeader('Content-Type', 'application/json'); calls++;
    if (denied) { res.writeHead(403); res.end('contract-secret-do-not-echo'); return; }
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: calls === 1 ? '{bad' : JSON.stringify({ observations: [{ clipId: 'C1', category: 'delivery', description: '句尾变轻，需回听确认。' }] }) } }] }));
  });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  try {
    const result = await describeAudio({ audio: Buffer.alloc(32000), apiKey: 'contract' }, { url: `http://127.0.0.1:${mock.address().port}` });
    assert.equal(calls, 2); assert.equal(result[0].endMs, 1000);
    denied = true;
    await assert.rejects(describeAudio({ audio: Buffer.alloc(32000), apiKey: 'contract' }, { url: `http://127.0.0.1:${mock.address().port}` }), (error) => /HTTP 403/.test(error.message) && !error.message.includes('contract-secret-do-not-echo'));
    assert.equal(calls, 3);
  } finally { await new Promise((resolve) => mock.close(resolve)); }
});

test('PDF按视觉坐标还原乱序绘制的模块与日期，重复栏间隔时按栏阅读', () => {
  const item = (str, x, y, width = 100) => ({ str, width, height: 10, transform: [10, 0, 0, 10, x, y] });
  const source = [item('模块二', 30, 500), item('个人优势', 30, 300), item('模块一', 30, 700), item('MOBA', 30, 400), item('2026.0', 400, 400, 36), item('4', 436, 400, 5)];
  const text = pdfReadingText(source, 600).text;
  assert.ok(text.indexOf('模块一') < text.indexOf('模块二')); assert.ok(text.indexOf('MOBA') < text.indexOf('个人优势'));
  assert.match(text, /2026\.04/);
  const columns = Array.from({ length: 6 }, (_, i) => [item(`左${i}`, 30, 700 - i * 20), item(`右${i}`, 360, 700 - i * 20)]).flat().reverse();
  const ordered = pdfReadingText(columns, 600);
  assert.equal(ordered.columns, 2); assert.ok(ordered.text.indexOf('左5') < ordered.text.indexOf('右0'));
});
