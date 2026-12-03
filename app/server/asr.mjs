import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';

export const ASR_MODEL = 'paraformer-realtime-v2';
export const ASR_URL = 'wss://dashscope.aliyuncs.com/api-ws/v1/inference';
export const MAX_AUDIO_SECONDS = 180;
const SAMPLE_RATE = 16000;

export function localAsrKey(env = process.env) {
  return env.DASHSCOPE_API_KEY?.trim() || '';
}

export function localAsrUrl(env = process.env) {
  const value = env.DASHSCOPE_ASR_URL?.trim();
  if (!value) return ASR_URL;
  let url;
  try { url = new URL(value); } catch { throw new Error('百炼语音识别地址格式无效。'); }
  const official = url.hostname === 'dashscope.aliyuncs.com' ||
    /^[a-z0-9-]+\.cn-beijing\.maas\.aliyuncs\.com$/.test(url.hostname);
  if (!official || url.protocol !== 'wss:' || url.pathname !== '/api-ws/v1/inference' ||
      url.port || url.username || url.password || url.search || url.hash) {
    throw new Error('语音识别地址必须是百炼北京地域的官方 WebSocket 接口。');
  }
  return url.href;
}

export function decodeAudioInput(body) {
  if (body?.sampleRate !== SAMPLE_RATE || typeof body?.audio !== 'string') {
    throw new Error('请提交 16kHz 单声道 PCM16 录音。');
  }
  const maxBytes = SAMPLE_RATE * 2 * MAX_AUDIO_SECONDS;
  if (!body.audio.length || body.audio.length > Math.ceil(maxBytes / 3) * 4 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(body.audio)) {
    throw new Error('录音无效或超过 3 分钟，请重新录制。');
  }
  const audio = Buffer.from(body.audio, 'base64');
  if (!audio.length || audio.length % 2 || audio.length > maxBytes || audio.toString('base64') !== body.audio) {
    throw new Error('录音无效或超过 3 分钟，请重新录制。');
  }
  if (body.apiKey !== undefined && (typeof body.apiKey !== 'string' || body.apiKey.length > 512)) {
    throw new Error('语音识别密钥格式无效。');
  }
  return { audio, durationMs: audio.length / 32, apiKey: body.apiKey?.trim() || '' };
}

const time = (value) => Number.isFinite(value) && value >= 0 ? value : null;
export function normalizeSentence(sentence) {
  return {
    text: typeof sentence.text === 'string' ? sentence.text : '',
    beginMs: time(sentence.begin_time), endMs: time(sentence.end_time),
    words: Array.isArray(sentence.words) ? sentence.words.map((word) => ({
      text: typeof word.text === 'string' ? word.text : '',
      punctuation: typeof word.punctuation === 'string' ? word.punctuation : '',
      beginMs: time(word.begin_time), endMs: time(word.end_time),
    })) : [],
  };
}

// Only this server-owned endpoint receives credentials. A local URL is injectable
// by contract tests, never through an HTTP request or the browser settings.
export async function transcribePcm({ audio, apiKey, signal, allowEmpty = false }, {
  url = localAsrUrl(), frameIntervalMs = 100, timeoutMs = audio.length / 32 + 45000,
} = {}) {
  if (!apiKey) throw new Error('尚未配置语音识别。请在模型设置中填写北京地域的百炼 API Key。');
  if (signal?.aborted) throw new Error('本次转写已取消，录音仍保留。');
  return new Promise((resolve, reject) => {
    const taskId = randomUUID();
    const sentences = new Map();
    let completed = false;
    let started = false;
    let sender;
    let offset = 0;
    let audioSent = false;
    const socket = new WebSocket(url, {
      headers: { Authorization: `Bearer ${apiKey}`, 'User-Agent': 'expression-practice/0.1' },
      handshakeTimeout: 15000, maxPayload: 2 * 1024 * 1024,
    });
    const finish = (error) => {
      if (completed) return;
      completed = true;
      clearTimeout(timeout); clearTimeout(sender);
      signal?.removeEventListener('abort', abort);
      if (socket.readyState === WebSocket.OPEN) socket.close();
      else if (socket.readyState !== WebSocket.CLOSED) socket.terminate();
      if (error) { reject(error); return; }
      const segments = [...sentences.values()].sort((a, b) => (a.beginMs ?? Infinity) - (b.beginMs ?? Infinity));
      const rawText = segments.map((segment) => segment.text).join('');
      if (!rawText.trim() && !allowEmpty) { reject(new Error('没有识别到文字。请回听录音，确认有声音后重试。')); return; }
      resolve({ model: ASR_MODEL, rawText, durationMs: audio.length / 32,
        segments, words: segments.flatMap((segment) => segment.words), confidence: null });
    };
    const abort = () => finish(new Error('本次转写已取消，录音仍保留。'));
    const timeout = setTimeout(() => finish(new Error('语音识别超时，录音仍保留，可以重试。')), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    const sendNext = () => {
      if (completed) return;
      try {
        if (offset < audio.length) {
          const end = Math.min(offset + 3200, audio.length);
          socket.send(audio.subarray(offset, end)); offset = end;
          sender = setTimeout(sendNext, frameIntervalMs);
        } else {
          audioSent = true;
          socket.send(JSON.stringify({ header: { action: 'finish-task', task_id: taskId, streaming: 'duplex' }, payload: { input: {} } }));
        }
      } catch { finish(new Error('录音发送失败，录音仍保留，可以重试。')); }
    };
    socket.on('open', () => socket.send(JSON.stringify({
      header: { action: 'run-task', task_id: taskId, streaming: 'duplex' },
      payload: { task_group: 'audio', task: 'asr', function: 'recognition', model: ASR_MODEL,
        parameters: { format: 'pcm', sample_rate: SAMPLE_RATE, disfluency_removal_enabled: false,
          inverse_text_normalization_enabled: false, language_hints: ['zh', 'en'] }, input: {} },
    })));
    socket.on('message', (data) => {
      if (completed) return;
      try {
        const event = JSON.parse(data.toString());
        if (event.header?.task_id && event.header.task_id !== taskId) return;
        switch (event.header?.event) {
          case 'task-started':
            if (!started) { started = true; sendNext(); }
            break;
          case 'result-generated': {
            const sentence = event.payload?.output?.sentence;
            if (sentence?.sentence_end === true && !sentence.heartbeat) {
              const normalized = normalizeSentence(sentence);
              sentences.set(normalized.beginMs ?? sentences.size, normalized);
            }
            break;
          }
          case 'task-finished':
            finish(!audioSent ? new Error('识别任务提前结束，未使用不完整转写，请重试。') : null);
            break;
          case 'task-failed': {
            const code = String(event.header?.error_code || 'UNKNOWN').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 80);
            finish(new Error(`语音识别服务拒绝了本次任务（${code}）。请核对密钥地域、服务权限和额度。`));
            break;
          }
        }
      } catch { finish(new Error('语音识别返回格式异常，未使用这次转写，请重试。')); }
    });
    socket.on('unexpected-response', (_request, response) => {
      const status = response.statusCode;
      response.resume();
      finish(new Error(status === 401 || status === 403
        ? '语音识别鉴权失败。请核对北京地域的百炼 API Key 和服务权限。'
        : `语音识别连接失败（HTTP ${status}），请稍后重试。`));
    });
    socket.on('error', () => finish(new Error('无法连接语音识别服务，请检查网络后重试。')));
    socket.on('close', () => { if (!completed) finish(new Error('语音识别连接中断，未使用不完整转写，请重试。')); });
  });
}
