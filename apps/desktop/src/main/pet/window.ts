/**
 * 桌宠 · 窗口工厂（DP-01）
 *
 * 桌宠是**第二个 BrowserWindow**：透明 / 无边框 / 置顶 / 不占任务栏 / 不可缩放 / **不抢焦点**。
 * 这是 DP-01 的全部交付 —— 窗口本身只显示一个占位块，Live2D 是 DP-02 的事。
 *
 * 为什么 focusable:false 是硬要求：桌宠常驻桌面，主人正在主窗口打字时，
 * 一个会抢焦点的窗口等于每隔一会儿把输入框顶掉。关掉焦点能力后，鼠标事件照常收得到
 * （DP-05 的拖动不受影响），但主窗口的焦点不会被夺走。
 *
 * 位置与大小：走 ./position.ts（settings 表的 pet.window.*），
 * 启动时读一次（越界则回落主屏右下角），移动 / 缩放时防抖写回。
 * **没有任何 IPC** —— 渲染层既不知道桌宠在哪，也不能改。
 *
 * 与 docs/arch/01-layering.md 的关系：本文件属于**壳层**（窗口生命周期 + 位置记忆），
 * 不写 SQL（走 @main/data 的语义化读写），不发网络请求，不碰业务。
 */
import { join } from 'node:path'
import { BrowserWindow, shell, screen } from 'electron'
import type { Database as DatabaseType } from 'better-sqlite3'
import {
  PET_DEFAULT_SIZE,
  createPetBoundsSaver,
  describeDisplay,
  resolvePetBounds
} from './position'
import type { PetBounds, PetBoundsSaver, ResolvedPetBounds } from './position'

/** 桌宠窗口的标题（自检脚本靠它认出"哪扇是桌宠"） */
export const PET_WINDOW_TITLE = 'MyAvePet'

/** 进程内唯一的桌宠窗口（DP-01：同一时间只许有一只，避免开出一堆幽灵） */
let petWindow: BrowserWindow | null = null

/** 位置防抖写库器（窗口销毁时一起 dispose） */
let boundsSaver: PetBoundsSaver | null = null

/** 上一次真正应用的 bounds（写库与自检都用它，免得写到窗口已经挪走后的旧值） */
let lastBounds: PetBounds | null = null

export interface CreatePetWindowOptions {
  /** 库句柄；null = 库没开起来，那么位置记忆降级为"每次默认右下角"（不报错，照常起窗） */
  db?: DatabaseType | null
  /** ready-to-show 后是否自动显示；冒烟自检传 false，免得屏幕上闪一下 */
  autoShow?: boolean
  /** 自检注入落点用（正常启动不传，一律走 settings 表 + 兜底） */
  initialBounds?: PetBounds
}

export interface PetWindowHandle {
  window: BrowserWindow
  /** 这次启动算出来的落点（含来源：saved / default / fallback） */
  resolved: ResolvedPetBounds
}

/**
 * 建桌宠窗口（已经有一只就把它原样返回，不重复开）。
 *
 * 窗口参数（DP-01 定稿，一处定死，渲染层改不了）：
 *   transparent: true   背景透明（渲染层的 CSS 也必须 background: transparent，两边一起才成立）
 *   frame: false        无边框
 *   alwaysOnTop: true   常驻最前
 *   skipTaskbar: true   不出现在任务栏
 *   resizable: false    不可缩放（DP-05 才轮到拖动 / 贴边，尺寸由设置页管）
 *   focusable: false    不抢焦点
 *   hasShadow: false    透明窗口的红框 / 阴影在 Windows 上很难看，关掉
 */
export function createPetWindow(options: CreatePetWindowOptions = {}): PetWindowHandle {
  const { db = null, autoShow = true, initialBounds } = options

  if (petWindow && !petWindow.isDestroyed()) {
    return { window: petWindow, resolved: resolvePetBounds(db) }
  }

  const resolved = initialBounds
    ? (() => {
        const base = resolvePetBounds(db)
        return { ...base, bounds: initialBounds, source: 'saved' as const }
      })()
    : resolvePetBounds(db)

  const win = new BrowserWindow({
    ...resolved.bounds,
    width: resolved.bounds.width,
    height: resolved.bounds.height,
    minWidth: PET_DEFAULT_SIZE.width,
    minHeight: PET_DEFAULT_SIZE.height,
    show: false,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    focusable: false,
    hasShadow: false,
    fullscreenable: false,
    maximizable: false,
    minimizable: false,
    // 透明窗口不能给不透明底色：8 位十六进制，alpha=00
    backgroundColor: '#00000000',
    title: PET_WINDOW_TITLE,
    webPreferences: {
      // 与主窗口**同一套** preload 白名单（不新开后门，DP-01 红线）
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  })

  petWindow = win
  lastBounds = { x: win.getBounds().x, y: win.getBounds().y, width: win.getBounds().width, height: win.getBounds().height }

  // 位置 / 大小变化 → 防抖写库（**主进程侧**，不开 IPC）
  boundsSaver = createPetBoundsSaver(db, {
    onError: (message) => process.stderr.write(message)
  })
  const remember = (): void => {
    if (win.isDestroyed()) return
    const b = win.getBounds()
    lastBounds = { x: b.x, y: b.y, width: b.width, height: b.height }
    boundsSaver?.schedule(lastBounds)
  }
  win.on('move', remember)
  win.on('resize', remember)

  if (autoShow) {
    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.showInactive()
    })
  }

  win.once('closed', () => {
    boundsSaver?.dispose()
    boundsSaver = null
    lastBounds = null
    if (petWindow === win) petWindow = null
  })

  // 外链一律丢给系统浏览器，壳内不开新窗口（与主窗口同一条规矩）
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  loadPetRenderer(win)
  return { window: win, resolved }
}

/** 开发模式走 electron-vite dev server 的 /pet.html；生产走构建产物 pet.html。 */
function loadPetRenderer(win: BrowserWindow): void {
  const devServerUrl = process.env.ELECTRON_RENDERER_URL
  if (devServerUrl) {
    void win.loadURL(new URL('pet.html', devServerUrl.endsWith('/') ? devServerUrl : devServerUrl + '/').toString())
  } else {
    void win.loadFile(join(__dirname, '../renderer/pet.html'))
  }
}

/** 现在这只桌宠（没有就 null）。菜单 / 自检 / 生命周期都用它，不许再 new 一只。 */
export function getPetWindow(): BrowserWindow | null {
  return petWindow && !petWindow.isDestroyed() ? petWindow : null
}

/** 把当前窗口状态汇总成一行（冒烟 PET_WINDOW_READY 用它） */
export function petWindowSnapshot(win: BrowserWindow, resolved: ResolvedPetBounds): Record<string, unknown> {
  const b = win.getBounds()
  const display = screen.getDisplayMatching(b)
  return {
    bounds: { x: b.x, y: b.y, width: b.width, height: b.height },
    // Electron 没有 isTransparent() / isSkipTaskbar() 这种读取接口，
    // 所以 transparent / skipTaskbar / frame 只能是"建窗时就是这么建的"这一事实的登记；
    // focusable / alwaysOnTop / resizable 有真接口，读真值。
    transparent: true,
    skipTaskbar: true,
    frame: false,
    focusable: win.isFocusable(),
    alwaysOnTop: win.isAlwaysOnTop(),
    resizable: win.isResizable(),
    visible: win.isVisible(),
    source: resolved.source,
    saved: resolved.saved,
    display: describeDisplay(display),
    displayId: display.id,
    url: win.webContents.getURL()
  }
}

/**
 * 关掉这只桌宠（幂等）。位置先 flush 落盘再关，免得最后一下拖动没记住。
 * 主窗口关闭 / 应用退出时也会走这里 —— 进程里不留幽灵窗口。
 */
export function closePetWindow(): boolean {
  const win = getPetWindow()
  if (!win) return false
  boundsSaver?.flush()
  boundsSaver?.dispose()
  boundsSaver = null
  win.destroy()
  petWindow = null
  return true
}

/** 开 / 关桌宠（菜单与自检的开关口）。返回切换后"桌宠是否开着"。 */
export function togglePetWindow(options: CreatePetWindowOptions = {}): boolean {
  if (getPetWindow()) {
    closePetWindow()
    return false
  }
  createPetWindow(options)
  return true
}

/** 上次应用的 bounds（自检与菜单用；没有就是 null） */
export function getLastPetBounds(): PetBounds | null {
  return lastBounds
}
