/*
 * 路由探针（P2-T03 自检）—— 独立于 src/main/** 的自检脚本。
 *
 * 为什么单独一条脚本，而不是塞进 src/main/index.ts 的冒烟里：
 *   task 红线写着「不要动 src/main/**」，而 ROUTE_PROBE 需要主进程侧逐个切 hash、reload 再读 DOM。
 *   所以这里【不改壳层一行代码】：本脚本自己 require 构建产物 out/main/index.js，
 *   也就是把 npm start 那条真实启动路径整条跑起来（开库 → 注册白名单 IPC → 开窗），
 *   再挂到那扇真窗口上做 DOM 断言。壳层任何文件都没为自检让步。
 *
 * 断言（全过才 exit 0）：
 *   1. 五条 hash 路由逐个可达：每页 heading = 模块名、正文有可见文字、含「框架占位，功能未实现」、
 *      命中对应的 aria-current="page" 导航项（不白屏、不是同一个空白页）；
 *   2. 刷新保持：停在 #/workbench 后 webContents.reload()，重载完 location.hash 仍是 #/workbench、
 *      heading 仍是「AI 工作台」；
 *   3. 版本/状态条：真读到 getAppInfo + dbStatus（显示版本号与 schema 版本 / 表数量，不是「库未连接」）。
 *
 * 用法（本机 / exFAT 移动盘；盘符会变）：
 *   Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
 *   cd <工作区>\apps\desktop
 *   & '<盘符>:\toolchain\node\node.exe' node_modules\electron\cli.js scripts\route-probe.cjs
 *   （也可以直接 npm run probe:routes）
 * 前置：先 npm run build（探针读的是 out/ 里的产物）。
 */

const path = require('node:path')
const fs = require('node:fs')

let electron
try {
  electron = require('electron')
} catch (err) {
  process.stderr.write('require("electron") 失败：' + String(err) + '\n')
  process.exit(2)
}

const { app, BrowserWindow } = electron

if (!app || typeof app.whenReady !== 'function') {
  process.stderr.write(
    '本脚本必须在真正的 electron 里跑，现在拿到的 electron 是个字符串 ——\n' +
      '说明环境里有 ELECTRON_RUN_AS_NODE，electron.exe 退化成了纯 Node。先清掉再跑：\n' +
      '  Remove-Item Env:\\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue\n' +
      '  & E:\\toolchain\\node\\node.exe node_modules\\electron\\cli.js scripts\\route-probe.cjs\n'
  )
  process.exit(2)
}

// 探针自己管退出，绝不让壳层的冒烟逻辑抢先 app.quit()
delete process.env.MYAVE_SMOKE

const OUT_MAIN = path.join(__dirname, '..', 'out', 'main', 'index.js')
if (!fs.existsSync(OUT_MAIN)) {
  process.stderr.write('找不到构建产物 ' + OUT_MAIN + '，先跑 npm run build\n')
  process.exit(2)
}

/**
 * 五条路由：路径 + 导航项文字 + 页内 h1（三者必须一一对上）+ 该页自报的实现状态。
 *
 * 为什么要断状态徽章：P2-T04 之前五页都是占位，用「正文里有『框架占位』」证明"不是白屏"；
 * 现在主题页已经真能用了，再统一断言"写着未实现"就是错的。改成**每页必须自报状态**，
 * 且必须与这里的期望一致 —— 既保留"不是白屏"的作用，又不会让已实现的页面挂着假徽章。
 */
const PLACEHOLDER = '框架占位，功能未实现'
const CASES = [
  { path: '#/theme', nav: '主题定制', status: '已实现：双主题切换 + 全局快捷键 + 背景图管理' },
  { path: '#/settings', nav: '设置中心', status: '接口配置 / 密钥 / 连通性 / 用量已可用；桌宠设置在本页下方' },
  { path: '#/chat', nav: 'AI 聊天', status: '已实现：角色会话 / 消息持久化（收发需要先在设置中心配好接口）' },
  { path: '#/workbench', nav: 'AI 工作台', status: '已实现：ComfyUI 检测 / 安装引导 / 工作流设计 / 提示词工坊 / 出图任务与预览 / GPU 档位 / 进程管理 / 资源目录 / 模型清单' },
  { path: '#/lines', nav: '台词剧情库', status: '已实现：台词检索 / 字幕导入 / 剧情浏览（四视图）/ 对应画面 / 导出 / 标注辅助 / AI 分析' }
]

/** 桌宠窗口的标题（DP-01 之后进程里有第二扇窗口，认窗口时要把它排除掉） */
const PET_WINDOW_TITLE = 'MyAvePet'

/** 刷新保持用的落点 */
const KEEP_HASH = '#/workbench'
const KEEP_HEADING = 'AI 工作台'

const TOTAL_TIMEOUT_MS = 90000

/** 第一段探针：逐个切 hash、读 DOM（跑在渲染进程里） */
const PROBE_PAGES = `(async () => {
  const cases = ${JSON.stringify(CASES)}
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const read = () => {
    const main = document.querySelector('main')
    const text = main ? main.innerText.replace(/\\s+/g, ' ').trim() : ''
    const links = Array.from(document.querySelectorAll('.nav__link'))
    const current = links.filter((a) => a.getAttribute('aria-current') === 'page')
    const heading = main ? main.querySelector('h1') : null
    return {
      hash: location.hash,
      nav: links.length,
      activeNav: current.length === 1 ? current[0].innerText.trim() : null,
      heading: heading ? heading.innerText.trim() : null,
      textLength: text.length,
      badge: (main && main.querySelector('.module__badge') ? main.querySelector('.module__badge').innerText.trim() : null),
      textSample: text.slice(0, 40),
      documentTitle: document.title
    }
  }
  const pages = []
  for (const item of cases) {
    location.hash = item.path
    await sleep(250)
    pages.push(
      Object.assign(
        { path: item.path, expectNav: item.nav, expectHeading: item.nav, expectBadge: item.status },
        read()
      )
    )
  }
  const bar = document.querySelector('.statusbar')
  return JSON.stringify({
    pages,
    statusbarText: bar ? bar.innerText.replace(/\\s+/g, ' ').trim() : null
  })
})()`

/** 第二段探针：reload 之后只读一次当前位置（reload 必须由主进程侧发起） */
const PROBE_AFTER_RELOAD = `(() => {
  const main = document.querySelector('main')
  const text = main ? main.innerText.replace(/\\s+/g, ' ').trim() : ''
  const heading = main ? main.querySelector('h1') : null
  const bar = document.querySelector('.statusbar')
  return JSON.stringify({
    hash: location.hash,
    heading: heading ? heading.innerText.trim() : null,
    textLength: text.length,
    documentTitle: document.title,
    statusbarText: bar ? bar.innerText.replace(/\\s+/g, ' ').trim() : null
  })
})()`

/** 第三段探针：读状态条文字，同时把两个白名单通道的原值取回来做对照 */
const PROBE_STATUS_BAR = `(async () => {
  const bar = document.querySelector('.statusbar')
  let info = null
  let status = null
  let apiError = null
  try {
    info = await window.myave.getAppInfo()
  } catch (err) {
    apiError = String(err)
  }
  try {
    const raw = await window.myave.dbStatus()
    status = { schemaVersion: raw.schemaVersion, tables: raw.tables.length }
  } catch (err) {
    apiError = String(err)
  }
  return JSON.stringify({
    text: bar ? bar.innerText.replace(/\\s+/g, ' ').trim() : null,
    info,
    status,
    apiError
  })
})()`

/** 第四段探针：导航项的可达性证据（可选加分项：Tab + Enter 能切页） */
const PROBE_NAV_A11Y = `(() => {
  const links = Array.from(document.querySelectorAll('.nav__link'))
  const items = links.map((a) => {
    a.focus()
    return {
      label: a.innerText.trim(),
      tag: a.tagName,
      href: a.getAttribute('href'),
      focusable: document.activeElement === a,
      ariaCurrent: a.getAttribute('aria-current')
    }
  })
  return JSON.stringify({
    count: links.length,
    allAnchor: items.every((i) => i.tag === 'A'),
    allFocusable: items.every((i) => i.focusable),
    allHashHref: items.every((i) => typeof i.href === 'string' && i.href.indexOf('#/') === 0),
    currentOnWorkbench: items.filter((i) => i.ariaCurrent === 'page').map((i) => i.label),
    items
  })
})()`

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 窗口一建出来就接管：探针不需要真把窗口摆到屏幕上（壳层 ready-to-show 里 show() 之后我们 hide()） */
app.on('browser-window-created', (_event, win) => {
  win.once('ready-to-show', () => win.hide())
})

/** 等壳层把窗口建出来 */
function waitForWindow() {
  return new Promise((resolve, reject) => {
    // DP-01 起进程里有两扇窗口（主窗口 + 桌宠窗口 MyAvePet），
    // 这里要的是**主窗口**：按标题认，而不是拿 getAllWindows()[0] 碰运气。
    const pickMain = () =>
      BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.getTitle() !== PET_WINDOW_TITLE) || null
    const existing = pickMain()
    if (existing) {
      resolve(existing)
      return
    }
    const timer = setTimeout(() => reject(new Error('等壳层开窗超时（15s）')), 15000)
    app.on('browser-window-created', () => {
      const win = pickMain()
      if (!win) return
      clearTimeout(timer)
      resolve(win)
    })
  })
}

/** 等渲染层骨架就绪（轮询 DOM：did-finish-load 可能在我们挂监听之前就已经过去了） */
async function waitForShell(win) {
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    try {
      const ready = await win.webContents.executeJavaScript(
        "(document.querySelectorAll('.nav__link').length === 5 && !!document.querySelector('.statusbar') && !!document.querySelector('main h1'))",
        true
      )
      if (ready) return true
    } catch {
      // 页面还在加载 / 正在导航，忽略，继续轮询
    }
    await delay(200)
  }
  throw new Error('等渲染层骨架超时（20s）')
}

const failures = []

function check(condition, message) {
  if (!condition) failures.push(message)
}

function line(name, payload) {
  process.stdout.write(name + ' ' + JSON.stringify(payload) + '\n')
}

async function main() {
  // 起真正的壳：out/main/index.js 会开库 + 注册白名单 IPC + 开窗
  require(OUT_MAIN)

  await app.whenReady()
  const win = await waitForWindow()
  await waitForShell(win)

  // 状态条要等 getAppInfo / dbStatus 两个异步通道回来
  await delay(600)

  const first = JSON.parse(await win.webContents.executeJavaScript(PROBE_PAGES, true))
  process.stdout.write('ROUTE_PROBE ' + JSON.stringify(first.pages) + '\n')

  check(first.pages.length === CASES.length, '路由条数 = ' + first.pages.length + '，应为 ' + CASES.length)
  for (const page of first.pages) {
    const tag = page.path
    check(page.hash === page.path, tag + ' 切换后 hash = ' + page.hash)
    check(page.nav === CASES.length, tag + ' 导航项 = ' + page.nav + '，应为 ' + CASES.length)
    check(page.heading === page.expectHeading, tag + ' h1 = ' + JSON.stringify(page.heading) + '，应为 ' + page.expectHeading)
    check(page.activeNav === page.expectNav, tag + ' aria-current 命中 = ' + JSON.stringify(page.activeNav))
    check(page.textLength > 40, tag + ' 可见文字只有 ' + page.textLength + ' 字（疑似白屏）')
    check(
      page.badge === page.expectBadge,
      tag + ' 状态徽章 = ' + JSON.stringify(page.badge) + '，应为 ' + JSON.stringify(page.expectBadge)
    )
    check(
      page.documentTitle.indexOf(page.expectHeading) === 0,
      tag + ' document.title = ' + JSON.stringify(page.documentTitle)
    )
  }
  const headings = first.pages.map((p) => p.heading)
  check(new Set(headings).size === CASES.length, '五个页面 h1 不互异（像共用一个占位页）：' + JSON.stringify(headings))
  line('ROUTE_PROBE_SUMMARY', {
    routes: first.pages.length,
    navItems: first.pages[0] ? first.pages[0].nav : null,
    headings,
    blankPages: first.pages.filter((p) => !(p.textLength > 40)).length,
    documentsTitled: first.pages.every((p) => p.documentTitle.indexOf(p.expectHeading) === 0),
    statusbar: first.statusbarText
  })

  // 刷新保持：先停在 #/workbench，再真的 reload
  await win.webContents.executeJavaScript("location.hash = '" + KEEP_HASH + "'; true", true)
  await delay(300)
  const hashBefore = await win.webContents.executeJavaScript('location.hash', true)
  await new Promise((resolve) => {
    win.webContents.once('did-finish-load', resolve)
    win.webContents.reload()
  })
  await waitForShell(win)
  const after = JSON.parse(await win.webContents.executeJavaScript(PROBE_AFTER_RELOAD, true))
  line('REFRESH_KEEP', {
    hashBefore,
    hashAfter: after.hash,
    headingAfter: after.heading,
    documentTitle: after.documentTitle,
    kept: after.hash === KEEP_HASH && after.heading === KEEP_HEADING
  })
  check(hashBefore === KEEP_HASH, 'reload 前 hash = ' + hashBefore)
  check(after.hash === KEEP_HASH, 'reload 后 hash = ' + after.hash + '（刷新没保持路由）')
  check(after.heading === KEEP_HEADING, 'reload 后 h1 = ' + JSON.stringify(after.heading))
  check(after.textLength > 40, 'reload 后可见文字只有 ' + after.textLength + ' 字（疑似白屏）')

  // 版本 / 状态条：真读到库状态才算过
  const barText = after.statusbarText || first.statusbarText || ''
  const bar = JSON.parse(await win.webContents.executeJavaScript(PROBE_STATUS_BAR, true))
  const expectedFromApi =
    bar.info && bar.status
      ? bar.info.name + ' v' + bar.info.version + ' 库 schema v' + bar.status.schemaVersion + ' · ' + bar.status.tables + ' 表'
      : null
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'))
  const expectedOnRealRun =
    (pkg.productName || pkg.name) + ' v' + pkg.version + ' 库 schema v' + (bar.status ? bar.status.schemaVersion : '?') + ' · ' + (bar.status ? bar.status.tables : '?') + ' 表'
  line('STATUS_BAR', {
    text: bar.text,
    matchesApi: bar.text === expectedFromApi,
    expectedFromApi,
    schemaVersion: bar.status ? bar.status.schemaVersion : null,
    tables: bar.status ? bar.status.tables : null,
    fallback: bar.text.indexOf('库未连接') >= 0,
    expectedOnRealRun,
    note:
      '探针以脚本入口起 electron（electron scripts/route-probe.cjs），Electron 没把 apps/desktop 当应用包加载，' +
      '所以 getAppInfo 报的是 Electron 默认身份（Electron/33.4.11）；' +
      '真机用 npm run dev / npm start / electron . 起时这里显示 MyAve Studio v0.1.0（见冒烟输出的 IPC_APPINFO_OK）。'
  })
  check(bar.apiError === null, '状态条探针调白名单通道出错：' + bar.apiError)
  check(bar.status !== null, 'dbStatus() 没返回（白名单通道没通）')
  check(bar.status !== null && bar.status.schemaVersion >= 1, 'dbStatus() 的 schema 版本异常：' + JSON.stringify(bar.status))
  check(bar.status !== null && bar.status.tables >= 6, 'dbStatus() 的表数量不足 6：' + JSON.stringify(bar.status))
  check(barText.indexOf('库未连接') < 0, '状态条显示「库未连接」（白名单通道没通）：' + JSON.stringify(barText))
  check(/schema v\d+/.test(barText), '状态条里没有库 schema 版本：' + JSON.stringify(barText))
  check(/v\d+\.\d+\.\d+/.test(barText), '状态条里没有版本号：' + JSON.stringify(barText))
  check(bar.text === expectedFromApi, '状态条文字与白名单通道原值对不上：' + JSON.stringify(bar.text) + ' vs ' + JSON.stringify(expectedFromApi))

  // 导航项可达性（可选加分项）：真 <a href="#/...">、能被 focus、选中项带 aria-current="page"
  const a11y = JSON.parse(await win.webContents.executeJavaScript(PROBE_NAV_A11Y, true))
  line('NAV_A11Y', {
    count: a11y.count,
    allAnchor: a11y.allAnchor,
    allFocusable: a11y.allFocusable,
    allHashHref: a11y.allHashHref,
    currentOnWorkbench: a11y.currentOnWorkbench,
    links: a11y.items.map((i) => i.label + ' -> ' + i.href)
  })
  check(a11y.count === CASES.length, '导航项 = ' + a11y.count + '，应为 ' + CASES.length)
  check(a11y.allAnchor === true, '有导航项不是 <a>（键盘 Enter 原生切页要靠真链接）')
  check(a11y.allFocusable === true, '有导航项拿不到焦点（Tab 到不了）')
  check(a11y.allHashHref === true, '有导航项的 href 不是 #/... 形式')
  check(
    a11y.currentOnWorkbench.length === 1 && a11y.currentOnWorkbench[0] === KEEP_HEADING,
    'reload 后 aria-current="page" 命中的导航项不是「' + KEEP_HEADING + '」：' + JSON.stringify(a11y.currentOnWorkbench)
  )

  if (failures.length > 0) {
    line('ROUTE_PROBE_FAIL', failures)
    app.exit(1)
    return
  }
  line('ROUTE_PROBE_OK', {
    routes: CASES.length,
    refreshKept: true,
    dbWhitelistAlive: true
  })
  app.exit(0)
}

const guard = setTimeout(() => {
  process.stderr.write('ROUTE_PROBE_TIMEOUT\n')
  app.exit(1)
}, TOTAL_TIMEOUT_MS)

main()
  .catch((err) => {
    clearTimeout(guard)
    process.stdout.write('ROUTE_PROBE_ERROR ' + String(err && err.message ? err.message : err) + '\n')
    app.exit(1)
  })
  .finally(() => {
    clearTimeout(guard)
  })
