import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, dirname, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import { runTurn } from './agent.mjs';
import { localProvider, publicProvider, resolveProvider } from './provider.mjs';
import { ASR_MODEL, decodeAudioInput, localAsrKey, transcribePcm } from './asr.mjs';
import { extractResume } from './resume.mjs';
import { inspectAudio, combineSpeechAnalysis } from './speech-analysis.mjs';
import { AUDIO_MODEL, audioModelEnabled } from './audio-model.mjs';
import { attachLiveAsr, transcribeStream } from './asr-stream.mjs';
import { z } from 'zod';
import { runReview } from './review.mjs';

const production = process.argv.includes('--production');
const dist = resolve(dirname(fileURLToPath(import.meta.url)), '../dist');
const port = Number(process.env.PORT || (production ? 4317 : 4318));
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
export function createAppServer({ configuredProvider = localProvider(), asrKey = localAsrKey(), recognize = transcribePcm, recognizeStream = transcribeStream, inspect = inspectAudio, readResume = extractResume, review = runReview, isProduction = production, listenPort = port } = {}) {
  let recognizing = false;
  let readingResume = false;
  let analyzing = 0;
  let reviewing = false;
  const allowedOrigin = (origin) => !origin || [`http://127.0.0.1:${server.address()?.port || listenPort}`, 'http://127.0.0.1:4317', `http://localhost:${server.address()?.port || listenPort}`, 'http://localhost:4317'].includes(origin);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/api/health') return json(res, 200, { ok: true, modelConfigured: Boolean(configuredProvider), provider: publicProvider(configuredProvider), asrConfigured: Boolean(asrKey), asrModel: ASR_MODEL, audioModel: AUDIO_MODEL, audioModelConfigured: Boolean(asrKey) && audioModelEnabled() });
    if (req.method === 'POST' && ['/api/turn', '/api/asr', '/api/resume', '/api/speech-analysis', '/api/review'].includes(url.pathname)) {
      const origin = req.headers.origin;
      if (!allowedOrigin(origin)) {
        return json(res, 403, { error: '来源不受支持。' });
      }
      if (!req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: '请使用 JSON 请求。' });
    }
    if (req.method === 'POST' && url.pathname === '/api/review') {
      if (reviewing) return json(res, 429, { error: '正在复盘上一题，请完成后再试。' });
      reviewing = true;
      const cancellation = new AbortController();
      const cancel = () => { if (!res.writableEnded) cancellation.abort(); };
      res.on('close', cancel);
      try {
        const chunks = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > 1024 * 1024) return json(res, 413, { error: '复盘文字过长，请缩小范围。' }); chunks.push(chunk); }
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(res, 400, { error: '请求不是有效JSON。' }); }
        const provider = resolveProvider(body.provider, configuredProvider);
        const report = await review(body.input, provider, { signal: cancellation.signal });
        if (!res.destroyed) return json(res, 200, report);
      } catch (error) {
        if (!res.destroyed) return json(res, 400, { error: error instanceof ZodError ? '请核对本人片段、文字和时间范围后重试。' : error.message || '复盘失败，转写仍保留。' });
      } finally { reviewing = false; res.off('close', cancel); }
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/speech-analysis') {
      if (analyzing >= 2) return json(res, 429, { error: '正在分析其他录音，本轮可先提交文字。' });
      analyzing++;
      const cancellation = new AbortController();
      const cancel = () => { if (!res.writableEnded) cancellation.abort(); };
      res.on('close', cancel);
      const emit = (event) => { if (!res.destroyed && !res.writableEnded) res.write(JSON.stringify(event) + '\n'); };
      try {
        const chunks = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > 9 * 1024 * 1024) return json(res, 413, { error: '录音或转写过大。' }); chunks.push(chunk); }
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(res, 400, { error: '请求不是有效JSON。' }); }
        const input = decodeAudioInput(body);
        const transcript = z.object({ rawText: z.string().max(12000), words: z.array(z.object({
          text: z.string().max(200), punctuation: z.string().max(20), beginMs: z.number().min(0).nullable(), endMs: z.number().min(0).nullable(),
        })).max(6000) }).parse(body.transcript);
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        res.flushHeaders();
        const sound = await inspect({ audio: input.audio, apiKey: input.apiKey || asrKey, signal: cancellation.signal }, {
          onLocal: (local) => emit({ type: 'local', analysis: combineSpeechAnalysis(input.audio, transcript, local) }),
        });
        if (!cancellation.signal.aborted) emit({ type: 'complete', analysis: combineSpeechAnalysis(input.audio, transcript, sound) });
        if (!res.destroyed) res.end();
      } catch (error) {
        if (!res.destroyed) {
          const message = error instanceof ZodError ? '声音分析输入格式无效，转写仍可使用。' : '声音分析失败，转写和已完成的局部统计仍可使用。';
          if (res.headersSent) { emit({ type: 'error', error: message }); res.end(); } else json(res, 400, { error: message });
        }
      } finally { analyzing--; res.off('close', cancel); }
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/resume') {
      if (readingResume) return json(res, 429, { error: '正在读取另一份简历，请稍后重试。' });
      readingResume = true;
      const cancellation = new AbortController();
      const cancel = () => { if (!res.writableEnded) cancellation.abort(); };
      res.on('close', cancel);
      try {
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 14 * 1024 * 1024) return json(res, 413, { error: '简历超过 10 MB，请压缩后重新上传。' });
          chunks.push(chunk);
        }
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { return json(res, 400, { error: '请求不是有效 JSON，请重新上传简历。' }); }
        const result = await readResume(body, { signal: cancellation.signal });
        return json(res, 200, result);
      } catch (error) {
        if (!res.destroyed) return json(res, 400, { error: error.message || '简历读取失败，原背景仍保留。' });
      } finally {
        readingResume = false;
        res.off('close', cancel);
      }
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/asr') {
      if (recognizing) return json(res, 429, { error: '上一段录音仍在识别，请完成后再试。' });
      recognizing = true;
      const cancellation = new AbortController();
      const cancel = () => { if (!res.writableEnded) cancellation.abort(); };
      res.on('close', cancel);
      try {
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 8 * 1024 * 1024) return json(res, 413, { error: '录音过大，请控制在 3 分钟以内。' });
          chunks.push(chunk);
        }
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { return json(res, 400, { error: '请求不是有效 JSON。' }); }
        const input = decodeAudioInput(body);
        const apiKey = input.apiKey || asrKey;
        if (!apiKey) return json(res, 503, { error: '尚未配置语音识别。请在模型设置中填写北京地域的百炼 API Key。' });
        const processing = new AbortController();
        const signal = AbortSignal.any([cancellation.signal, processing.signal]);
        const inspection = body.transcriptOnly === true ? Promise.resolve(null) : inspect({ audio: input.audio, apiKey, signal });
        // Attach a handler immediately even when an injected adapter rejects.
        const settled = Promise.resolve(inspection).then((value) => ({ value }), () => ({ failed: true }));
        try {
          const result = await recognize({ audio: input.audio, apiKey, signal, allowEmpty: body.allowEmpty === true });
          const sound = await settled;
          let analysis;
          if (sound.value) {
            try { analysis = combineSpeechAnalysis(input.audio, result, sound.value); } catch { /* Report a failed optional pipeline below. */ }
          }
          return json(res, 200, { ...result, durationMs: input.durationMs,
            ...(body.transcriptOnly === true ? {} : analysis ? { analysis } : { analysisError: '声音分析未完成，本轮保留转写，不生成声音结论。' }) });
        } finally { processing.abort(); }
      } catch (error) {
        if (!res.destroyed) return json(res, 400, { error: error.message || '语音识别失败，录音仍保留。' });
      } finally {
        recognizing = false;
        res.off('close', cancel);
      }
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/turn') {
      try {
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 1024 * 1024) return json(res, 413, { error: '本轮内容过长，请缩短回答。' });
          chunks.push(chunk);
        }
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { return json(res, 400, { error: '请求不是有效 JSON。' }); }
        const provider = body.input?.mode === 'api' ? resolveProvider(body.provider, configuredProvider) : undefined;
        const result = await runTurn(body.input, provider);
        return json(res, 200, result);
      } catch (error) {
        return json(res, 400, { error: error instanceof ZodError ? '输入或模型返回格式不符合约定，请检查内容后重试。' : error.message || '本轮处理失败，请重试。' });
      }
    }
    if (url.pathname.startsWith('/api/')) return json(res, 404, { error: '接口不存在。' });
    if (isProduction && req.method === 'GET') {
      try {
        const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
        const target = resolve(dist, relative);
        if (!target.startsWith(`${dist}${sep}`)) return json(res, 403, { error: '路径不可用。' });
        const data = await readFile(target);
        res.writeHead(200, { 'Content-Type': mime[extname(target)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
        return res.end(data);
      } catch { return json(res, 404, { error: '页面不存在，请先构建应用。' }); }
    }
    return json(res, 404, { error: '开发页面请打开 http://127.0.0.1:4317' });
  });
  attachLiveAsr(server, { asrKey, recognizeStream, allowedOrigin });
  return server;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createAppServer();
  server.on('error', (error) => { console.error(error.code === 'EADDRINUSE' ? `端口 ${port} 已占用。` : '服务启动失败。'); process.exitCode = 1; });
  server.listen(port, '127.0.0.1', () => console.log(`表达陪练 ${production ? '网页' : 'API'}服务：http://127.0.0.1:${port}`));
}
