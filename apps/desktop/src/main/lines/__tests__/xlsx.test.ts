import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inflateRawSync } from 'node:zlib'
import { buildXlsx, columnName, crc32, xmlEscape } from '../xlsx'

/**
 * 最小 xlsx 写入器自检（第 7 周「导出报表」）。
 *
 * 不引第三方库，所以得自己证明「写出来的是个能被 Excel 认的 zip」：
 *   1. 文件头是 `PK\x03\x04`，且中央目录里能找到 6 个部件；
 *   2. 解压 sheet1.xml 之后，单元格文字原样在里面（中文不能烂）；
 *   3. 特殊字符被转义 —— 否则一个 `&` 就能让整个工作簿打不开。
 */

/** 把 zip 里每个条目名 → 解压后的文本（只认本地文件头，够自检用） */
function readZip(buf: Buffer): Record<string, string> {
  const out: Record<string, string> = {}
  let offset = 0
  while (offset + 30 <= buf.length) {
    if (buf.readUInt32LE(offset) !== 0x04034b50) break
    const method = buf.readUInt16LE(offset + 8)
    const compSize = buf.readUInt32LE(offset + 18)
    const nameLen = buf.readUInt16LE(offset + 26)
    const extraLen = buf.readUInt16LE(offset + 28)
    const name = buf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8')
    const dataStart = offset + 30 + nameLen + extraLen
    const data = buf.subarray(dataStart, dataStart + compSize)
    out[name] = (method === 8 ? inflateRawSync(data) : data).toString('utf8')
    offset = dataStart + compSize
  }
  return out
}

test('列名：0→A、25→Z、26→AA、701→ZZ', () => {
  assert.equal(columnName(0), 'A')
  assert.equal(columnName(25), 'Z')
  assert.equal(columnName(26), 'AA')
  assert.equal(columnName(701), 'ZZ')
})

test('XML 转义：& < > 引号全部要转，否则工作簿直接打不开', () => {
  assert.equal(xmlEscape('A&B'), 'A&amp;B')
  assert.equal(xmlEscape('<小祥>'), '&lt;小祥&gt;')
  assert.equal(xmlEscape('he said "hi"'), 'he said &quot;hi&quot;')
})

test('crc32：与已知值一致（空串 0、123456789 → cbf43926）', () => {
  assert.equal(crc32(Buffer.from('', 'utf8')), 0)
  assert.equal(crc32(Buffer.from('123456789', 'utf8')), 0xcbf43926)
})

test('生成的 xlsx 是一个 zip，含 6 个必需部件', () => {
  const buf = buildXlsx({ name: '台词报表', rows: [['季', '台词'], ['MyGO', '小祥']] })
  assert.equal(buf.subarray(0, 4).toString('hex'), '504b0304', '必须以 PK\\x03\\x04 开头')
  const entries = readZip(buf)
  for (const name of [
    '[Content_Types].xml',
    '_rels/.rels',
    'xl/workbook.xml',
    'xl/_rels/workbook.xml.rels',
    'xl/styles.xml',
    'xl/worksheets/sheet1.xml'
  ]) {
    assert.ok(entries[name], `缺少部件：${name}`)
  }
})

test('单元格文字原样落在 sheet1 里（中文不能烂）', () => {
  const buf = buildXlsx({ name: '台词报表', rows: [['季', '台词'], ['MyGO', '小祥 你没事吧']] })
  const sheet = readZip(buf)['xl/worksheets/sheet1.xml']
  assert.ok(sheet.includes('MyGO'))
  assert.ok(sheet.includes('小祥 你没事吧'))
  assert.ok(sheet.includes('台词'))
})

test('表头走加粗样式（s=1），数据行走普通样式（s=0）', () => {
  const buf = buildXlsx({ name: 'S', rows: [['表头'], ['数据']] })
  const sheet = readZip(buf)['xl/worksheets/sheet1.xml']
  assert.ok(/<c r="A1" s="1"/.test(sheet), '表头应当 s=1')
  assert.ok(/<c r="A2" s="0"/.test(sheet), '数据行应当 s=0')
})

test('数字按数值写、文本按 inlineStr 写（Excel 才能求和）', () => {
  const buf = buildXlsx({ name: 'S', rows: [['条数', '备注'], [12, '二']] })
  const sheet = readZip(buf)['xl/worksheets/sheet1.xml']
  assert.ok(sheet.includes('<c r="A2" s="0"><v>12</v></c>'))
  assert.ok(sheet.includes('t="inlineStr"'))
})

test('特殊字符进表格也不会破坏 XML', () => {
  const buf = buildXlsx({ name: 'S', rows: [['台词'], ['A&B <test> "x"']] })
  const sheet = readZip(buf)['xl/worksheets/sheet1.xml']
  assert.ok(sheet.includes('A&amp;B &lt;test&gt; &quot;x&quot;'))
  assert.equal(sheet.includes('A&B'), false)
})
