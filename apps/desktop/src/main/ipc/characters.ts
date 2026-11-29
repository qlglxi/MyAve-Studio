/**
 * IPC · 角色管理（P4-T04 自建表单 / P4-T06 导入导出）
 *
 * 六条 invoke：
 *   characters:list   -> 角色列表（不含人设全文）
 *   characters:read   -> 读一条完整记录（编辑表单要人设，另走这条）
 *   characters:save   -> 建 / 改一个角色（校验失败回"哪个字段错了"）
 *   characters:delete -> 删自建角色（内置的不许删）
 *   characters:import -> 打开选择器 → 解析 JSON → 逐张导入（坏的那张只记不写）
 *   characters:export -> 打开保存框 → 写 JSON（单卡或全部）
 *
 * 边界：渲染层说不出路径（两个对话框都由主进程弹），也说不出"写哪张表"。
 * 未知字段由数据层存进 settings（character.extra.<slug>），导出时拼回去，不静默丢。
 */
import { BrowserWindow, dialog, ipcMain } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { IpcChannel } from '@shared/ipc-channels'
import { parseCharacterFile } from '@shared/characters'
import { buildAiDraftPrompt } from '@shared/character-wizard'
import type { AiDraftField, AiDraftResult } from '@shared/character-wizard'
import type {
  CharacterDraftResult,
  CharacterExportResult,
  CharacterImportResult,
  CharacterOkResult,
  CharactersResult
} from '@shared/characters'
import {
  CharacterFieldError,
  deleteCharacter,
  exportCharacterCards,
  importCharacterCards,
  listCharacterRows,
  readCharacterRecord,
  saveCharacter
} from '@main/data/characters'
import type { DbContext } from './db'
import type { AiService } from '@main/ai/service'

function describe(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return message.length > 240 ? message.slice(0, 240) : message
}

/** 一次最多导入多少张卡（防手滑选了个巨大的文件） */
const MAX_IMPORT_CARDS = 500

export function registerCharacterHandlers(
  context: DbContext,
  /** AI 辅助（P4-T05）：没配置时回 configured=false，界面置灰但向导照常可用 */
  getAi: () => AiService | null = () => null
): () => void {
  ipcMain.handle(IpcChannel.CharactersList, (): CharactersResult => {
    try {
      if (!context.ok) return { ok: false, error: `现在用不了：数据库没打开（${context.error}）` }
      return { ok: true, characters: listCharacterRows(context.handle.db) }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.CharactersRead, (_event, input: unknown) => {
    try {
      if (!context.ok) return { ok: false, error: `现在用不了：数据库没打开（${context.error}）` }
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const id = Number(payload.id)
      if (!Number.isInteger(id) || id < 1) return { ok: false, error: '角色 id 不对' }
      const record = readCharacterRecord(context.handle.db, id)
      if (!record) return { ok: false, error: '这个角色不在了' }
      return { ok: true, record }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.CharactersSave, (_event, input: unknown): CharacterDraftResult => {
    try {
      if (!context.ok) return { ok: false, error: `现在用不了：数据库没打开（${context.error}）` }
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const slug = saveCharacter(context.handle.db, payload.draft)
      return { ok: true, characters: listCharacterRows(context.handle.db), savedSlug: slug }
    } catch (err: unknown) {
      if (err instanceof CharacterFieldError) {
        return { ok: false, error: err.message, field: err.field }
      }
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.CharactersDelete, (_event, input: unknown): CharacterOkResult => {
    try {
      if (!context.ok) return { ok: false, error: `现在用不了：数据库没打开（${context.error}）` }
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const id = Number(payload.id)
      if (!Number.isInteger(id) || id < 1) return { ok: false, error: '角色 id 不对' }
      const removed = deleteCharacter(context.handle.db, id)
      if (!removed) return { ok: false, error: '这个角色不在了（可能已经删过）' }
      return { ok: true, characters: listCharacterRows(context.handle.db) }
    } catch (err: unknown) {
      if (err instanceof CharacterFieldError) return { ok: false, error: err.message }
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.CharactersImport, async (): Promise<CharacterImportResult> => {
    try {
      if (!context.ok) return { ok: false, error: `现在用不了：数据库没打开（${context.error}）` }
      const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const options = {
        title: '选择角色卡 JSON',
        buttonLabel: '导入',
        properties: ['openFile'] as Array<'openFile'>,
        filters: [
          { name: '角色卡 JSON', extensions: ['json'] },
          { name: '所有文件', extensions: ['*'] }
        ]
      }
      const picked = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
      if (picked.canceled || picked.filePaths.length === 0) {
        return { ok: false, error: '没有选择文件（已取消）' }
      }
      const filePath = picked.filePaths[0]
      let text: string
      try {
        text = readFileSync(filePath, 'utf8')
      } catch (err: unknown) {
        return { ok: false, error: `读不了这个文件：${describe(err)}` }
      }
      const parsed = parseCharacterFile(text)
      if (!parsed.ok) return { ok: false, error: parsed.error }
      if (parsed.cards.length === 0) {
        return { ok: false, error: `「${basename(filePath)}」里没有角色数据` }
      }
      if (parsed.cards.length > MAX_IMPORT_CARDS) {
        return { ok: false, error: `一次最多导入 ${MAX_IMPORT_CARDS} 张卡（这个文件有 ${parsed.cards.length} 张）` }
      }
      const report = importCharacterCards(context.handle.db, parsed.cards)
      return { ok: true, report, characters: listCharacterRows(context.handle.db) }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.CharactersExport, async (_event, input: unknown): Promise<CharacterExportResult> => {
    try {
      if (!context.ok) return { ok: false, error: `现在用不了：数据库没打开（${context.error}）` }
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const rawIds = Array.isArray(payload.ids) ? payload.ids : []
      const ids = rawIds
        .map((value) => Number(value))
        .filter((value) => Number.isInteger(value) && value >= 1)
      const cards = exportCharacterCards(context.handle.db, ids.length > 0 ? ids : undefined)
      if (cards.length === 0) return { ok: false, error: '没有可导出的角色' }

      const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const options = {
        title: '导出角色卡',
        buttonLabel: '保存',
        defaultPath: cards.length === 1 ? `角色卡-${cards[0].slug}.json` : `角色卡-全部-${cards.length}张.json`,
        filters: [{ name: '角色卡 JSON', extensions: ['json'] }]
      }
      const picked = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options)
      if (picked.canceled || !picked.filePath) return { ok: false, error: '已取消导出' }

      const body = cards.length === 1 ? cards[0] : cards
      writeFileSync(picked.filePath, `${JSON.stringify(body, null, 2)}\n`, 'utf8')
      return { ok: true, filePath: picked.filePath, count: cards.length }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  /*
   * 角色制造站的 AI 辅助（P4-T05）。
   * 只回**文本**，不落库 —— 任务书明令禁止"AI 生成结果直接入库"，
   * 结果填进向导表单，主人改完点保存才会写库。
   */
  ipcMain.handle(IpcChannel.CharactersAiDraft, async (_event, input: unknown): Promise<AiDraftResult> => {
    try {
      const gateway = getAi()?.currentGateway() ?? null
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const allowed: AiDraftField[] = ['persona', 'tone', 'greeting', 'exampleDialogue']
      const field = typeof payload.field === 'string' && (allowed as string[]).includes(payload.field)
        ? (payload.field as AiDraftField)
        : null
      if (field === null) return { ok: false, configured: gateway !== null, error: '我不清楚要写哪一段（人设 / 语气 / 开场白 / 示例对话）' }
      if (gateway === null) {
        return {
          ok: false,
          configured: false,
          error: '还没配好 AI 接口：到「设置中心」填一份配置（地址 + 模型 + 密钥）并点「用它」，之后这个按钮就能用了。向导的其它步骤不受影响。'
        }
      }

      const prompt = buildAiDraftPrompt({
        field,
        name: typeof payload.name === 'string' ? payload.name : '',
        current: typeof payload.current === 'string' ? payload.current : ''
      })

      const result = await gateway.complete({
        messages: [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user }
        ],
        temperature: 0.9
      })
      if (!result.ok) {
        return { ok: false, configured: true, error: `这次没写出来：${describe(result.error.message)}` }
      }
      const text = result.value.content.trim()
      if (text === '') return { ok: false, configured: true, error: '对方返回了空内容，再点一次试试' }
      return { ok: true, configured: true, text }
    } catch (err: unknown) {
      return { ok: false, configured: Boolean(getAi()?.currentGateway()), error: describe(err) }
    }
  })

  return () => {
    ipcMain.removeHandler(IpcChannel.CharactersAiDraft)
    ipcMain.removeHandler(IpcChannel.CharactersList)
    ipcMain.removeHandler(IpcChannel.CharactersRead)
    ipcMain.removeHandler(IpcChannel.CharactersSave)
    ipcMain.removeHandler(IpcChannel.CharactersDelete)
    ipcMain.removeHandler(IpcChannel.CharactersImport)
    ipcMain.removeHandler(IpcChannel.CharactersExport)
  }
}
