const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { once } = require('node:events');
const { createRequire } = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ExcelJS = require('exceljs');

async function assertWorkbook(buffer) {
  const read = new ExcelJS.Workbook();
  await read.xlsx.load(buffer);
  const sheet = read.getWorksheet('Members');
  assert.equal(sheet.getCell('A2').value, 'Ada Ọlá');
  assert.equal(sheet.getCell('B2').value, 1250.5);
  assert.equal(sheet.getCell('B2').numFmt, '#,##0.00');
}

test('patched archive dependencies preserve XLSX write/read and cell formats', async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Members');
  sheet.addRows([
    ['Name', 'Giving'],
    ['Ada Ọlá', 1250.5],
  ]);
  sheet.getCell('B2').numFmt = '#,##0.00';
  await assertWorkbook(await book.xlsx.writeBuffer());
});

test('patched archive dependencies preserve streaming XLSX exports', async () => {
  const stream = new PassThrough();
  const chunks = [];
  stream.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
  const ended = once(stream, 'end');
  const book = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream,
    useStyles: true,
    useSharedStrings: true,
  });
  const sheet = book.addWorksheet('Members');
  sheet.addRow(['Name', 'Giving']).commit();
  const row = sheet.addRow(['Ada Ọlá', 1250.5]);
  row.getCell(2).numFmt = '#,##0.00';
  row.commit();
  sheet.commit();
  await book.commit();
  await ended;
  await assertWorkbook(Buffer.concat(chunks));
});

test('archive glob honours absolute ignores inside a directory containing braces', () => {
  const excel = createRequire(require.resolve('exceljs'));
  const archive = createRequire(excel.resolve('archiver'));
  const utils = createRequire(archive.resolve('archiver-utils'));
  const { globSync } = utils('glob');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'belivrhq-glob-check-'));
  try {
    const cwd = path.join(directory, 'tenant{one,two}');
    fs.mkdirSync(cwd);
    fs.writeFileSync(path.join(cwd, 'keep.txt'), 'fixture');
    fs.writeFileSync(path.join(cwd, 'skip.log'), 'excluded fixture');
    const files = globSync('**/*', { cwd, root: cwd, ignore: ['/skip.log'] });
    assert.ok(files.includes('keep.txt'));
    assert.ok(!files.includes('skip.log'));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
