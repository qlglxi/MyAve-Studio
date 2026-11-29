/**
 * IPC · 角色扮演配置（P4-T08）
 *
 * 六条 invoke + 一条只读统计，全部语义化：
 *   roleplay:worldbook        -> 读世界书（没存过就回默认背景）
 *   roleplay:worldbook-save   -> 存世界书（校验失败回 `entries[i].xxx` 字段路径）
 *   roleplay:worldbook-reset  -> 恢复默认背景
 *   roleplay:profile          -> 读用户设定
 *   roleplay:profile-save     -> 存用户设定
 *   roleplay:stickers         -> 读表情包整套
 *   roleplay:stickers-save    -> 存表情包整套
 *   roleplay:voice            -> 这个角色有多少条台词可用（只读统计，读 lines 表）
 *
 * 边界（与 chat.ts 一个规矩）：
 *   · 渲染层只能读整份 / 存整份，说不出"给某一轮拼什么提示词"；
 *   · 校验在 shared/ 里做（有单测），这里只负责把错误**带着字段**往上传；
 *   · 语料是只读的：台词库另有导入流程，这里绝不写 lines。
 */
import { ipcMain } from 'electron'
import { IpcChannel } from '@shared/ipc-channels'
import type {
  RoleplayProfileResult,
  RoleplayStickersResult,
  RoleplayVoiceResult,
  RoleplayWorldbookResult
} from '@shared/chat'
import { DEFAULT_WORLDBOOK_IDS } from '@shared/worldbook'
import {
  countVoiceLines,
  readStickerPacks,
  readUserProfile,
  readWorldbook,
  resetWorldbook,
  saveStickerPacks,
  saveUserProfile,
  saveWorldbook
} from '@main/data/roleplay'
import type { DbContext } from './db'

function describe(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return message.length > 240 ? message.slice(0, 240) : message
}

export function registerRoleplayHandlers(context: DbContext): () => void {
  ipcMain.handle(IpcChannel.RoleplayWorldbook, (): RoleplayWorldbookResult => {
    try {
      if (!context.ok) return { ok: false, error: `世界书现在读不了：数据库没打开（${context.error}）` }
      return { ok: true, entries: readWorldbook(context.handle.db), defaults: [...DEFAULT_WORLDBOOK_IDS] }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.RoleplayWorldbookSave, (_event, input: unknown): RoleplayWorldbookResult => {
    try {
      if (!context.ok) return { ok: false, error: `世界书现在存不了：数据库没打开（${context.error}）` }
      const result = saveWorldbook(context.handle.db, input)
      if (!result.ok) return { ok: false, error: result.error, field: result.field }
      return { ok: true, entries: result.entries, defaults: [...DEFAULT_WORLDBOOK_IDS] }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.RoleplayWorldbookReset, (): RoleplayWorldbookResult => {
    try {
      if (!context.ok) return { ok: false, error: `世界书现在改不了：数据库没打开（${context.error}）` }
      return { ok: true, entries: resetWorldbook(context.handle.db), defaults: [...DEFAULT_WORLDBOOK_IDS] }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.RoleplayProfile, (): RoleplayProfileResult => {
    try {
      if (!context.ok) return { ok: false, error: `用户设定现在读不了：数据库没打开（${context.error}）` }
      return { ok: true, profile: readUserProfile(context.handle.db) }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.RoleplayProfileSave, (_event, input: unknown): RoleplayProfileResult => {
    try {
      if (!context.ok) return { ok: false, error: `用户设定现在存不了：数据库没打开（${context.error}）` }
      const result = saveUserProfile(context.handle.db, input)
      if (!result.ok) return { ok: false, error: result.error, field: result.field }
      return { ok: true, profile: result.profile }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.RoleplayStickers, (): RoleplayStickersResult => {
    try {
      if (!context.ok) return { ok: false, error: `表情包现在读不了：数据库没打开（${context.error}）` }
      return { ok: true, packs: readStickerPacks(context.handle.db) }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.RoleplayStickersSave, (_event, input: unknown): RoleplayStickersResult => {
    try {
      if (!context.ok) return { ok: false, error: `表情包现在存不了：数据库没打开（${context.error}）` }
      return { ok: true, packs: saveStickerPacks(context.handle.db, input) }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.RoleplayVoice, (_event, input: unknown): RoleplayVoiceResult => {
    try {
      if (!context.ok) return { ok: false, error: `语料现在读不了：数据库没打开（${context.error}）` }
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const characterId = Number(payload.characterId)
      if (!Number.isInteger(characterId) || characterId < 1) return { ok: false, error: '角色 id 不对' }
      return { ok: true, total: countVoiceLines(context.handle.db, characterId) }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  return () => {
    ipcMain.removeHandler(IpcChannel.RoleplayWorldbook)
    ipcMain.removeHandler(IpcChannel.RoleplayWorldbookSave)
    ipcMain.removeHandler(IpcChannel.RoleplayWorldbookReset)
    ipcMain.removeHandler(IpcChannel.RoleplayProfile)
    ipcMain.removeHandler(IpcChannel.RoleplayProfileSave)
    ipcMain.removeHandler(IpcChannel.RoleplayStickers)
    ipcMain.removeHandler(IpcChannel.RoleplayStickersSave)
    ipcMain.removeHandler(IpcChannel.RoleplayVoice)
  }
}
