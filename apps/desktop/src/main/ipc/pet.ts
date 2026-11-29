/**
 * IPC · 桌宠台词气泡（DP-04）
 *
 * 两条 invoke：
 *   pet:quote  -> 抽一句"这只桌宠自己的"台词（免打扰时段直接静默）
 *   pet:reveal -> 点击气泡：把主窗口叫到前面，并让它把台词库定位到那一条
 *
 * 规矩：
 *   · 抽台词只在主进程做（渲染层不碰数据库）；
 *   · 免打扰时段**返回 null 而不是报错** —— 静默是正常状态，不是失败；
 *   · 台词库为空时也返回 null + 原因，界面上什么都不显示（红线：不许编台词）。
 */
import { BrowserWindow, ipcMain, screen } from 'electron'
import { IpcChannel } from '@shared/ipc-channels'
import { isQuietTime } from '@shared/pet-quotes'
import type { PetQuoteResult } from '@shared/pet-quotes'
import { computeDragPosition, snapPosition } from '@shared/pet-drag'
import type { PetSettings, PetSettingsResult } from '@shared/pet-settings'
import { pickQuote, readPetCharacterSlug, readQuietHours } from '@main/pet/quotes'
import { readPetSettings, resetPetSettings, writePetSettings } from '@main/data/pet-settings'
import { resolvePetChatTarget } from '@main/pet/actions'
import type { DbContext } from './db'

/** 桌宠创建时的基准尺寸（320×480）；缩放是在这上面乘的 */
const PET_BASE_SIZE = { width: 320, height: 480 }

/** 把设置应用到窗口上（即时生效；窗口不在就跳过） */
function applyPetSettings(win: BrowserWindow | null, settings: PetSettings): void {
  if (!win || win.isDestroyed()) return
  win.setAlwaysOnTop(settings.alwaysOnTop)
  win.setOpacity(settings.opacity)
  win.setIgnoreMouseEvents(settings.clickThrough, { forward: true })
  const width = Math.round(PET_BASE_SIZE.width * settings.scale)
  const height = Math.round(PET_BASE_SIZE.height * settings.scale)
  const bounds = win.getBounds()
  if (bounds.width !== width || bounds.height !== height) {
    win.setSize(width, height, false)
  }
  if (settings.enabled) {
    if (!win.isVisible()) win.showInactive()
  } else if (win.isVisible()) {
    win.hide()
  }
}

/** 主窗口能切去的页面（白名单；渲染层说不出第四个之外的路径） */
const PET_PAGES = ['chat', 'lines', 'theme', 'workbench', 'settings'] as const
type PetPage = (typeof PET_PAGES)[number]

function isPetPage(value: unknown): value is PetPage {
  return typeof value === 'string' && (PET_PAGES as readonly string[]).includes(value)
}

/** 桌宠窗口（标题 MyAvePet 的那扇） */
function petWindow(): BrowserWindow | null {
  return (
    BrowserWindow.getAllWindows().find((window) => !window.isDestroyed() && window.getTitle() === 'MyAvePet') ?? null
  )
}

/**
 * 把"设置变了"推给桌宠窗口，让它立刻按新设置重画。
 *
 * 为什么必须有这一步：`applyPetSettings()` 能改窗口的透明度/大小/置顶/穿透，
 * 但**改不了窗口里画的是谁** —— 立绘换不换是渲染层 `applyFigure()` 的事。
 * 少了这次推送，切角色只能等下一轮台词轮询（默认 60 秒）才生效，
 * 而 `enabled=false` 时轮询压根不跑，于是永远停在上一张图上。
 *
 * 窗口还在加载（webContents 未 ready）时 send 会被丢掉，这没关系：
 * 渲染层启动时自己会读一次设置，两条路径互为备份。
 */
function notifyPetSettings(settings: PetSettings): void {
  const win = petWindow()
  if (!win || win.isDestroyed()) return
  if (win.webContents.isDestroyed() || win.webContents.isLoading()) return
  win.webContents.send(IpcChannel.PetSettingsChanged, settings)
}

/** 拖拽会话的状态（按下时的鼠标屏幕坐标与窗口位置） */
interface DragSession {
  pointerStart: { x: number; y: number }
  windowStart: { x: number; y: number }
  workArea: { x: number; y: number; width: number; height: number }
}
let dragSession: DragSession | null = null

function describe(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return message.length > 240 ? message.slice(0, 240) : message
}

/** 主窗口（标题不是 MyAvePet 的那扇） */
function mainWindow(): BrowserWindow | null {
  return (
    BrowserWindow.getAllWindows().find((window) => !window.isDestroyed() && window.getTitle() !== 'MyAvePet') ?? null
  )
}

export interface PetWindowBridge {
  /** 主窗口不在时新建一扇（由壳层实现；探针里可以传假的） */
  ensureMainWindow: () => BrowserWindow | null
  /** 陪伴提醒调度器（DP-07）：桌面陪伴的"我知道了"要回写它的计时 */
  getReminderScheduler?: () => { acknowledge: (kind: 'sit' | 'water') => void } | null
}

export function registerPetHandlers(
  context: DbContext,
  bridge: PetWindowBridge,
  now: () => Date = () => new Date()
): () => void {
  ipcMain.handle(IpcChannel.PetQuote, (): PetQuoteResult => {
    try {
      if (!context.ok) return { ok: false, error: `桌宠现在读不到台词：数据库没打开（${context.error}）` }
      const db = context.handle.db
      const quiet = readQuietHours(db)
      if (isQuietTime(now(), quiet)) {
        return { ok: true, quote: null, quiet: true, reason: `现在是免打扰时段（${quiet.startHour}:00–${quiet.endHour}:00）` }
      }
      const slug = readPetCharacterSlug(db)
      const { quote, reason } = pickQuote(db, slug)
      return { ok: true, quote, quiet: false, reason }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.PetReveal, (_event, input: unknown): { ok: true } | { ok: false; error: string } => {
    try {
      if (!context.ok) return { ok: false, error: `现在用不了：数据库没打开（${context.error}）` }
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const lineId = Number(payload.lineId)
      if (!Number.isInteger(lineId) || lineId < 1) return { ok: false, error: '台词 id 不对' }

      const row = context.handle.db
        .prepare(
          `SELECT l.text AS text, e.series AS series, e.episode_no AS episode_no
             FROM lines l JOIN episodes e ON e.id = l.episode_id
            WHERE l.id = ?`
        )
        .get(lineId) as { text: string; series: string; episode_no: number } | undefined
      if (!row) return { ok: false, error: '这条台词不在了（可能被重新导入覆盖了）' }

      const window = mainWindow()
      if (!window) return { ok: false, error: '主窗口不在（可能已经关掉了）' }
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
      window.webContents.send(IpcChannel.LinesReveal, {
        lineId,
        text: row.text,
        series: row.series,
        episodeNo: Number(row.episode_no)
      })
      return { ok: true }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.PetDrag, (_event, input: unknown): { ok: true; snappedTo?: string | null } | { ok: false; error: string } => {
    try {
      const win = petWindow()
      if (!win) return { ok: false, error: '桌宠窗口不在' }
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const phase = payload.phase
      const screenX = Number(payload.screenX)
      const screenY = Number(payload.screenY)
      if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) {
        return { ok: false, error: '鼠标坐标不对' }
      }

      if (phase === 'start') {
        const bounds = win.getBounds()
        dragSession = {
          pointerStart: { x: screenX, y: screenY },
          windowStart: { x: bounds.x, y: bounds.y },
          workArea: screen.getDisplayNearestPoint({ x: screenX, y: screenY }).workArea
        }
        return { ok: true }
      }

      if (!dragSession) return { ok: false, error: '拖拽还没开始' }
      const bounds = win.getBounds()

      if (phase === 'move') {
        const next = computeDragPosition({
          windowStart: dragSession.windowStart,
          pointerStart: dragSession.pointerStart,
          pointerNow: { x: screenX, y: screenY },
          workArea: dragSession.workArea,
          windowSize: { width: bounds.width, height: bounds.height }
        })
        win.setPosition(next.x, next.y, false)
        return { ok: true }
      }

      if (phase === 'end') {
        const snapped = snapPosition({
          position: { x: bounds.x, y: bounds.y },
          size: { width: bounds.width, height: bounds.height },
          workArea: dragSession.workArea
        })
        win.setPosition(snapped.x, snapped.y, false)
        dragSession = null
        return { ok: true, snappedTo: snapped.snappedTo }
      }

      return { ok: false, error: `不认识的拖拽阶段：${String(phase)}` }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.PetOpenPage, (_event, input: unknown): { ok: true } | { ok: false; error: string } => {
    try {
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      if (!isPetPage(payload.page)) {
        return { ok: false, error: `只能打开这几页：${PET_PAGES.join(' / ')}` }
      }
      const window = mainWindow()
      if (!window) return { ok: false, error: '主窗口不在（可能已经关掉了）' }
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
      window.webContents.send(IpcChannel.Navigate, { page: payload.page })
      return { ok: true }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.PetHide, (): { ok: true } | { ok: false; error: string } => {
    try {
      const win = petWindow()
      if (!win) return { ok: false, error: '桌宠窗口不在' }
      win.hide()
      return { ok: true }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.PetClickThrough, (_event, input: unknown): { ok: true; enabled: boolean } | { ok: false; error: string } => {
    try {
      const win = petWindow()
      if (!win) return { ok: false, error: '桌宠窗口不在' }
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const enabled = payload.enabled === true
      // forward: true —— 穿透后仍然把鼠标移动转发进来，将来做"悬停淡出"用得上
      win.setIgnoreMouseEvents(enabled, { forward: true })
      return { ok: true, enabled }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.PetCompanionAck, (_event, input: unknown): { ok: true } | { ok: false; error: string } => {
    try {
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const kind = payload.kind === 'water' ? 'water' : payload.kind === 'sit' ? 'sit' : null
      if (!kind) return { ok: false, error: '提醒种类不对' }
      bridge.getReminderScheduler?.()?.acknowledge(kind)
      return { ok: true }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.PetOpenChat, (): ({ ok: true; sessionId: number; characterId: number; created: boolean } | { ok: false; error: string }) => {
    try {
      if (!context.ok) return { ok: false, error: `现在用不了：数据库没打开（${context.error}）` }
      const target = resolvePetChatTarget(context.handle.db)
      if (!target.ok) return { ok: false, error: target.error }

      const window = mainWindow() ?? bridge.ensureMainWindow()
      if (!window) return { ok: false, error: '主窗口打不开' }
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
      window.webContents.send(IpcChannel.Navigate, { page: 'chat' })
      window.webContents.send(IpcChannel.ChatFocus, {
        sessionId: target.session.id,
        characterId: target.characterId,
        characterName: target.characterName
      })
      return { ok: true, sessionId: target.session.id, characterId: target.characterId, created: target.created }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  /*
   * 桌宠内聊天框（2026-11-19）：占位区换成能直接说话的小聊天条。
   *   · PetChatTarget：只算库（这个角色最近一条会话，没有就建），**不开主窗口**；
   *   · PetChatFocusable：窗口平时 focusable:false 不抢焦点，点输入框才临时放开，
   *     失焦立刻收回 —— DP-01「不抢焦点」那条红线仍然成立。
   */
  ipcMain.handle(
    IpcChannel.PetChatTarget,
    ():
      | { ok: true; sessionId: number; characterId: number; characterName: string; created: boolean }
      | { ok: false; error: string } => {
      try {
        if (!context.ok) return { ok: false, error: `现在用不了：数据库没打开（${context.error}）` }
        const target = resolvePetChatTarget(context.handle.db)
        if (!target.ok) return target
        return {
          ok: true,
          sessionId: target.session.id,
          characterId: target.characterId,
          characterName: target.characterName,
          created: target.created
        }
      } catch (err: unknown) {
        return { ok: false, error: describe(err) }
      }
    }
  )

  ipcMain.handle(IpcChannel.PetChatFocusable, (_event, input: unknown): { ok: true; focusable: boolean } | { ok: false; error: string } => {
    try {
      const win = petWindow()
      if (!win) return { ok: false, error: '桌宠窗口不在' }
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const focusable = payload.focusable === true
      win.setFocusable(focusable)
      if (focusable) win.focus()
      return { ok: true, focusable }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.PetGetSettings, (): PetSettingsResult => {    try {
      if (!context.ok) return { ok: false, error: `读不了设置：数据库没打开（${context.error}）` }
      return { ok: true, settings: readPetSettings(context.handle.db) }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.PetSaveSettings, (_event, input: unknown): PetSettingsResult => {
    try {
      if (!context.ok) return { ok: false, error: `存不了设置：数据库没打开（${context.error}）` }
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const next = writePetSettings(context.handle.db, payload.patch ?? payload)
      applyPetSettings(petWindow(), next)
      notifyPetSettings(next)
      return { ok: true, settings: next }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.PetResetSettings, (): PetSettingsResult => {
    try {
      if (!context.ok) return { ok: false, error: `现在用不了：数据库没打开（${context.error}）` }
      const defaults = resetPetSettings(context.handle.db)
      applyPetSettings(petWindow(), defaults)
      notifyPetSettings(defaults)
      return { ok: true, settings: defaults }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  return () => {
    ipcMain.removeHandler(IpcChannel.PetCompanionAck)
    ipcMain.removeHandler(IpcChannel.PetOpenChat)
    ipcMain.removeHandler(IpcChannel.PetChatTarget)
    ipcMain.removeHandler(IpcChannel.PetChatFocusable)
    ipcMain.removeHandler(IpcChannel.PetGetSettings)
    ipcMain.removeHandler(IpcChannel.PetSaveSettings)
    ipcMain.removeHandler(IpcChannel.PetResetSettings)
    ipcMain.removeHandler(IpcChannel.PetQuote)
    ipcMain.removeHandler(IpcChannel.PetReveal)
    ipcMain.removeHandler(IpcChannel.PetDrag)
    ipcMain.removeHandler(IpcChannel.PetOpenPage)
    ipcMain.removeHandler(IpcChannel.PetHide)
    ipcMain.removeHandler(IpcChannel.PetClickThrough)
  }
}
