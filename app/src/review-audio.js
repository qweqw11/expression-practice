import { encodePcm16, pcmRecording } from './audio';
import { MAX_FILE_BYTES, MAX_FILE_MS } from '../shared-review';

export async function decodeInterviewFile(file) {
  if (!file?.size || file.size > MAX_FILE_BYTES) throw new Error('请选择 100 MB 以内的音频文件。');
  if (!/\.(wav|mp3|m4a|aac|ogg|webm|flac)$/i.test(file.name)) throw new Error('请选择 WAV、MP3、M4A、AAC、OGG、WebM 或 FLAC 音频。');
  const Context = window.AudioContext || window.webkitAudioContext;
  const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!Context || !Offline) throw new Error('当前浏览器不能解码录音，请使用 Chrome 或 Edge。');
  const context = new Context();
  try {
    const decoded = await context.decodeAudioData(await file.arrayBuffer());
    if (!decoded.length || decoded.duration * 1000 > MAX_FILE_MS) throw new Error('录音为空或超过 30 分钟。');
    const offline = new Offline(1, Math.ceil(decoded.duration * 16000), 16000);
    const source = offline.createBufferSource(); source.buffer = decoded; source.connect(offline.destination); source.start();
    const rendered = await offline.startRendering();
    const bytes = encodePcm16(rendered.getChannelData(0));
    return { bytes, durationMs: bytes.length / 32 };
  } catch (error) {
    if (/30 分钟/.test(error.message)) throw error;
    throw new Error('浏览器未能解码此录音；格式或编码可能不受支持，请导出为 WAV 或 MP3 后重试。');
  } finally { await context.close(); }
}

export function interviewClip(bytes, beginMs, endMs) {
  if (!Number.isFinite(beginMs) || !Number.isFinite(endMs) || beginMs < 0 || endMs <= beginMs || endMs > bytes.length / 32 + 0.01) throw new Error('音频范围无效。');
  return pcmRecording(bytes.subarray(Math.round(beginMs * 16) * 2, Math.round(endMs * 16) * 2));
}
