import { copyFile, mkdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { MAX_RESUME_CHARS, MAX_RESUME_PAGES } from '../shared-resume.js';
import { pdfReadingText } from './pdf-reading-order.mjs';

const require = createRequire(import.meta.url);
const MAX_PIXELS = 12_000_000;

function cleanText(text) {
  return text.replace(/\r\n?/g, '\n').replace(/\0/g, '')
    .replace(/(?<=\p{Script=Han})[\t ]+(?=\p{Script=Han})/gu, '')
    .replace(/[\t ]+\n/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim();
}

function validateDocxZip(bytes) {
  // Check central-directory advertised sizes before a ZIP library expands XML.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('DOCX 文件不完整，请重新导出。');
  const entries = bytes.readUInt16LE(eocd + 10);
  let offset = bytes.readUInt32LE(eocd + 16), total = 0;
  if (entries > 1000) throw new Error('DOCX 内容过多，请只保留简历正文。');
  for (let i = 0; i < entries; i++) {
    if (offset + 46 > bytes.length || bytes.readUInt32LE(offset) !== 0x02014b50) throw new Error('DOCX 文件结构无效，请重新导出。');
    total += bytes.readUInt32LE(offset + 24);
    if (total > 30 * 1024 * 1024) throw new Error('DOCX 解压后超过 30 MB，请压缩图片或导出 PDF。');
    offset += 46 + bytes.readUInt16LE(offset + 28) + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
  }
}

export async function parseResume({ bytes, extension }) {
  bytes = Buffer.from(bytes);
  const warnings = [];
  let pages = 1, ocrPages = 0, text = '', ocr;
  const recognize = async (imageBytes) => {
    if (!ocr) {
      const { createWorker } = await import('tesseract.js');
      // Keep both bundled language files in one local directory. No CDN fetches,
      // resume files, or per-user OCR output are written to this dependency cache.
      const langPath = join(dirname(require.resolve('tesseract.js/package.json')), '..', '.cache', 'expression-ocr');
      await mkdir(langPath, { recursive: true });
      await Promise.all(['chi_sim', 'eng'].map(async (code) => {
        const source = join(dirname(require.resolve(`@tesseract.js-data/${code}`)), '4.0.0_best_int', `${code}.traineddata.gz`);
        try { await copyFile(source, join(langPath, `${code}.traineddata.gz`), constants.COPYFILE_EXCL); }
        catch (error) { if (error.code !== 'EEXIST') throw error; }
      }));
      ocr = await createWorker('chi_sim+eng', 1, { langPath, cacheMethod: 'none' });
    }
    const { data } = await ocr.recognize(imageBytes);
    return data.text;
  };
  try {
    if (['.txt', '.md'].includes(extension)) {
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { throw new Error('文字文件不是 UTF-8 编码，请另存为 UTF-8 后上传，或直接粘贴内容。'); }
      if (text.includes('\0')) throw new Error('这不是可读取的文字文件，请检查文件格式。');
    } else if (extension === '.docx') {
      if (bytes.subarray(0, 4).toString('hex') !== '504b0304') throw new Error('文件不是有效 DOCX，请勿只修改扩展名。');
      validateDocxZip(bytes);
      const mammoth = await import('mammoth');
      const result = await mammoth.extractRawText({ buffer: bytes });
      text = result.value;
      warnings.push('Word 仅提取正文文字，图片和部分文本框可能未被读取，请对照原简历核对。');
    } else if (extension === '.doc') {
      const { readLegacyDoc } = await import('./legacy-doc.mjs');
      const result = await readLegacyDoc(bytes);
      text = result.text; warnings.push(...result.warnings);
    } else if (extension === '.pdf') {
      if (!bytes.subarray(0, 1024).includes(Buffer.from('%PDF-'))) throw new Error('文件不是有效 PDF，请重新导出。');
      const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const packageDir = dirname(require.resolve('pdfjs-dist/package.json'));
      const task = getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: true,
        cMapUrl: join(packageDir, 'cmaps') + '/', cMapPacked: true,
        standardFontDataUrl: join(packageDir, 'standard_fonts') + '/', verbosity: 0 });
      let document;
      try {
        document = await task.promise; pages = document.numPages;
        if (pages > MAX_RESUME_PAGES) throw new Error(`简历超过 ${MAX_RESUME_PAGES} 页，请只保留需要练习的部分后上传。`);
        const texts = [];
        for (let index = 1; index <= pages; index++) {
          const page = await document.getPage(index);
          const content = await page.getTextContent();
          const ordered = pdfReadingText(content.items, page.getViewport({ scale: 1 }).width);
          let pageText = ordered.text;
          if (ordered.columns > 1) warnings.push(`第 ${index} 页检测到多栏，已按栏重排；请核对跨栏标题和阅读顺序。`);
          // A page with few extracted characters may be a scan or a mixed page.
          if (pageText.replace(/\s/g, '').length < 40) {
            const viewport = page.getViewport({ scale: 2 });
            if (viewport.width * viewport.height > MAX_PIXELS) throw new Error('PDF 页面尺寸过大，请导出为 A4 大小后上传。');
            const { createCanvas } = await import('@napi-rs/canvas');
            const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
            await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
            const recognized = await recognize(await canvas.encode('png'));
            if (recognized.trim().length > pageText.trim().length) pageText = recognized;
            ocrPages++;
          }
          if (!pageText.trim()) warnings.push(`第 ${index} 页没有读到文字，请检查是否为空白或图片过于模糊。`);
          texts.push(pageText); page.cleanup();
        }
        text = texts.join('\n\n');
        warnings.push('PDF 的多栏和表格顺序可能变化，请核对经历归属、时间和数字。');
      } catch (error) {
        if (error.name === 'PasswordException') throw new Error('PDF 已加密，请解除密码或导出未加密副本后上传。');
        if (['InvalidPDFException', 'UnknownErrorException'].includes(error.name)) throw new Error('PDF 无法读取，请重新导出或粘贴文字。');
        throw error;
      } finally { await task.destroy(); }
    } else {
      const png = extension === '.png' && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
      const jpg = ['.jpg', '.jpeg'].includes(extension) && bytes.subarray(0, 3).toString('hex') === 'ffd8ff';
      const webp = extension === '.webp' && bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP';
      if (!png && !jpg && !webp) throw new Error('图片格式与扩展名不符，请重新导出为 PNG 或 JPG。');
      const { loadImage, createCanvas } = await import('@napi-rs/canvas');
      const image = await loadImage(bytes);
      if (!image.width || !image.height || image.width * image.height > MAX_PIXELS) throw new Error('图片超过 1200 万像素，请缩小后再上传。');
      const canvas = createCanvas(image.width, image.height);
      const context = canvas.getContext('2d');
      context.fillStyle = '#fff'; context.fillRect(0, 0, image.width, image.height); context.drawImage(image, 0, 0);
      text = await recognize(await canvas.encode('png')); ocrPages = 1;
    }
    text = cleanText(text);
    if (!text) throw new Error('没有读取到简历文字，请上传更清晰的文件，或直接粘贴经历。');
    if (text.length > MAX_RESUME_CHARS) throw new Error('简历文字超过 20,000 字符，请只保留需要练习的经历后上传；本次没有截断或覆盖原背景。');
    if (ocrPages) warnings.push('使用了图片文字识别，姓名、数字和专业名词可能出错；识别结果不代表原文已核实。');
    return { text, pages: ['.doc', '.docx'].includes(extension) ? null : pages, ocrPages, warnings,
      method: ocrPages ? 'local-ocr' : 'text-extraction' };
  } finally { if (ocr) await ocr.terminate(); }
}

process.once('message', async (input) => {
  try { process.send({ result: await parseResume(input) }); }
  catch (error) { process.send({ error: error.message || '简历读取失败，请重新上传或粘贴文字。' }); }
});
