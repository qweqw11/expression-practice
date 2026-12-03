// Generated fictional data, never copied from a personal resume.
export const resumeLines = [
  '虚构测试简历',
  '目标岗位：产品经理实习',
  '项目甲：校园报名表单',
  '时间甲：2026.03—2026.05',
  '职责甲：访谈3名同学，删除2个重复字段。',
  '项目乙：图书检索页面',
  '时间乙：2026.06—2026.08',
  '职责乙：访谈5名同学，调整4个筛选条件。',
  '没有记录效率提升比例。',
];

// Layout fixtures contain two distinguishable projects so a test can detect
// missing dates, swapped responsibilities, or lost digits after extraction.
export function layoutPdf(layout = 'single') {
  const left = resumeLines.slice(2, 5), right = resumeLines.slice(5, 8);
  const cells = layout === 'columns'
    ? [...left.map((text, i) => ({ text, x: 30, y: 650 - i * 26 })), ...right.map((text, i) => ({ text, x: 330, y: 650 - i * 26 }))]
    : resumeLines.map((text, i) => ({ text, x: 30, y: 730 - i * 26 }));
  const commands = cells.map(({ text, x, y }) => `BT /F1 9 Tf ${x} ${y} Td <${Buffer.from(text, 'utf16le').swap16().toString('hex')}> Tj ET`).join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 650 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [5 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 0 >> >>',
    `<< /Length ${Buffer.byteLength(commands)} >>\nstream\n${commands}\nendstream`,
  ];
  const chunks = [Buffer.from('%PDF-1.4\n')], offsets = [];
  objects.forEach((object, index) => { offsets.push(Buffer.concat(chunks).length); chunks.push(Buffer.from(`${index + 1} 0 obj\n${object}\nendobj\n`)); });
  const xref = Buffer.concat(chunks).length;
  chunks.push(Buffer.from(`xref\n0 7\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`));
  return Buffer.concat(chunks);
}

// Minimal Word 97 Unicode piece table in an OLE compound container. This is
// a generated parser fixture, not evidence of a Word/WPS layout round trip.
export function legacyDoc({ text = resumeLines.join('\r') + '\r', textbox = '', encrypted = false } = {}) {
  const header = Buffer.alloc(512);
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(header);
  header.writeUInt16LE(0x003e, 24); header.writeUInt16LE(3, 26); header.writeUInt16LE(0xfffe, 28);
  header.writeUInt16LE(9, 30); header.writeUInt16LE(6, 32); header.writeUInt32LE(1, 44);
  header.writeUInt32LE(1, 48); header.writeUInt32LE(4096, 56);
  header.writeInt32LE(-2, 60); header.writeInt32LE(-2, 68);
  for (let i = 0; i < 109; i++) header.writeInt32LE(i ? -1 : 0, 76 + i * 4);
  const fat = Buffer.alloc(512, 0xff); fat.writeInt32LE(-3, 0); fat.writeInt32LE(-2, 4);
  for (let i = 2; i < 18; i++) fat.writeInt32LE(i === 9 || i === 17 ? -2 : i + 1, i * 4);
  const directory = Buffer.alloc(512);
  function entry(index, name, type, sector, length, right = -1, child = -1) {
    const pos = index * 128;
    directory.write(name + '\0', pos, 'utf16le'); directory.writeUInt16LE((name.length + 1) * 2, pos + 64);
    directory.writeUInt8(type, pos + 66); directory.writeUInt8(1, pos + 67);
    directory.writeInt32LE(-1, pos + 68); directory.writeInt32LE(right, pos + 72); directory.writeInt32LE(child, pos + 76);
    directory.writeInt32LE(sector, pos + 116); directory.writeUInt32LE(length, pos + 120);
  }
  entry(0, 'Root Entry', 5, -2, 0, -1, 1);
  entry(1, 'WordDocument', 2, 2, 4096, 2);
  entry(2, '1Table', 2, 10, 4096);
  const word = Buffer.alloc(4096), table = Buffer.alloc(4096);
  const fullText = text + textbox;
  if (Buffer.byteLength(fullText, 'utf16le') > 3072) throw new Error('Fixture text exceeds allocated stream');
  word.writeUInt16LE(0xa5ec, 0); word.writeUInt16LE(0x00c1, 2); word.writeUInt16LE(encrypted ? 0x0300 : 0x0200, 10);
  word.writeUInt32LE(1024, 24); word.writeUInt32LE(1024 + fullText.length * 2, 28);
  word.writeUInt16LE(14, 32); word.writeUInt16LE(22, 62); word.writeUInt32LE(text.length, 0x4c);
  word.writeUInt32LE(textbox.length, 0x64); word.writeUInt16LE(93, 152);
  word.writeUInt32LE(0, 0x1a2); word.writeUInt32LE(21, 0x1a6);
  word.write(fullText, 1024, 'utf16le');
  table.writeUInt8(2, 0); table.writeUInt32LE(16, 1); table.writeUInt32LE(0, 5);
  table.writeUInt32LE(fullText.length, 9); table.writeUInt32LE(1024, 15);
  return Buffer.concat([header, fat, directory, word, table]);
}
