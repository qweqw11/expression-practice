import { fork } from 'node:child_process';
import { validateResumeFile, MAX_RESUME_BYTES } from '../shared-resume.js';

export function decodeResumeInput(body) {
  if (typeof body?.name !== 'string' || body.name.length > 255) throw new Error('文件名不可用，请重新选择简历。');
  if (typeof body.data !== 'string' || body.data.length > Math.ceil(MAX_RESUME_BYTES / 3) * 4
    || body.data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body.data)) throw new Error('文件为空、过大或编码无效，请重新上传。');
  const bytes = Buffer.from(body.data, 'base64');
  const extension = validateResumeFile({ name: body.name, size: bytes.length });
  if (bytes.toString('base64') !== body.data) throw new Error('文件编码无效，请重新上传。');
  return { bytes, extension };
}

export function extractResume(body, { signal, timeoutMs = 120000 } = {}) {
  const input = decodeResumeInput(body);
  if (signal?.aborted) return Promise.reject(new Error('简历读取已取消，原背景仍保留。'));
  // A separate process bounds parser/OCR time and terminates nested OCR workers.
  // The parser receives bytes only, with no model credentials or disk filename.
  const env = Object.fromEntries(['SystemRoot', 'PATH', 'TEMP', 'TMP'].filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
  const child = fork(new URL('./resume-worker.mjs', import.meta.url), [], {
    execArgv: ['--max-old-space-size=512'], env, windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced',
  });
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true; clearTimeout(timer); signal?.removeEventListener('abort', cancel);
      child.kill();
      if (error) reject(error); else resolve(result);
    };
    const cancel = () => finish(new Error('简历读取已取消，原背景仍保留。'));
    const timer = setTimeout(() => finish(new Error('简历读取超过 2 分钟，请换用文字版 PDF，或粘贴需要练习的经历。')), timeoutMs);
    child.on('message', (message) => message.error ? finish(new Error(message.error)) : finish(null, message.result));
    child.on('error', () => finish(new Error('简历读取服务启动失败，请重试或粘贴文字。')));
    child.on('exit', () => finish(new Error('文件无法读取，请换用未加密的 PDF、清晰图片或粘贴文字。')));
    signal?.addEventListener('abort', cancel, { once: true });
    child.send(input, (error) => { if (error) finish(new Error('简历读取失败，请重新上传。')); });
  });
}
