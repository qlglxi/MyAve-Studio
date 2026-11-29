/**
 * IPC · 主题通道（P2-T05）
 *
 * 三条 invoke + 一条"主进程推给渲染层"的通知：
 *   theme:get             -> ThemeResult        读库里存的主题
 *   theme:set             -> ThemeResult        写主题（值过白名单校验）
 *   theme:shortcut-status -> ThemeShortcutStatus 全局快捷键到底注册上没有
 *   theme:toggle          -> (无返回值)          主进程按下全局快捷键 → 通知渲染层切换
 *
 * 边界（和 db 那几条一个规矩）：**没有 key / SQL / 路径参数**。
 * 渲染层只能说"给我主题" / "把主题设成 mygo 或 mujica"，说不出"写哪个键"。
 */
import { ipcMain } from 'electron'
import { IpcChannel } from '@shared/ipc-channels'
import { isThemeName, type ThemeName } from '@shared/theme'
import type { ThemeResult, ThemeLinkageResult, ThemeShortcutStatus } from '@shared/types'
import { isLinkableItem, NO_CUSTOM_THEME, readTheme, readThemeLinkage, setActiveCustomTheme, writeTheme } from '@main/data'
import type { LinkableItem } from '@main/data'
import type { DbContext } from './db'

/** 快捷键状态由壳层在注册后填进来（没注册过就是 unavailable + 原因） */
export interface ThemeShortcutRegistry {
  status: () => ThemeShortcutStatus
}

/**
 * 三合一联动的桥（P2-T08）。壳层负责把"背景图 / 音乐运行时 + 库"装配进来，
 * 这个文件只管转发 —— 于是联动逻辑本身（main/theme/linkage.ts）能在普通 node 里自检。
 */
export interface ThemeLinkageBridge {
  /** 切主题之后同步两个媒体项（返回每项结果，供日志与自检） */
  onThemeChanged: (theme: ThemeName) => { background: string; audio: string }
  /** 读两个开关 */
  read: () => Record<LinkableItem, boolean>
  /** 改一个开关（恢复联动时立刻套用当前主题那一套），返回改完之后的两个开关 */
  set: (item: LinkableItem, linked: boolean) => Record<LinkableItem, boolean>
}

/** 联动不可用时（库没起来）的兜底：一切保持"跟随"，什么也不做。 */
function noopBridge(): ThemeLinkageBridge {
  const both = { background: true, audio: true }
  return {
    onThemeChanged: () => ({ background: 'unavailable', audio: 'unavailable' }),
    read: () => ({ ...both }),
    set: () => ({ ...both })
  }
}

/** 把任意异常收成"给人看的、不含内部细节"的一句话 */
function describe(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  // 路径 / SQL 之类只可能来自内部错误，界面只需要知道"没存上"
  return message.length > 200 ? message.slice(0, 200) : message
}

function requireDb(context: DbContext) {
  if (!context.ok) throw new Error(`数据库未就绪，主题读写不可用：${context.error}`)
  return context.handle.db
}

export function registerThemeHandlers(
  context: DbContext,
  shortcut: ThemeShortcutRegistry,
  linkage: ThemeLinkageBridge = noopBridge()
): () => void {
  ipcMain.handle(IpcChannel.GetTheme, (): ThemeResult => {
    try {
      return { ok: true, theme: readTheme(requireDb(context)) }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.SetTheme, (_event, theme: unknown): ThemeResult => {
    if (!isThemeName(theme)) {
      return { ok: false, error: '主题名不认识（只能是 mygo 或 mujica）' }
    }
    try {
      const saved = writeTheme(requireDb(context), theme as ThemeName)
      // 选内置主题 = **退出自定义配色方案**（P2-T09）。
      // 不这么做的话，自定义方案的颜色会一直盖在 `<html>` 的 style 上，
      // 主人点了「MyGO 白天」却几乎没变化 —— 那是"点了没反应"的经典来源。
      setActiveCustomTheme(requireDb(context), NO_CUSTOM_THEME)
      // 三合一联动（P2-T08）：主题写进去之后再同步背景图与音乐。
      // **顺序不能反**：主题是真相源，媒体是它的投影；而且同步失败不影响主题已切换这件事
      //（syncMediaToTheme 自己不抛错，只如实回报每项结果）。
      const outcome = linkage.onThemeChanged(saved)
      process.stdout.write('THEME_LINKAGE ' + JSON.stringify({ theme: saved, ...outcome }) + '\n')
      return { ok: true, theme: saved }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.ThemeShortcutStatus, (): ThemeShortcutStatus => shortcut.status())

  ipcMain.handle(IpcChannel.ThemeLinkage, (): ThemeLinkageResult => {
    try {
      // 用库里的值做一次交叉校验（读不出就是库没就绪，交给桥的 read 兜底）
      readThemeLinkage(requireDb(context))
      return { ok: true, linkage: linkage.read() }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.ThemeSetLinkage, (_event, item: unknown, linked: unknown): ThemeLinkageResult => {
    if (!isLinkableItem(item)) return { ok: false, error: '要改的是哪一项？只认 background / audio' }
    if (typeof linked !== 'boolean') return { ok: false, error: '联动开关只能是 true / false' }
    try {
      requireDb(context)
      const next = linkage.set(item, linked)
      process.stdout.write('THEME_LINKAGE_SET ' + JSON.stringify({ item, linked, linkage: next }) + '\n')
      return { ok: true, linkage: next }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  return () => {
    ipcMain.removeHandler(IpcChannel.GetTheme)
    ipcMain.removeHandler(IpcChannel.SetTheme)
    ipcMain.removeHandler(IpcChannel.ThemeShortcutStatus)
    ipcMain.removeHandler(IpcChannel.ThemeLinkage)
    ipcMain.removeHandler(IpcChannel.ThemeSetLinkage)
  }
}
