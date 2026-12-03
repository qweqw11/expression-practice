import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateSync } from 'node:zlib';
import { createCanvas } from '@napi-rs/canvas';
import { extractResume, decodeResumeInput } from './resume.mjs';
import { createAppServer } from './index.mjs';
import { MAX_RESUME_BYTES } from '../shared-resume.js';
import { readFile } from 'node:fs/promises';
import { legacyDoc, layoutPdf, resumeLines } from './fixtures/resume-samples.mjs';

const input = (name, bytes) => ({ name, data: Buffer.from(bytes).toString('base64') });

// Generated fixtures contain no personal resume data.
export function fixturePdf({ pageCount = 1, image = null, chinese = false } = {}) {
  const sample = chinese ? '虚构测试简历。目标岗位产品经理实习。项目为校园活动报名页面优化。我负责用户调研和报名表单设计。访谈三名同学后合并重复字段。未记录耗时，不声称效率提升比例。'
    : 'Fictional resume. Product intern. Interviewed three students. Removed duplicate fields in the event registration form.';
  const lines = [...sample].reduce((all, char, index) => { if (index % 34 === 0) all.push(''); all[all.length - 1] += char; return all; }, []);
  const chineseStream = `BT /F1 12 Tf 50 700 Td ${lines.map((line, i) => `${i ? '0 -24 Td ' : ''}<${Buffer.from(line, 'utf16le').swap16().toString('hex')}> Tj`).join(' ')} ET`;
  const stream = image ? Buffer.from(`q 600 0 0 240 0 0 cm /Im0 Do Q`) : Buffer.from(chinese ? chineseStream : `BT /F1 8 Tf 30 700 Td (${sample}) Tj ET`);
  const objects = [Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from(`<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, i) => `${5 + i} 0 R`).join(' ')}] /Count ${pageCount} >>`),
    Buffer.from(chinese ? `<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [${5 + pageCount} 0 R] >>` : '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
    Buffer.concat([Buffer.from(`<< /Length ${stream.length} >>\nstream\n`), stream, Buffer.from('\nendstream')])];
  for (let i = 0; i < pageCount; i++) objects.push(Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 ${image ? 240 : 800}] /Resources << /Font << /F1 3 0 R >> ${image ? `/XObject << /Im0 ${5 + pageCount} 0 R >>` : ''} >> /Contents 4 0 R >>`));
  if (chinese) objects.push(Buffer.from('<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 0 >> >>'));
  if (image) {
    const rgb = Buffer.alloc(image.width * image.height * 3);
    for (let p = 0; p < image.width * image.height; p++) {
      rgb[p * 3] = image.data[p * 4]; rgb[p * 3 + 1] = image.data[p * 4 + 1]; rgb[p * 3 + 2] = image.data[p * 4 + 2];
    }
    const compressed = deflateSync(rgb);
    objects.push(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`), compressed, Buffer.from('\nendstream')]));
  }
  const chunks = [Buffer.from('%PDF-1.4\n')], offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.concat(chunks).length);
    chunks.push(Buffer.from(`${i + 1} 0 obj\n`), objects[i], Buffer.from('\nendobj\n'));
  }
  const xref = Buffer.concat(chunks).length;
  chunks.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`));
  return Buffer.concat(chunks);
}

function fixtureDocx({ table = false } = {}) {
  const escape = (value) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const para = (value) => `<w:p><w:r><w:t>${escape(value)}</w:t></w:r></w:p>`;
  const body = table ? para(resumeLines[0]) + '<w:tbl>' + resumeLines.slice(1).map((line) => {
    const [label, ...parts] = line.split('：');
    return `<w:tr><w:tc>${para(label)}</w:tc><w:tc>${para(parts.join('：'))}</w:tc></w:tr>`;
  }).join('') + '</w:tbl>' : para('虚构简历：负责用户调研与报名流程设计。');
  const files = {
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  };
  const local = [], central = [];
  let offset = 0;
  for (const [path, content] of Object.entries(files)) {
    const name = Buffer.from(path), data = Buffer.from(content), checksum = crc32(data);
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4);
    header.writeUInt32LE(checksum, 14); header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6);
    entry.writeUInt32LE(checksum, 16); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(data.length, 24); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(offset, 42);
    local.push(header, name, data); central.push(entry, name); offset += header.length + name.length + data.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

function fixtureCanvas() {
  const canvas = createCanvas(1200, 480), ctx = canvas.getContext('2d');
  ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 1200, 480); ctx.fillStyle = 'black';
  ctx.font = '48px "Microsoft YaHei"'; ctx.fillText('项目经历 用户调研', 60, 100);
  ctx.font = '40px Arial'; ctx.fillText('FICTIONAL RESUME', 60, 200); ctx.fillText('Product intern. User research.', 60, 280);
  return canvas;
}

test('简历输入拒绝空文件、超限和非法编码；UTF-8 文字不编写新事实', async () => {
  for (const body of [input('resume.exe', 'x'), input('empty.txt', ''), { name: 'a.txt', data: '!!!!' }, { name: 'a.txt', data: 'A===' }, input('large.txt', Buffer.alloc(MAX_RESUME_BYTES + 1))]) assert.throws(() => decodeResumeInput(body));
  const text = '虚构简历\n产品经理实习\n负责三名同学的访谈。';
  assert.equal((await extractResume(input('resume.txt', text))).text, text);
  await assert.rejects(extractResume(input('long.txt', '字'.repeat(20001))), /20,000/);
  await assert.rejects(extractResume(input('binary.txt', Buffer.from([0xff, 0xfe, 0x00]))), /UTF-8/);
});

test('旧 DOC 保留中文经历、日期、数字和文本框；独立上游 Word 样本也能读取', async () => {
  const result = await extractResume(input('简历.DOC', legacyDoc({ textbox: '另一个文本框：仅负责调研。\r\r' })));
  for (const line of resumeLines) assert.ok(result.text.includes(line), line);
  assert.ok(result.text.indexOf(resumeLines[3]) < result.text.indexOf(resumeLines[5]));
  assert.match(result.text, /【正文文本框】\n另一个文本框：仅负责调研/);
  assert.equal(result.pages, null); assert.equal(result.ocrPages, 0);
  const example = await extractResume(input('example.doc', await readFile(new URL('./fixtures/word-extractor/test01.doc', import.meta.url))));
  assert.match(example.text, /This text has been inserted/); assert.match(example.text, /😀/);
  const boxes = await extractResume(input('textboxes.doc', await readFile(new URL('./fixtures/word-extractor/test16.doc', import.meta.url))));
  assert.match(boxes.text, /Vertical text box added too/); assert.match(boxes.text, /Header box 2/);
  assert.match(boxes.warnings.join(''), /顺序可能不同/);
});

test('旧 DOC 拒绝假后缀、加密、破损和空白内容，不返回部分结果', async () => {
  await assert.rejects(extractResume(input('fake.doc', '<html>not a Word file</html>')), /不是有效的旧版 DOC/);
  await assert.rejects(extractResume(input('fake.doc', fixtureDocx())), /不是有效的旧版 DOC/);
  await assert.rejects(extractResume(input('encrypted.doc', legacyDoc({ encrypted: true }))), /DOC 已加密/);
  const corrupt = legacyDoc(); corrupt.fill(0, 1536, 1568);
  await assert.rejects(extractResume(input('corrupt.doc', corrupt)), /内容损坏/);
  await assert.rejects(extractResume(input('empty.doc', legacyDoc({ text: '\r' }))), /没有读取到/);
});

test('DOCX 表格中的两段经历、日期、职责和数字不遗漏且各自保持顺序', async () => {
  const result = await extractResume(input('table.docx', fixtureDocx({ table: true })));
  const normalized = result.text.replace(/\s/g, '');
  for (const value of ['校园报名表单', '2026.03—2026.05', '访谈3名同学，删除2个重复字段。', '图书检索页面', '2026.06—2026.08', '访谈5名同学，调整4个筛选条件。']) assert.ok(normalized.includes(value), value);
  assert.match(normalized, /校园报名表单.*2026.03—2026.05.*访谈3名同学.*图书检索页面.*2026.06—2026.08.*访谈5名同学/);
});

test('单栏和双栏中文 PDF 样本完整提取两段经历，日期、职责、数字各自跟随对应项目', async () => {
  for (const layout of ['single', 'columns']) {
    const result = await extractResume(input(`${layout}.pdf`, layoutPdf(layout)));
    const normalized = result.text.replace(/\s/g, '');
    assert.match(normalized, /项目甲：校园报名表单.*时间甲：2026.03—2026.05.*职责甲：访谈3名同学，删除2个重复字段。.*项目乙：图书检索页面.*时间乙：2026.06—2026.08.*职责乙：访谈5名同学，调整4个筛选条件。/);
    assert.match(result.warnings.join(''), /多栏和表格顺序可能变化/);
    assert.equal(result.ocrPages, 0);
  }
});

test('首版 JPG、JPEG、PNG 实际识别中文并保留项目数字日期线索，同时提示文字误差', { timeout: 90000 }, async () => {
  const canvas = createCanvas(1500, 900), context = canvas.getContext('2d');
  context.fillStyle = 'white'; context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = 'black'; context.font = '38px "Microsoft YaHei"';
  resumeLines.forEach((line, i) => context.fillText(line, 40, 75 + i * 85));
  for (const extension of ['jpg', 'jpeg', 'png']) {
    const bytes = await canvas.encode(extension === 'png' ? 'png' : 'jpeg');
    const result = await extractResume(input(`resume.${extension}`, bytes));
    const normalized = result.text.replace(/\s/g, '');
    assert.match(normalized, /校园报名表单/); assert.match(normalized, /图书检索页面/);
    assert.match(normalized, /2026.03/); assert.match(normalized, /访谈3名同学/);
    assert.match(normalized, /访谈5名同学/); assert.match(normalized, /调整4个/);
    // OCR is not an exact-text oracle: the fixture can read 筛 as 第. Assert
    // usable project/digit evidence and the required review warning, not 100%
    // transcription accuracy. Record this observed miss in acceptance evidence.
    assert.match(result.warnings.join(''), /可能出错/);
    assert.equal(result.ocrPages, 1);
  }
});

test('真实解析文字 PDF 和 DOCX；拒绝伪装 PDF、伪装 DOCX 和超过六页的 PDF', async () => {
  const pdf = await extractResume(input('fictional.pdf', fixturePdf()));
  assert.match(pdf.text, /Interviewed three students/); assert.equal(pdf.ocrPages, 0); assert.equal(pdf.pages, 1);
  const cjk = await extractResume(input('chinese.pdf', fixturePdf({ chinese: true })));
  assert.match(cjk.text, /用户调研/); assert.match(cjk.text.replace(/\s/g, ''), /不声称效率提升比例/); assert.equal(cjk.ocrPages, 0);
  const docx = await extractResume(input('fictional.docx', fixtureDocx()));
  assert.equal(docx.text, '虚构简历：负责用户调研与报名流程设计。'); assert.equal(docx.pages, null);
  await assert.rejects(extractResume(input('fake.pdf', 'not a pdf')), /有效 PDF/);
  await assert.rejects(extractResume(input('fake.docx', 'not a zip')), /有效 DOCX/);
  await assert.rejects(extractResume(input('long.pdf', fixturePdf({ pageCount: 7 }))), /超过 6 页/);
});

test('本地中英文 OCR 读取真实图片及扫描 PDF，返回待核对提示', { timeout: 90000 }, async () => {
  const canvas = fixtureCanvas();
  const image = await extractResume(input('fictional.png', await canvas.encode('png')));
  assert.match(image.text, /FICTIONAL RESUME/); assert.match(image.text, /项目经历/);
  assert.equal(image.ocrPages, 1); assert.match(image.warnings.join(''), /可能出错/);
  const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  const scan = await extractResume(input('scan.pdf', fixturePdf({ image: data })));
  assert.match(scan.text, /FICTIONAL RESUME/); assert.equal(scan.ocrPages, 1);
  await assert.rejects(extractResume(input('fake.png', 'not an image')), /格式与扩展名不符/);
});

test('取消及超时会结束读取，不交回部分简历内容', async () => {
  const controller = new AbortController();
  const pending = extractResume(input('resume.txt', '虚构简历'), { signal: controller.signal });
  controller.abort(); await assert.rejects(pending, /取消/);
  await assert.rejects(extractResume(input('resume.txt', '虚构简历'), { timeoutMs: 1 }), /超过 2 分钟/);
});

test('上传 API 不依赖模型 Key，拒绝其他来源和非 JSON；同一时刻只解析一份简历', async () => {
  let release;
  const server = createAppServer({ configuredProvider: null, asrKey: '', readResume: async (body) => {
    await new Promise((resolve) => { release = resolve; });
    return { text: '虚构简历', warnings: [], pages: 1, ocrPages: 0 };
  } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/resume`;
  try {
    const request = () => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input('r.txt', '虚构简历')) });
    const badOrigin = await fetch(url, { method: 'POST', headers: { Origin: 'https://other.example', 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(badOrigin.status, 403);
    assert.equal((await fetch(url, { method: 'POST', body: 'x' })).status, 415);
    const first = request();
    while (!release) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal((await request()).status, 429);
    release(); const response = await first;
    assert.equal(response.status, 200); assert.equal((await response.json()).text, '虚构简历');
    assert.equal((await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' })).status, 400);
  } finally { release?.(); await new Promise((resolve) => server.close(resolve)); }
});
