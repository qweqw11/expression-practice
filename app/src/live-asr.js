import { pcmRecording } from './audio.js';

export async function createLiveRecognition({ stream, apiKey = '', onPartial }) {
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!Context || !window.AudioWorkletNode) throw new Error('浏览器不支持边录边转写，将使用录后转写。');
  const context = new Context({ sampleRate: 16000 });
  let node, source, gain, socket, flush, readyResolve, readyReject, resultResolve, resultReject;
  let finished = false, resolved = false, failure = null;
  const parts = [];
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  ready.catch(() => {});
  const result = new Promise((resolve, reject) => { resultResolve = resolve; resultReject = reject; });
  result.catch(() => {});
  function fail(error) {
    failure ??= error; readyReject(error);
    if (!resolved) { resolved = true; resultReject(error); }
  }
  async function cleanup() {
    source?.disconnect(); node?.disconnect(); gain?.disconnect();
    if (context.state !== 'closed') await context.close().catch(() => {});
  }
  function cancel() {
    finished = true; fail(new Error('实时转写已取消，录音仍保留。'));
    socket?.close(); flush?.(); void cleanup();
  }
  const timer = setTimeout(() => { fail(new Error('实时转写连接超时，将保留录音。')); socket?.close(); }, 10000);
  try {
    if (context.sampleRate !== 16000) throw new Error('实时录音采样率不支持，将使用录后转写。');
    await context.audioWorklet.addModule(new URL('./pcm-worklet.js', import.meta.url));
    await context.resume();
    node = new AudioWorkletNode(context, 'pcm-capture');
    source = context.createMediaStreamSource(stream); gain = context.createGain(); gain.gain.value = 0;
    source.connect(node); node.connect(gain); gain.connect(context.destination);
    node.port.onmessage = ({ data }) => {
      if (data.type === 'flushed') { flush?.(); return; }
      if (data.type === 'pcm') {
        parts.push(new Uint8Array(data.bytes));
        if (!failure && socket.readyState === WebSocket.OPEN) {
          if (socket.bufferedAmount > 512 * 1024) { fail(new Error('网络积压，已保留录音，可录完后重试转写。')); socket.close(); }
          else socket.send(data.bytes);
        }
      }
    };
    socket = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/api/asr-live`);
    socket.onopen = () => socket.send(JSON.stringify({ type: 'start', ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) }));
    socket.onmessage = ({ data }) => {
      try {
        const e = JSON.parse(data);
        if (e.type === 'ready') readyResolve();
        else if (e.type === 'partial' && !finished) onPartial?.(e.text);
        else if (e.type === 'transcript') { resolved = true; resultResolve(e.result); }
        else if (e.type === 'error') fail(new Error(e.error || '实时转写失败，录音仍保留。'));
      } catch { fail(new Error('实时转写返回格式异常，录音仍保留。')); }
    };
    socket.onerror = () => fail(new Error('实时转写连接失败，录音仍保留。'));
    socket.onclose = () => { if (!resolved) fail(new Error('实时转写中断，录音仍保留。')); };
    await ready; clearTimeout(timer);
    return {
      start: () => node.port.postMessage('start'),
      cancel,
      async finish() {
        finished = true;
        await Promise.race([new Promise((resolve) => { flush = resolve; node.port.postMessage('stop'); }), new Promise((resolve) => setTimeout(resolve, 1000))]);
        await cleanup();
        const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let offset = 0; for (const part of parts) { bytes.set(part, offset); offset += part.length; }
        const pcm = bytes.length ? pcmRecording(bytes) : null;
        if (failure) return { pcm, error: failure.message };
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'finish' }));
        const deadline = setTimeout(() => { fail(new Error('等待转写定稿超时，录音仍保留，可重试。')); socket.close(); }, 20000);
        try { return { pcm, result: await result }; }
        catch (error) { return { pcm, error: error.message }; }
        finally { clearTimeout(deadline); socket.close(); }
      },
    };
  } catch (error) { clearTimeout(timer); cancel(); throw error; }
}
