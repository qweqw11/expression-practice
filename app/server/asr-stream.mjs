import { randomUUID } from 'node:crypto';
import WebSocket, { WebSocketServer } from 'ws';
import { ASR_MODEL, MAX_AUDIO_SECONDS, localAsrUrl, normalizeSentence } from './asr.mjs';

export function transcribeStream({ chunks, apiKey, signal, onReady, onPartial }, { url = localAsrUrl(), timeoutMs = 210000 } = {}) {
  if (!apiKey) return Promise.reject(new Error('语音识别尚未配置。'));
  if (signal?.aborted) return Promise.reject(new Error('实时转写已取消，录音仍保留。'));
  return new Promise((resolve, reject) => {
    const taskId = randomUUID(), sentences = new Map();
    let completed = false, sending = false, sentFinish = false, bytes = 0;
    const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${apiKey}` }, handshakeTimeout: 10000, maxPayload: 2 * 1024 * 1024 });
    const finish = (error) => {
      if (completed) return; completed = true; clearTimeout(timer); signal?.removeEventListener('abort', abort);
      if (ws.readyState === WebSocket.OPEN) ws.close(); else if (ws.readyState !== WebSocket.CLOSED) ws.terminate();
      if (error) { reject(error); return; }
      const segments = [...sentences.values()].sort((a, b) => (a.beginMs ?? Infinity) - (b.beginMs ?? Infinity));
      const rawText = segments.map((s) => s.text).join('');
      if (!rawText.trim()) { reject(new Error('没有识别到文字，请回听录音后重试。')); return; }
      resolve({ model: ASR_MODEL, rawText, durationMs: bytes / 32, segments, words: segments.flatMap((s) => s.words), confidence: null, transport: 'live' });
    };
    const abort = () => finish(new Error('实时转写已取消，录音仍保留。'));
    const timer = setTimeout(() => finish(new Error('实时转写超时，录音仍保留。')), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    ws.on('open', () => ws.send(JSON.stringify({ header: { action: 'run-task', task_id: taskId, streaming: 'duplex' },
      payload: { task_group: 'audio', task: 'asr', function: 'recognition', model: ASR_MODEL,
        parameters: { format: 'pcm', sample_rate: 16000, disfluency_removal_enabled: false, inverse_text_normalization_enabled: false, language_hints: ['zh', 'en'] }, input: {} } })));
    ws.on('message', (data) => {
      if (completed) return;
      try {
        const e = JSON.parse(data.toString());
        if (e.header?.task_id && e.header.task_id !== taskId) return;
        if (e.header?.event === 'task-started' && !sending) {
          sending = true; onReady?.();
          void (async () => {
            try {
              for await (const part of chunks) {
                if (completed || signal?.aborted) return;
                bytes += part.length;
                if (!part.length || part.length % 2 || bytes > 32000 * MAX_AUDIO_SECONDS) throw new Error('实时录音无效或超过3分钟。');
                if (ws.bufferedAmount > 512 * 1024) throw new Error('实时转写网络积压，录音仍保留，可录完后重试。');
                ws.send(part);
              }
              if (!completed) {
                if (!bytes) throw new Error('没有录到声音，请重新录制。');
                sentFinish = true;
                ws.send(JSON.stringify({ header: { action: 'finish-task', task_id: taskId, streaming: 'duplex' }, payload: { input: {} } }));
              }
            } catch (error) { finish(new Error(error.message?.startsWith('实时') || error.message?.startsWith('没有录到') ? error.message : '实时音频发送失败，录音仍保留。')); }
          })();
        } else if (e.header?.event === 'result-generated') {
          const s = e.payload?.output?.sentence;
          if (s && !s.heartbeat) {
            const normalized = normalizeSentence(s);
            if (s.sentence_end === true) sentences.set(normalized.beginMs ?? sentences.size, normalized);
            onPartial?.([...sentences.values()].map((s) => s.text).join('') + (s.sentence_end === true ? '' : normalized.text));
          }
        } else if (e.header?.event === 'task-finished') finish(sentFinish ? null : new Error('实时识别提前结束，录音仍保留。'));
        else if (e.header?.event === 'task-failed') {
          const code = String(e.header.error_code || 'UNKNOWN').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 60);
          finish(new Error(`实时转写失败（${code}），请核对权限和额度；录音仍保留。`));
        }
      } catch { finish(new Error('实时转写返回格式异常，录音仍保留。')); }
    });
    ws.on('unexpected-response', (_request, response) => { response.resume(); finish(new Error(`实时转写连接失败（HTTP ${response.statusCode}），录音仍保留。`)); });
    ws.on('error', () => finish(new Error('实时转写连接中断，录音仍保留。')));
    ws.on('close', () => { if (!completed) finish(new Error('实时转写连接中断，录音仍保留。')); });
  });
}

export class AudioQueue {
  parts = []; ended = false; wake = null;
  push(part) { if (!this.ended) { this.parts.push(part); this.wake?.(); } }
  finish() { this.ended = true; this.wake?.(); }
  async *[Symbol.asyncIterator]() {
    while (!this.ended || this.parts.length) {
      if (this.parts.length) yield this.parts.shift();
      else await new Promise((resolve) => { this.wake = resolve; });
    }
  }
}

export function attachLiveAsr(server, { asrKey, recognizeStream = transcribeStream, allowedOrigin }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64000 });
  server.on('upgrade', (req, socket, head) => {
    const path = new URL(req.url, 'http://localhost');
    if (path.pathname !== '/api/asr-live' || path.search || !allowedOrigin(req.headers.origin) || wss.clients.size >= 2) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return;
    }
    wss.handleUpgrade(req, socket, head, (client) => wss.emit('connection', client));
  });
  wss.on('connection', (client) => {
    const queue = new AudioQueue(), cancellation = new AbortController();
    let started = false, ended = false, count = 0;
    const send = (data) => { if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(data)); };
    const fail = (message) => { if (ended) return; ended = true; send({ type: 'error', error: message }); queue.finish(); cancellation.abort(); client.close(); };
    const timer = setTimeout(() => fail('实时转写连接超时，录音仍保留。'), 210000);
    client.on('message', (bytes, binary) => {
      if (ended) return;
      if (binary) {
        count += bytes.length;
        if (!started || !bytes.length || bytes.length % 2 || count > MAX_AUDIO_SECONDS * 32000) { fail('实时音频无效或超过3分钟。'); return; }
        queue.push(Buffer.from(bytes)); return;
      }
      try {
        if (bytes.length > 2048) throw new Error();
        const e = JSON.parse(bytes.toString());
        if (e.type === 'start' && !started) {
          if (e.apiKey !== undefined && (typeof e.apiKey !== 'string' || e.apiKey.length > 512)) throw new Error();
          const apiKey = e.apiKey?.trim() || asrKey;
          if (!apiKey) { fail('尚未配置语音识别，录音仍可保留。'); return; }
          started = true;
          void recognizeStream({ chunks: queue, apiKey, signal: cancellation.signal,
            onReady: () => send({ type: 'ready' }), onPartial: (text) => send({ type: 'partial', text }) })
            .then((result) => { if (!ended) { ended = true; send({ type: 'transcript', result }); client.close(); } }, (error) => fail(error.message));
        } else if (e.type === 'finish' && started) queue.finish();
        else if (e.type === 'cancel') fail('实时转写已取消。');
        else throw new Error();
      } catch { fail('实时转写请求格式无效。'); }
    });
    client.on('error', () => {});
    client.on('close', () => { clearTimeout(timer); ended = true; queue.finish(); cancellation.abort(); });
  });
  server.on('close', () => { for (const client of wss.clients) client.terminate(); wss.close(); });
  return wss;
}
