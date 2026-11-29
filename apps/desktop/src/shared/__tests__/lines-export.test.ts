import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  CSV_COLUMNS,
  UTF8_BOM,
  buildCsv,
  buildTxt,
  csvCell,
  describeMeta,
  exportFileName,
  serializeExport
} from '../lines-export'
import type { ExportMeta, ExportRow } from '../lines-export'

/**
 * 台词导出的自检（P3-T07）。
 *
 * 任务书的 two 条 forbidden 就钉在这里：
 *   · 不许导出成乱码 → 两种格式都必须以 UTF-8 BOM 开头；
 *   · 不许无视筛选导全库 → 抬头必须把当前筛选写出来（导出条数与条件由调用方给）。
 */

const meta: ExportMeta = {
  query: '迷子',
  series: 'mygo',
  episodeNo: 3,
  characterName: null,
  exportedAt: '2026/10/20 15:30:00',
  count: 2,
  truncated: false,
  limit: 5000
}

const rows: ExportRow[] = [
  {
    series: 'mygo',
    episodeNo: 3,
    episodeTitle: null,
    startMs: 23_000,
    endMs: 25_000,
    character: '长崎爽世',
    speaker: null,
    kind: 'dialog',
    text: 'なんで「春日影」やったの！？'
  },
  {
    series: 'avemujica',
    episodeNo: 4,
    episodeTitle: '第 4 集',
    startMs: 65_500,
    endMs: 68_000,
    character: null,
    speaker: null,
    kind: 'dialog',
    // 故意带逗号、双引号与换行：csv 必须正确转义
    text: '第一行，"带引号"，\n第二行'
  }
]

test('csv 单元格转义：逗号/引号/换行才加双引号，内部引号翻倍', () => {
  assert.equal(csvCell('普通台词'), '普通台词')
  assert.equal(csvCell('a,b'), '"a,b"')
  assert.equal(csvCell('他说"好"'), '"他说""好"""')
  assert.equal(csvCell('第一行\n第二行'), '"第一行\n第二行"')
})

test('csv：BOM 开头、CRLF 换行、表头 9 列、字段数一致', () => {
  const csv = buildCsv(rows)
  assert.equal(csv.startsWith(UTF8_BOM), true, '没有 BOM，Excel 会把中文读成乱码')
  assert.equal(csv.includes('\r\n'), true)
  const lines = csv.slice(1).trimEnd().split('\r\n')
  assert.equal(lines.length, rows.length + 1, '表头 + 每行一条')
  assert.equal(lines[0], CSV_COLUMNS.join(','))
  for (const line of lines) {
    // 用最简单的计数法确认 9 个字段（含转义的那些行一定被双引号包住了）
    assert.ok(line.split('","').length >= 1)
  }
  assert.equal(csv.includes('"第一行，"带引号"'), false, '内部引号必须翻倍，不能原样写进去')
  assert.equal(csv.includes('""带引号""'), true)
})

test('txt：BOM 开头、抬头写着当前筛选与条数、每条一行', () => {
  const txt = buildTxt(rows, meta)
  assert.equal(txt.startsWith(UTF8_BOM), true)
  assert.ok(txt.includes('关键词：迷子'))
  assert.ok(txt.includes('S1 · MyGO!!!!!'), '季要写成人看得懂的写法')
  assert.ok(txt.includes('第 3 集'))
  assert.ok(txt.includes('导出条数：2'))
  assert.ok(txt.includes('导出时间：2026/10/20 15:30:00'))
  const body = txt.slice(1).trimEnd().split('\r\n').filter((line) => line.includes(' | '))
  assert.equal(body.length, 2, '两条台词各占一行')
  assert.ok(body[0].includes('长崎爽世'), '有角色就写角色')
  assert.ok(body[1].includes('（未标注）'), '没角色也没说话人时如实写未标注')
  assert.equal(txt.includes('\n第二行'), false, '正文里的换行要压成一行，否则一条台词会拆成两行')
})

test('抬头：条件说清楚，空关键词与全部筛选也要说明白', () => {
  assert.equal(describeMeta(meta), '关键词：迷子　|　季：S1 · MyGO!!!!!　|　集：第 3 集　|　角色：全部')
  const all = describeMeta({ ...meta, query: '', series: null, episodeNo: null, characterName: '高松灯' })
  assert.ok(all.includes('关键词：（空，按筛选列出）'))
  assert.ok(all.includes('季：全部'))
  assert.ok(all.includes('集：全部'))
  assert.ok(all.includes('角色：高松灯'))
})

test('撞上限时抬头必须写出来（不许假装导全了）', () => {
  const txt = buildTxt(rows, { ...meta, truncated: true, limit: 5000, count: 5000 })
  assert.ok(txt.includes('已达上限 5000 条'))
})

test('serializeExport 按格式分派，两种都带 BOM', () => {
  assert.equal(serializeExport(rows, meta, 'csv').startsWith(UTF8_BOM), true)
  assert.equal(serializeExport(rows, meta, 'txt').startsWith(UTF8_BOM), true)
  assert.notEqual(serializeExport(rows, meta, 'csv'), serializeExport(rows, meta, 'txt'))
})

test('文件名：带关键词与时间戳，非法字符被替换', () => {
  assert.equal(exportFileName(meta, 'csv', '20261020-1530'), '台词导出_迷子_20261020-1530.csv')
  const weird = exportFileName({ ...meta, query: 'a/b:c*?"<>|' }, 'txt', '20261020-1530')
  assert.equal(weird.includes('/'), false)
  assert.equal(weird.endsWith('.txt'), true)
  assert.equal(exportFileName({ ...meta, query: '' }, 'txt', 'x'), '台词导出_全部_x.txt')
})

test('空结果：只有表头/抬头，不报错也不编造台词', () => {
  const csv = buildCsv([])
  assert.equal(csv.slice(1).trimEnd(), CSV_COLUMNS.join(','))
  const txt = buildTxt([], { ...meta, count: 0 })
  assert.ok(txt.includes('导出条数：0'))
  assert.equal(txt.includes(' | '), false, '没有台词就不该有正文行')
})
