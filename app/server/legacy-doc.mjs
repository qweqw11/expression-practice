import { createRequire } from 'node:module';
import WordExtractor from 'word-extractor';

const require = createRequire(import.meta.url);
const CompoundDocument = require('word-extractor/lib/ole-compound-doc');
const BufferReader = require('word-extractor/lib/buffer-reader');

export async function readLegacyDoc(bytes) {
  if (bytes.length < 512 || bytes.subarray(0, 8).toString('hex') !== 'd0cf11e0a1b11ae1') {
    throw new Error('文件不是有效的旧版 DOC。若文件是网页或 RTF，请用 Word / WPS 另存为 DOCX 或 PDF；修改后缀无效。');
  }
  try {
    // The FIB is inside an OLE stream, not at a fixed file offset. Check its
    // encryption flags before asking the parser to interpret the piece table.
    const compound = await new CompoundDocument(new BufferReader(bytes)).read();
    const stream = compound.stream('WordDocument');
    if (!stream) throw new Error('Missing WordDocument stream');
    const chunks = [];
    let size = 0;
    for await (const chunk of stream) {
      chunks.push(chunk); size += chunk.length;
      if (size >= 32) break;
    }
    const fib = Buffer.concat(chunks);
    if (fib.length < 32 || fib.readUInt16LE(0) !== 0xa5ec) throw new Error('Invalid Word FIB');
    if (fib.readUInt16LE(10) & 0x8100) throw new Error('DOC 已加密，请解除密码后上传，或另存为未加密的 DOCX / PDF。');
    if (fib.readUInt16LE(2) < 0x00c1) throw new Error('DOC 版本早于 Word 97，请用 Word / WPS 另存为 DOCX 或 PDF 后上传。');
    const document = await new WordExtractor().extract(bytes);
    const body = document.getBody({ filterUnicode: false });
    const extras = [
      ['正文文本框', document.getTextboxes({ includeHeadersAndFooters: false, filterUnicode: false })],
      ['页眉页脚', document.getHeaders({ filterUnicode: false })],
      ['页眉页脚文本框', document.getTextboxes({ includeBody: false, filterUnicode: false })],
      ['脚注', document.getFootnotes({ filterUnicode: false })],
      ['尾注', document.getEndnotes({ filterUnicode: false })],
    ].filter(([, text]) => text.trim());
    return {
      text: [body, ...extras.map(([label, text]) => `【${label}】\n${text.trim()}`)].join('\n\n'),
      warnings: ['DOC 已读取正文及可提取的文本框、页眉页脚；图片中的文字未识别。表格、文本框与原页面顺序可能不同，请核对经历、日期和数字。'],
    };
  } catch (error) {
    if (/^DOC (已加密|版本早于)/.test(error.message)) throw error;
    throw new Error('DOC 内容损坏或不是可读取的 Word 文档，请重新导出为 DOCX / PDF；本次没有使用部分读取结果。');
  }
}
