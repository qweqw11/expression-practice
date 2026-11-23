import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, dirname, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import { runTurn } from './agent.mjs';
import { localProvider, publicProvider, resolveProvider } from './provider.mjs';
import { ASR_MODEL, decodeAudioInput, localAsrKey, transcribePcm } from './asr.mjs';

const production = process.argv.includes('--production');
const dist = resolve(dirname(fileURLToPath(import.meta.url)), '../dist');
const port = Number(process.env.PORT || (production ? 4317 : 4318));
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
export function createAppServer({ configuredProvider = localProvider(), asrKey = localAsrKey(), recognize = transcribePcm, isProduction = production, listenPort = port } = {}) {
  let recognizing = false;
  return createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/api/health') return json(res, 200, { ok: true, modelConfigured: Boolean(configuredProvider), provider: publicProvider(configuredProvider), asrConfigured: Boolean(asrKey), asrModel: ASR_MODEL });
    if (req.method === 'POST' && ['/api/turn', '/api/asr'].includes(url.pathname)) {
      const origin = req.headers.origin;
      if (origin && ![`http://127.0.0.1:${listenPort}`, 'http://127.0.0.1:4317', `http://localhost:${listenPort}`, 'http://localhost:4317'].includes(origin)) {
        return json(res, 403, { error: '来源不受支持。' });
      }
      if (!req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: '请使用 JSON 请求。' });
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
        const result = await recognize({ audio: input.audio, apiKey, signal: cancellation.signal });
        return json(res, 200, result);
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
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createAppServer();
  server.on('error', (error) => { console.error(error.code === 'EADDRINUSE' ? `端口 ${port} 已占用。` : '服务启动失败。'); process.exitCode = 1; });
  server.listen(port, '127.0.0.1', () => console.log(`表达陪练 ${production ? '网页' : 'API'}服务：http://127.0.0.1:${port}`));
}
