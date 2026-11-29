import { join } from 'node:path'
import { BrowserWindow, shell } from 'electron'

/**
 * 壳层窗口工厂（P2-T01）。
 *
 * 安全项在这里一次定死；后续任何模块都不许自己 new BrowserWindow 绕过这里：
 *   contextIsolation: true   渲染层与 preload 互相隔离
 *   nodeIntegration: false   渲染层拿不到 require / process
 *   sandbox: true            渲染进程走 Chromium 沙箱
 */

export interface MainWindowOptions {
  /** ready-to-show 后是否自动显示。冒烟自检传 false，免得窗口在屏幕上闪一下。 */
  autoShow?: boolean
}

export function createMainWindow(options: MainWindowOptions = {}): BrowserWindow {
  const { autoShow = true } = options

  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    /*
     * 这里是窗口底色（body 之外那一圈），必须跟主题亮底一致：
     * 渲染层的 body 若还有边距，露出来的就是这一层颜色。写黑色就会在黑边问题里露黑边，
     * 所以取 MyGO 主题的 --myave-bg (#f5f6fa)。
     * 跟随主题动态切换是 P2-T05 之后的活，今天只保证默认主题不露黑边。
     */
    backgroundColor: '#f5f6fa',
    title: 'MyAve Studio',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  })

  if (autoShow) {
    win.once('ready-to-show', () => {
      win.show()
    })

    /*
     * 兜底显示：`ready-to-show` 依赖首帧合成完成，在**禁用硬件加速**的环境下
     * （远程桌面 / 云桌面 / 没有可用 GPU 的机器）这个事件可能一直不触发，
     * 结果就是「窗口对象存在、页面也加载完了，但永远不显示」——用户看到的是打不开。
     *
     * 所以页面加载完成后补一次检查：只要还没显示就 show()。
     * 正常环境下 ready-to-show 会先到，这里只是 if 一下，不会闪第二个窗口。
     */
    win.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        if (!win.isDestroyed() && !win.isVisible()) win.show()
      }, 400)
    })
  }

  // 外链一律丢给系统浏览器，壳内不开新窗口（导航白名单的第一道口子）
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  loadRenderer(win)
  return win
}

/** 开发模式走 electron-vite 起的 dev server；生产走构建产物（file://）。 */
function loadRenderer(win: BrowserWindow): void {
  const devServerUrl = process.env.ELECTRON_RENDERER_URL
  if (devServerUrl) {
    void win.loadURL(devServerUrl)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}
