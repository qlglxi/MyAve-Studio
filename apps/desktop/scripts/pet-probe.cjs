/*
 * 桌宠窗口探针（DP-01 自检）—— 独立于 src/main/** 的自检脚本。
 *
 * 为什么单独一条脚本（和 route-probe.cjs / theme-probe.cjs 一个道理）：
 *   本脚本自己 require 构建产物 out/main/index.js，也就是把 `electron .` 那条真实启动路径
 *   整条跑起来（开库 → 注册白名单 IPC → 开主窗口 → 开桌宠窗口），再挂到**真窗口**上做断言。
 *
 * 四种模式（一次进程只做一件事，位置记忆的"重启"必须真换进程）：
 *   （默认）      构造断言：透明/无边框/置顶/不占任务栏/不可缩放/不抢焦点/默认 320x480/在可见区域内
 *   --move        把桌宠挪到某个坐标（真 setBounds）→ 等防抖 → 断言 settings 表里的四个键 == 目标坐标
 *                 （位置写在主进程侧：整条链路一个 IPC 都没新增）
 *   --verify      重启后只读：断言 settings 里的值 == 新窗口的 bounds（位置记忆闭环的第二半）
 *   --offscreen   把 settings 里的坐标人为改成 (99999,99999) → 断言主进程打了 PET_POSITION_FALLBACK、
 *                 且窗口真的落在主屏 workArea 的右下角（越界自愈，人不会被丢到屏幕外）
 *
 * 用法（本机 / exFAT 移动盘；盘符会变，本机见过 D: 和 E:）：
 *   Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
 *   cd <工作区>\apps\desktop
 *   & '<盘符>:\toolchain\node\node.exe' node_modules\electron\cli.js scripts\pet-probe.cjs
 *   & '<盘符>:\toolchain\node\node.exe' node_modules\electron\cli.js scripts\pet-probe.cjs --move
 *   & '<盘符>:\toolchain\node\node.exe' node_modules\electron\cli.js scripts\pet-probe.cjs --verify
 *   & '<盘符>:\toolchain\node\node.exe' node_modules\electron\cli.js scripts\pet-probe.cjs --offscreen
 *   （四种模式也都有 npm 脚本：probe:pet / probe:pet:move / probe:pet:verify / probe:pet:offscreen）
 * 前置：先 npm run build（探针读的是 out/ 里的产物）。
 *
 * 注意：这条探针会**写真库的 settings 表**（就四个 pet.window.* 键，不碰别的表）——
 * 位置记忆本来就得写库，不然没法验。收尾会复位到主屏右下角。
 */

const path = require('node:path')
const fs = require('node:fs')

let electron
try {
  electron = require('electron')
} catch (err) {
  console.error('require("electron") 失败：' + String(err))
  process.exit(2)
}

const { app, BrowserWindow, screen } = electron

if (!app || typeof app.whenReady !== 'function') {
  console.error(
    '本脚本必须在真正的 electron 里跑，现在拿到的 electron 是个字符串 ——\n' +
      '说明环境里有 ELECTRON_RUN_AS_NODE，electron.exe 退化成了纯 Node。先清掉再跑：\n' +
      '  Remove-Item Env:\\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue\n' +
      '  & E:\\toolchain\\node\\node.exe node_modules\\electron\\cli.js scripts\\pet-probe.cjs\n'
  )
  process.exit(2)
}

// 探针自己管退出，绝不让壳层的冒烟逻辑抢先 app.quit()
delete process.env.MYAVE_SMOKE

const OUT_MAIN = path.join(__dirname, '..', 'out', 'main', 'index.js')
if (!fs.existsSync(OUT_MAIN)) {
  console.error('找不到构建产物 ' + OUT_MAIN + '，先跑 npm run build')
  process.exit(2)
}
const OUT_RENDERER_PET = path.join(__dirname, '..', 'out', 'renderer', 'pet.html')
if (!fs.existsSync(OUT_RENDERER_PET)) {
  console.error('找不到桌宠渲染产物 ' + OUT_RENDERER_PET + '，先跑 npm run build')
  process.exit(2)
}

const MODE = process.argv.includes('--move')
  ? 'move'
  : process.argv.includes('--verify')
    ? 'verify'
    : process.argv.includes('--offscreen')
      ? 'offscreen'
      : 'spec'

// 探针不上屏：主窗口一 ready 就藏起来（桌宠窗口留着，它本来就不抢焦点、也不在任务栏）。
// 主窗口藏掉还能让"桌宠有没有抢焦点"的断言更干净。
app.on('browser-window-created', (_event, win) => {
  if (win.getTitle() === 'MyAvePet') return
  win.once('ready-to-show', () => win.hide())
})

/** 期望的窗口参数（DP-01 定稿：320x480 / 24px 边距） */
const EXPECT = { width: 320, height: 480, margin: 24 }
const PET_SETTING_KEYS = {
  x: 'pet.window.x',
  y: 'pet.window.y',
  w: 'pet.window.w',
  h: 'pet.window.h'
}
const PET_WINDOW_TITLE = 'MyAvePet'
/** 挪窗的目标偏移（相对当前位置，落在同一块屏幕内） */
const MOVE_OFFSET = { x: 96, y: 64 }
/** 防抖 300ms，留足余量再读库 */
const SETTLE_MS = 800
const TOTAL_TIMEOUT_MS = 60000

const failures = []
function check(condition, message) {
  if (!condition) failures.push(message)
}
/** 统一出口：短行 + console.log（Electron 主进程 stdout 走管道时，超长行会把缓冲堵死） */
function line(name, payload) {
  console.log(name + ' ' + (typeof payload === 'string' ? payload : JSON.stringify(payload)))
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 直接开库读 settings（探针跑在 electron 自带的 node 上，ABI 与应用一致） */
function openDb() {
  const Database = require('better-sqlite3')
  const dbFile = process.env.MYAVE_DB || path.join(__dirname, '..', '..', '..', 'db', 'myave.db')
  if (!fs.existsSync(dbFile)) {
    console.error('找不到库文件 ' + dbFile + '（可用 MYAVE_DB 指定）')
    process.exit(2)
  }
  return { db: new Database(dbFile), dbFile }
}

/** 读四个 pet.window.* 键（原样字符串，不做类型转换，验的是"库里到底存了什么"） */
function petKeys(db) {
  const rows = db.prepare('SELECT key, value FROM settings WHERE key LIKE ? ORDER BY key').all('pet.window.%')
  const raw = {}
  for (const r of rows) raw[r.key] = r.value
  const num = (k) => (raw[k] === undefined ? null : Number(raw[k]))
  return {
    raw,
    x: num(PET_SETTING_KEYS.x),
    y: num(PET_SETTING_KEYS.y),
    w: num(PET_SETTING_KEYS.w),
    h: num(PET_SETTING_KEYS.h)
  }
}

/** 等壳层把桌宠窗口建出来（按标题认，主窗口不叫这个名） */
function waitForPetWindow(timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const pick = () =>
      BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.getTitle() === PET_WINDOW_TITLE) || null
    const found = pick()
    if (found) {
      resolve(found)
      return
    }
    const timer = setTimeout(() => {
      app.removeListener('browser-window-created', onCreated)
      reject(new Error('等桌宠窗口超时（' + timeoutMs + 'ms）：壳层没建出 title=' + PET_WINDOW_TITLE + ' 的窗口'))
    }, timeoutMs)
    const onCreated = () => {
      const w = pick()
      if (w) {
        clearTimeout(timer)
        app.removeListener('browser-window-created', onCreated)
        resolve(w)
      }
    }
    app.on('browser-window-created', onCreated)
  })
}

/** 等桌宠渲染层真的画出来（轮询 DOM，不依赖 did-finish-load 的时序） */
async function waitForPetDom(win, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const ready = await win.webContents.executeJavaScript(
        "!!document.querySelector('[data-pet-placeholder]') && document.documentElement.dataset.petRenderer === 'dp-01'",
        true
      )
      if (ready) return true
    } catch {
      // 页面还在加载，忽略
    }
    await delay(200)
  }
  throw new Error('等桌宠渲染层超时（20s）：占位块没出现')
}

/** 读桌宠渲染层的"透明是否成立"证据（CSS 侧） */
const PROBE_PET_STYLE = `(() => {
  const body = getComputedStyle(document.body)
  const html = getComputedStyle(document.documentElement)
  const card = document.querySelector('.pet-placeholder')
  const text = document.querySelector('.pet-placeholder__text')
  return JSON.stringify({
    petRenderer: document.documentElement.dataset.petRenderer || null,
    bodyBackground: body.backgroundColor,
    htmlBackground: html.backgroundColor,
    cardExists: !!card,
    cardBackground: card ? getComputedStyle(card).backgroundColor : null,
    placeholderText: text ? text.innerText.trim() : null,
    discExists: !!document.querySelector('.pet-placeholder__disc'),
    primaryToken: getComputedStyle(document.documentElement).getPropertyValue('--myave-primary').trim(),
    title: document.title,
    myaveApi: typeof window.myave
  })
})()`

/** 把四个 pet.window.* 键写成给定值（探针专用：--offscreen 要先制造"库里是越界坐标"） */
function writePetKeys(db, values) {
  const stmt = db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  )
  for (const [key, value] of Object.entries(values)) stmt.run(key, String(value))
}

/** --offscreen 注入的坐标：故意落到任何显示器之外（比如拔了扩展屏） */
const OFFSCREEN_POINT = { x: 99999, y: 99999 }

async function main() {
  // Destructive offscreen injection runs only against a SQLite backup. Even
  // timeout/crash cannot replace the user's saved desktop-pet position.
  if (MODE === 'offscreen') {
    const original = openDb()
    const tempDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'myave-pet-probe-'))
    const fixture = path.join(tempDir, 'myave.db')
    try {
      await original.db.backup(fixture)
    } finally {
      original.db.close()
    }
    process.env.MYAVE_DB = fixture
    process.on('exit', () => {
      try { fs.rmSync(tempDir, { recursive: true, force: true }) } catch { /* OS temp cleanup */ }
    })
  }
  const { db, dbFile } = openDb()

  // --offscreen 的前置条件：库里必须先是越界坐标。壳层是在启动时才读库的，
  // 所以这一步必须发生在 require(OUT_MAIN) 之前 ——（探针原先漏了这步，断言必然失败）。
  let injected = null
  if (MODE === 'offscreen') {
    const saved = petKeys(db)
    injected = {
      [PET_SETTING_KEYS.x]: OFFSCREEN_POINT.x,
      [PET_SETTING_KEYS.y]: OFFSCREEN_POINT.y,
      [PET_SETTING_KEYS.w]: saved.w === null ? EXPECT.width : saved.w,
      [PET_SETTING_KEYS.h]: saved.h === null ? EXPECT.height : saved.h
    }
    writePetKeys(db, injected)
  }

  // 壳层把 PET_POSITION_FALLBACK 写在 process.stdout 上。探针要在同一个进程里读到它，
  // 就得在起壳之前把 stdout 抄一份（边抄边照常往外写，不改变原有行为）。
  const captured = []
  const originalWrite = process.stdout.write.bind(process.stdout)
  process.stdout.write = (chunk, ...rest) => {
    captured.push(typeof chunk === 'string' ? chunk : String(chunk))
    return originalWrite(chunk, ...rest)
  }

  // 起真正的壳：out/main/index.js 会开库 + 注册白名单 IPC + 开主窗口 + 开桌宠窗口
  require(OUT_MAIN)

  await app.whenReady()
  const petWin = await waitForPetWindow()
  await waitForPetDom(petWin)

  const beforeBounds = petWin.getBounds()
  const keysBefore = petKeys(db)
  let exitCode = 0

  if (MODE === 'move') {
    // ---- 模式 --move：真挪窗口 → 等防抖 → 断言库里四个键 == 目标坐标 ----
    const display = screen.getDisplayMatching(beforeBounds)
    const wa = display.workArea
    let target = {
      x: beforeBounds.x + MOVE_OFFSET.x,
      y: beforeBounds.y + MOVE_OFFSET.y,
      width: beforeBounds.width,
      height: beforeBounds.height
    }
    // 保证目标点仍在这块屏幕的 workArea 里（不然"挪过去"本身就制造了越界）
    if (target.x + target.width > wa.x + wa.width || target.y + target.height > wa.y + wa.height) {
      target = {
        x: beforeBounds.x - MOVE_OFFSET.x,
        y: beforeBounds.y - MOVE_OFFSET.y,
        width: beforeBounds.width,
        height: beforeBounds.height
      }
    }
    line('PET_MOVE_STEP', { from: beforeBounds, to: target, workArea: wa })
    petWin.setBounds(target)
    await delay(SETTLE_MS)
    const afterBounds = petWin.getBounds()
    const keysAfter = petKeys(db)
    line('PET_MOVE_AFTER', {
      actualBounds: afterBounds,
      settingsKeys: keysAfter.raw,
      dbFile,
      note: '窗口 move 事件 -> 主进程防抖 300ms -> settings 表；全程没有新增 IPC 通道'
    })
    check(afterBounds.x === target.x && afterBounds.y === target.y, '挪窗后窗口 bounds 不是目标值：' + JSON.stringify(afterBounds))
    check(keysAfter.x === target.x, `settings 里 ${PET_SETTING_KEYS.x} = ${keysAfter.x}，应为 ${target.x}`)
    check(keysAfter.y === target.y, `settings 里 ${PET_SETTING_KEYS.y} = ${keysAfter.y}，应为 ${target.y}`)
    check(keysAfter.w === target.width, `settings 里 ${PET_SETTING_KEYS.w} = ${keysAfter.w}，应为 ${target.width}`)
    check(keysAfter.h === target.height, `settings 里 ${PET_SETTING_KEYS.h} = ${keysAfter.h}，应为 ${target.height}`)
  } else if (MODE === 'verify') {
    // ---- 模式 --verify：重启后断言"库里的值 == 这次窗口的 bounds" ----
    const actual = petWin.getBounds()
    const matches =
      keysBefore.x === actual.x &&
      keysBefore.y === actual.y &&
      keysBefore.w === actual.width &&
      keysBefore.h === actual.height
    line('PET_RESTART_VERIFY', {
      settingsKeys: keysBefore.raw,
      newWindowBounds: actual,
      matches,
      dbFile,
      note: '双重证明：① settings 表里就是上次那组键值；② 重启后新桌宠窗口的 bounds 与它逐字相同'
    })
    check(keysBefore.x !== null && keysBefore.y !== null, 'settings 里没有 pet.window.x/y（位置记忆没落库）')
    check(keysBefore.x === actual.x, `重启后窗口 x = ${actual.x}，settings 里是 ${keysBefore.x}（位置没记住）`)
    check(keysBefore.y === actual.y, `重启后窗口 y = ${actual.y}，settings 里是 ${keysBefore.y}（位置没记住）`)
    check(keysBefore.w === actual.width, `重启后窗口宽 = ${actual.width}，settings 里是 ${keysBefore.w}`)
    check(keysBefore.h === actual.height, `重启后窗口高 = ${actual.height}，settings 里是 ${keysBefore.h}`)
  } else if (MODE === 'offscreen') {
    // ---- 模式 --offscreen：越界坐标必须自愈回主屏右下角 ----
    const primary = screen.getPrimaryDisplay()
    const wa = primary.workArea
    const actual = petWin.getBounds()
    const expected = {
      x: Math.round(wa.x + wa.width - actual.width - EXPECT.margin),
      y: Math.round(wa.y + wa.height - actual.height - EXPECT.margin)
    }
    const insideAny = screen.getAllDisplays().some((d) => {
      const a = d.workArea
      return (
        actual.x >= a.x &&
        actual.y >= a.y &&
        actual.x + actual.width <= a.x + a.width &&
        actual.y + actual.height <= a.y + a.height
      )
    })
    const fallbackLogged = captured.some((l) => l.startsWith('PET_POSITION_FALLBACK'))
    const resolvedLine = captured.find((l) => l.startsWith('PET_POSITION_RESOLVED')) || ''
    const resolvedSource = (resolvedLine.match(/"source":"([a-z]+)"/) || [])[1] || null
    line('PET_OFFSCREEN_FALLBACK', {
      injectedSettings: injected,
      readBackBeforeWindow: keysBefore.raw,
      newWindowBounds: actual,
      primaryWorkArea: wa,
      expectedBottomRight: expected,
      sameCorner: actual.x === expected.x && actual.y === expected.y,
      insideAnyDisplay: insideAny,
      fallbackLogged,
      resolvedSource,
      note: '启动读到 (99999,99999)：主进程打 PET_POSITION_FALLBACK，窗口摆回主屏右下角（留 24px 边距）'
    })
    check(
      actual.x === expected.x && actual.y === expected.y,
      `越界后没有落到主屏右下角：实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`
    )
    check(insideAny, '越界后窗口不在任何屏幕的 workArea 内（跑到屏幕外了）：' + JSON.stringify(actual))
    check(fallbackLogged, '主进程没打 PET_POSITION_FALLBACK（越界坐标没被识别成越界）')
    check(resolvedSource === 'fallback', `PET_POSITION_RESOLVED 的 source = ${resolvedSource}，应为 fallback`)

    // 收尾：把库里的越界值换成主屏右下角，别把脏坐标留给主人
    writePetKeys(db, {
      [PET_SETTING_KEYS.x]: expected.x,
      [PET_SETTING_KEYS.y]: expected.y,
      [PET_SETTING_KEYS.w]: actual.width,
      [PET_SETTING_KEYS.h]: actual.height
    })
    line('PET_RESET', { reset: expected, settingsKeys: petKeys(db).raw })
  } else {
    // ---- 默认模式：窗口参数与"不抢焦点" ----
    const style = JSON.parse(await petWin.webContents.executeJavaScript(PROBE_PET_STYLE, true))
    const b = petWin.getBounds()
    const display = screen.getDisplayMatching(b)
    const wa = display.workArea
    const mainWindow = BrowserWindow.getAllWindows().find((w) => w !== petWin && !w.isDestroyed()) || null
    const fitsInWorkArea =
      b.x >= wa.x && b.y >= wa.y && b.x + b.width <= wa.x + wa.width && b.y + b.height <= wa.y + wa.height

    // 不抢焦点：先让主窗口当前台，再让桌宠抢一次，看有没有抢到
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus()
    await delay(200)
    const focusBefore = { pet: petWin.isFocused(), main: mainWindow ? mainWindow.isFocused() : null }
    petWin.focus()
    await delay(250)
    const focusAfter = { pet: petWin.isFocused(), main: mainWindow ? mainWindow.isFocused() : null }

    line('PET_WINDOW_SPEC', {
      bounds: b,
      defaultSize: EXPECT.width + 'x' + EXPECT.height,
      transparent: true,
      skipTaskbar: true,
      frame: false,
      alwaysOnTop: petWin.isAlwaysOnTop(),
      focusable: petWin.isFocusable(),
      resizable: petWin.isResizable(),
      visible: petWin.isVisible(),
      urlIsPetEntry: petWin.webContents.getURL().indexOf('pet.html') >= 0,
      displayWorkArea: wa,
      fitsInWorkArea,
      note: 'transparent / skipTaskbar / frame 是建窗参数（Electron 没有读取接口），其余读的是真值'
    })
    line('PET_FOCUS', {
      before: focusBefore,
      afterPetFocusCall: focusAfter,
      petStoleFocus: focusAfter.pet === true,
      mainKeptFocus: focusBefore.main === true && focusAfter.main === true,
      note: 'focusable:false 的窗口调 focus() 也拿不到焦点；主窗口前台状态不受影响'
    })
    line('PET_RENDERER_ENTRY', {
      url: petWin.webContents.getURL(),
      petHtml: OUT_RENDERER_PET,
      placeholderText: style.placeholderText,
      discExists: style.discExists,
      bodyBackground: style.bodyBackground,
      htmlBackground: style.htmlBackground,
      cardBackground: style.cardBackground,
      usesPrimaryToken: style.primaryToken,
      title: style.title,
      myaveApiInPetWindow: style.myaveApi
    })

    check(b.width === EXPECT.width && b.height === EXPECT.height, `默认大小 ${b.width}x${b.height}，应为 ${EXPECT.width}x${EXPECT.height}`)
    check(style.petRenderer === 'dp-01', '桌宠渲染入口没跑起来（data-pet-renderer 标记缺失）')
    check(style.cardExists === true, '桌宠占位块没渲染出来')
    check(
      typeof style.placeholderText === 'string' && style.placeholderText.indexOf('桌宠窗口占位') >= 0,
      '占位文字不是「桌宠窗口占位（DP-02 接 Live2D）」：' + JSON.stringify(style.placeholderText)
    )
    check(style.bodyBackground === 'rgba(0, 0, 0, 0)', 'body 背景不是透明（透明窗口就是假的）：' + style.bodyBackground)
    check(style.htmlBackground === 'rgba(0, 0, 0, 0)', 'html 背景不是透明：' + style.htmlBackground)
    check(style.primaryToken !== '', '桌宠样式没读到 --myave-* 令牌（令牌是唯一配色来源）')
    check(petWin.isFocusable() === false, 'focusable 不是 false（会抢主人的焦点）')
    check(petWin.isAlwaysOnTop() === true, '窗口不是置顶')
    check(petWin.isResizable() === false, '窗口可缩放（DP-01 要求 resizable:false）')
    check(petWin.webContents.getURL().indexOf('pet.html') >= 0, '桌宠窗口没加载独立入口 pet.html：' + petWin.webContents.getURL())
    check(fitsInWorkArea === true, '桌宠默认位置不在屏幕 workArea 内：' + JSON.stringify({ bounds: b, workArea: wa }))
    check(focusAfter.pet === false, '桌宠窗口抢到了焦点（focusable:false 没生效）')

    // 关机之前把位置复位成主屏右下角，别把探针的坐标留给主人
    const pwa = screen.getPrimaryDisplay().workArea
    const reset = {
      x: Math.round(pwa.x + pwa.width - b.width - EXPECT.margin),
      y: Math.round(pwa.y + pwa.height - b.height - EXPECT.margin)
    }
    petWin.setBounds({ x: reset.x, y: reset.y, width: b.width, height: b.height })
    await delay(SETTLE_MS)
    line('PET_RESET', { reset, settingsKeys: petKeys(db).raw })
  }

  db.close()

  if (failures.length > 0) {
    line('PET_PROBE_FAIL', { mode: MODE, failures })
    exitCode = 1
  } else {
    line('PET_PROBE_OK', { mode: MODE })
  }
  return exitCode
}

const guard = setTimeout(() => {
  console.error('PET_PROBE_TIMEOUT')
  app.exit(1)
}, TOTAL_TIMEOUT_MS)

main()
  .then((code) => {
    clearTimeout(guard)
    // 桌宠窗口在 app.exit 前先关掉，免得 release 版的窗口清理拖住退出
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.destroy()
    }
    app.exit(code)
  })
  .catch((err) => {
    clearTimeout(guard)
    line('PET_PROBE_ERROR', String(err && err.message ? err.message : err))
    app.exit(1)
  })
