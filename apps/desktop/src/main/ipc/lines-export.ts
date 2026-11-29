/**
 * IPC · 台词导出（P3-T07）
 *
 * 一条 invoke：`lines:export` —— 把**当前筛选**下的台词导出成 txt / csv。
 *
 * 边界（与检索、字幕导入同一条规矩）：
 *   · 渲染层只递「格式 + 筛选条件」，**递不了路径**；保存对话框由主进程弹，
 *     用户名下选哪里就写哪里，主进程只把"写到哪了"回报给界面；
 *   · 条件还是走 @shared/lines 的同一套校验（渲染层来的东西一律不可信）；
 *   · 导多少条由数据层翻页取全（上限 5000），撞上限时如实回报 truncated。
 *
 * 为什么单独一个文件而不塞进 lines.ts：
 *   导出要碰 dialog 与磁盘写入，检索/导入只碰库；分开放，读代码时一眼能看出"哪条通道会落盘"。
 */
import { BrowserWindow, dialog, ipcMain } from 'electron'
import { writeFileSync } from 'node:fs'
import { IpcChannel } from '@shared/ipc-channels'
import { validateLineSearchRequest } from '@shared/lines'
import { exportFileName, reportTable, serializeExport } from '@shared/lines-export'
import type { ExportFormat, ExportMeta, LineExportResult } from '@shared/lines-export'
import { collectExportRows, EXPORT_MAX_ROWS } from '@main/data/lines-export'
import { buildXlsx } from '@main/lines/xlsx'
import type { DbContext } from './db'

/** 把异常收成"给人看的、不含内部细节"的一句话（与其它几条通道一个规矩） */
function describe(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return message.length > 240 ? message.slice(0, 240) : message
}

/** 文件名里那串时间戳：20261020-1530 */
function stampOf(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`
}

export function registerLineExportHandler(context: DbContext): () => void {
  ipcMain.handle(IpcChannel.LinesExport, async (_event, input: unknown): Promise<LineExportResult> => {
    try {
      if (!context.ok) {
        return { ok: false, error: `现在用不了：数据库没打开（${context.error}）` }
      }
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const format: ExportFormat | null =
        payload.format === 'csv'
          ? 'csv'
          : payload.format === 'txt'
            ? 'txt'
            : payload.format === 'xlsx'
              ? 'xlsx'
              : null
      if (!format) return { ok: false, error: '导出格式只支持 txt / csv / xlsx' }

      // 条件还是走同一套校验：渲染层递过来的东西一律不可信
      const checked = validateLineSearchRequest(payload.request)
      if (!checked.ok) return { ok: false, error: checked.error }
      const request = checked.value

      const collected = collectExportRows(context.handle.db, {
        query: request.query,
        series: request.series,
        episodeNo: request.episodeNo,
        characterId: request.characterId
      })
      if (collected.rows.length === 0) {
        return { ok: false, error: '当前筛选下没有台词可以导出（换个条件，或先导入字幕）' }
      }

      const now = new Date()
      const meta: ExportMeta = {
        query: request.query,
        series: request.series,
        episodeNo: request.episodeNo,
        characterName: null,
        exportedAt: now.toLocaleString('zh-CN', { hour12: false }),
        count: collected.rows.length,
        truncated: collected.truncated,
        limit: EXPORT_MAX_ROWS
      }

      const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const options = {
        title: '导出台词',
        buttonLabel: '保存',
        defaultPath: exportFileName(meta, format, stampOf(now)),
        filters:
          format === 'csv'
            ? [{ name: 'CSV 表格', extensions: ['csv'] }]
            : format === 'xlsx'
              ? [{ name: 'Excel 工作簿', extensions: ['xlsx'] }]
              : [{ name: '纯文本', extensions: ['txt'] }]
      }
      const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options)
      if (result.canceled || !result.filePath) return { ok: false, error: '已取消导出' }

      if (format === 'xlsx') {
        // 报表 = 表头 + 数据 + 两行汇总（评审要看的是"多少条、有没有被截断"）
        const table = reportTable(collected.rows)
        table.push([''])
        table.push([
          '合计',
          `${meta.count} 条`,
          '',
          '',
          '',
          '',
          '',
          '',
          meta.truncated ? `已达上限 ${meta.limit} 条，后面的没有导出` : '导出完整'
        ])
        table.push(['导出时间', meta.exportedAt])
        table.push(['导出条件', `${meta.query === '' ? '（空）' : meta.query}`])
        writeFileSync(result.filePath, buildXlsx({ name: '台词报表', rows: table }))
      } else {
        writeFileSync(result.filePath, serializeExport(collected.rows, meta, format), 'utf8')
      }
      return {
        ok: true,
        filePath: result.filePath,
        count: collected.rows.length,
        truncated: collected.truncated,
        format
      }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  return () => {
    ipcMain.removeHandler(IpcChannel.LinesExport)
  }
}
