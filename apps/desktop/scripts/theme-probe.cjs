/*
 * 主题令牌探针（P2-T04 自检）。
 *
 * 为什么又单独一条脚本（和 route-probe.cjs 一个道理）：P2-T04 的红线写着「不要动 src/main/**」，
 * 而"切主题真的生效了"这件事必须读真窗口里的 getComputedStyle 才算证据。
 * 所以本脚本自己 require 构建产物 out/main/index.js（= npm start 那条真实启动路径：
 * 开库 → 注册白名单 IPC → 开窗），再挂到那扇真窗口上做断言，壳层一行都没为自检让步。
 *
 * 断言（全过才 exit 0）：
 *   1. 默认主题 = mygo，<html data-theme="mygo">，令牌原值与任务书定稿逐字对得上；
 *   2. 点主题定制页的真按钮 → 切到 mujica：data-theme 变了、localStorage['myave.theme'] 变了；
 *   3. 同一个元素（.shell / .nav / 状态条 / 选中态导航项）在两套主题下读到的计算值**确实不同**，
 *      并把两边的色值打印出来（这是"切换生效"的硬证据）；
 *   4. 切换只改属性、不重建 DOM：骨架节点（.shell / 导航 / 视图 / 状态条 / h1）切换前后是同一个节点、
 *      `<main>` 与 `<article>` 的子元素形状一模一样、切换瞬间骨架里子节点增删为 0；
 *      色板里"色号"文字的重读单独统计并如实报出来（那是读数，不是重建）；
 *   5. 刷新后主题保持（走 localStorage，不碰 settings 表）；
 *   6. 字体探针：主人圈定的「方案 C · 柔和圆体」三款字体真落在界面元素上、
 *      document.fonts.check() 全 true、且带字体栈与纯系统兜底渲染宽度不同（FONT_PROBE 行）；
 *   7. 收尾切回 mygo，别把探测状态留在用户 profile 里。
 *
 * 用法（本机 / exFAT 移动盘；盘符会变）：
 *   Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
 *   cd <工作区>\apps\desktop
 *   & '<盘符>:\toolchain\node\node.exe' node_modules\electron\cli.js scripts\theme-probe.cjs
 *   （也可以直接 npm run probe:theme）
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

const { app, BrowserWindow, globalShortcut } = electron
const fixtureDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'myave-theme-ui-'))
process.env.MYAVE_DB = path.join(fixtureDir, 'fixture.db')
app.setPath('userData', path.join(fixtureDir, 'profile'))

if (!app || typeof app.whenReady !== 'function') {
  process.stderr.write(
    '本脚本必须在真正的 electron 里跑，现在拿到的 electron 是个字符串 ——\n' +
      '说明环境里有 ELECTRON_RUN_AS_NODE，electron.exe 退化成了纯 Node。先清掉再跑：\n' +
      '  Remove-Item Env:\\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue\n' +
      '  & E:\\toolchain\\node\\node.exe node_modules\\electron\\cli.js scripts\\theme-probe.cjs\n'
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

/** 任务书 P2-T04 定稿的令牌原值（逐字对照，探针里不 invent 任何颜色） */
const EXPECTED = {
  mygo: {
    '--myave-primary': '#7799cc',
    '--myave-accent': '#ff8899',
    '--myave-info': '#77bbdd',
    '--myave-bg': '#f5f6fa',
    '--myave-surface': '#ffffff',
    '--myave-surface-2': '#eceef5',
    '--myave-text': '#1b1c2e',
    '--myave-text-soft': '#8b8fa3',
    '--myave-line': '#e3e5ee',
    '--myave-primary-fg': '#ffffff'
  },
  mujica: {
    '--myave-primary': '#6b4f8c',
    '--myave-accent': '#c84b7e',
    '--myave-gold': '#c9a96b',
    '--myave-info': '#77bbdd',
    '--myave-bg': '#15121c',
    '--myave-surface': '#1f1b2a',
    '--myave-surface-2': '#2a2438',
    '--myave-text': '#eaeaf0',
    '--myave-text-soft': '#9a95ab',
    '--myave-line': '#322b40',
    '--myave-primary-fg': '#ffffff'
  }
}

const TOKEN_NAMES = [
  '--myave-primary',
  '--myave-accent',
  '--myave-info',
  '--myave-gold',
  '--myave-bg',
  '--myave-surface',
  '--myave-surface-2',
  '--myave-text',
  '--myave-text-soft',
  '--myave-line',
  '--myave-primary-fg'
]

const TOTAL_TIMEOUT_MS = 90000

/** 在渲染进程里读一次「主题状态 + 令牌原值 + 一批元素的计算色」 */
const READ_THEME_STATE = `(() => {
  const root = document.documentElement
  const css = getComputedStyle(root)
  const shell = document.querySelector('.shell')
  const nav = document.querySelector('.nav')
  const active = document.querySelector('.nav__link--active')
  const bar = document.querySelector('.statusbar')
  const pick = (el, prop) => (el ? getComputedStyle(el).getPropertyValue(prop).trim() : null)
  const tokens = {}
  for (const name of ${JSON.stringify(TOKEN_NAMES)}) {
    const v = css.getPropertyValue(name).trim()
    tokens[name] = v === '' ? null : v.toLowerCase()
  }
  let stored = null
  try { stored = window.localStorage.getItem('myave.theme') } catch (err) { stored = 'READ_ERROR:' + String(err) }
  return JSON.stringify({
    dataTheme: root.dataset.theme || null,
    stored,
    tokens,
    colors: {
      shellBg: pick(shell, 'background-color'),
      shellText: pick(shell, 'color'),
      navBg: pick(nav, 'background-color'),
      navBorder: pick(nav, 'border-right-color'),
      activeBg: pick(active, 'background-color'),
      activeText: pick(active, 'color'),
      statusBarBg: pick(bar, 'background-color')
    },
    activeNavLabel: active ? active.innerText.trim() : null,
    navCount: document.querySelectorAll('.nav__link').length,
    themeButtons: Array.from(document.querySelectorAll('.theme__btn')).map((b) => b.innerText.replace(/\\s+/g, ' ').trim())
  })
})()`

/**
 * 第一段：切换【之前】观察一次 —— 先给每个骨架节点起个探针 id，把节点身份、导航与视图的父子关系钉住。
 * 参考点故意选在骨架里（.main 里的 h1 / .theme 里的 h2），不用色板格子：
 * 色板里的色号文字本来就是"跟着主题重读"的展示，它会更新文本节点，不算重建 DOM。
 */
const MARK_SKELETON = `(() => {
  const pick = (sel) => document.querySelector(sel)
  const nodes = {
    html: document.documentElement,
    shell: pick('.shell'),
    body: pick('.shell__body'),
    nav: pick('.nav'),
    navList: pick('.nav__list'),
    navActive: pick('.nav__link--active'),
    brand: pick('.nav__brand'),
    main: pick('main'),
    article: pick('main article'),
    h1: pick('main h1'),
    badge: pick('.module__badge'),
    themeHeading: pick('.theme__h2'),
    swatchGrid: pick('.theme__grid'),
    readout: pick('.theme__readout'),
    statusbar: pick('.statusbar')
  }
  window.__probeNodes = nodes
  window.__probeBaseline = {
    navChildren: JSON.stringify(Array.from(nodes.nav.children).map((el) => el.nodeName + '#' + (el.id || ''))),
    mainChildren: JSON.stringify(Array.from(nodes.main.children).map((el) => el.nodeName + '#' + (el.id || ''))),
    articleChildren: nodes.article
      ? JSON.stringify(Array.from(nodes.article.children).map((el) => el.nodeName + '#' + (el.id || '')))
      : null,
    navListChildren: nodes.navList
      ? JSON.stringify(Array.from(nodes.navList.children).map((el) => el.nodeName + '#' + (el.id || '')))
      : null,
    statusbarChildren: nodes.statusbar
      ? JSON.stringify(Array.from(nodes.statusbar.children).map((el) => el.nodeName + '#' + (el.id || '')))
      : null,
    swatchCount: nodes.swatchGrid ? nodes.swatchGrid.children.length : 0
  }
  return JSON.stringify({
    missing: Object.keys(nodes).filter((k) => !nodes[k]),
    baseline: window.__probeBaseline
  })
})()`

/**
 * 第二段：点页面上的真按钮切到 Ave Mujica，同时用 MutationObserver 记录 DOM 变动。
 * 只把「骨架里的子节点增删」算作重建 DOM；色板文字节点更新单独统计（那是读数，不是重建）。
 */
const CLICK_THEME_AND_WATCH = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const nodes = window.__probeNodes
  const buttons = Array.from(document.querySelectorAll('.theme__btn'))
  const target = buttons.find((b) => b.innerText.indexOf('Ave Mujica') >= 0)
  if (!target) return JSON.stringify({ error: '没找到 Ave Mujica 那个切换按钮', buttons: buttons.length })
  const records = []
  const observer = new MutationObserver((list) => {
    for (const m of list) {
      records.push({
        type: m.type,
        target: m.target && m.target.nodeName,
        attr: m.attributeName || null,
        added: m.addedNodes.length,
        removed: m.removedNodes.length,
        // 这条变动是不是落在"读数区"里（色板色号 / 带 .theme__readout 的那些读数行）——
        // 令牌换了它们本来就要重读，属于读数而不是重建。
        // 认 class 而不是"第一个 .theme__readout"：读数行不止一行（当前主题 / 快捷键 / 保存状态）。
        inSwatch: !!(
          m.target &&
          ((nodes.swatchGrid && nodes.swatchGrid.contains(m.target)) ||
            (typeof m.target.closest === 'function' && m.target.closest('.theme__readout')))
        )
      })
    }
  })
  observer.observe(document.documentElement, { attributes: true, childList: true, subtree: true })
  target.click()
  await sleep(350)
  observer.disconnect()
  const root = document.documentElement
  const now = (sel) => document.querySelector(sel)
  const same = (key, sel) => nodes[key] === now(sel)
  const childListInSkeleton = records.filter((m) => m.type === 'childList' && (m.added > 0 || m.removed > 0) && !m.inSwatch)
  const childListInSwatch = records.filter((m) => m.type === 'childList' && (m.added > 0 || m.removed > 0) && m.inSwatch)
  return JSON.stringify({
    clickedLabel: target.innerText.replace(/\\s+/g, ' ').trim(),
    dataTheme: root.dataset.theme || null,
    stored: window.localStorage.getItem('myave.theme'),
    identity: {
      shell: same('shell', '.shell'),
      body: same('body', '.shell__body'),
      nav: same('nav', '.nav'),
      navList: same('navList', '.nav__list'),
      navActive: same('navActive', '.nav__link--active'),
      brand: same('brand', '.nav__brand'),
      main: same('main', 'main'),
      article: same('article', 'main article'),
      h1: same('h1', 'main h1'),
      badge: same('badge', '.module__badge'),
      themeHeading: same('themeHeading', '.theme__h2'),
      swatchGrid: same('swatchGrid', '.theme__grid'),
      statusbar: same('statusbar', '.statusbar')
    },
    childListInSkeleton: childListInSkeleton.length,
    childListInSwatchReadout: childListInSwatch.length,
    childListMutationSamples: childListInSkeleton.slice(0, 5),
    dataThemeAttrMutations: records.filter((m) => m.type === 'attributes' && m.attr === 'data-theme' && m.target === 'HTML').length,
    attributeMutations: records.filter((m) => m.type === 'attributes').length,
    mutationTotal: records.length
  })
})()`

/** 第三段：切换后再验一遍骨架形状（导航项个数、视图首个子元素、导航列表子元素）没被换掉 */
const CHECK_SKELETON_AFTER = `(() => {
  const nodes = window.__probeNodes
  const base = window.__probeBaseline
  const listOf = (el) => (el ? JSON.stringify(Array.from(el.children).map((c) => c.nodeName + '#' + (c.id || ''))) : null)
  const now = {
    navChildren: listOf(nodes.nav),
    mainChildren: listOf(nodes.main),
    articleChildren: listOf(nodes.article),
    navListChildren: listOf(nodes.navList),
    statusbarChildren: listOf(nodes.statusbar),
    swatchCount: nodes.swatchGrid ? nodes.swatchGrid.children.length : 0
  }
  return JSON.stringify({
    base,
    now,
    navChildrenSame: base.navChildren === now.navChildren,
    mainChildrenSame: base.mainChildren === now.mainChildren,
    articleChildrenSame: base.articleChildren === now.articleChildren,
    navListChildrenSame: base.navListChildren === now.navListChildren,
    statusbarChildrenSame: base.statusbarChildren === now.statusbarChildren,
    swatchCountSame: base.swatchCount === now.swatchCount,
    navStillFiveLinks: document.querySelectorAll('.nav__link').length === 5,
    h1StillThere: !!document.querySelector('main h1') && document.querySelector('main h1').innerText.trim().length > 0
  })
})()`

/**
 * 第四段：字体探针（主人 2026-10-09 圈定「方案 C · 柔和圆体」后补的自检）。
 * 三件事一起看，缺一个都不算"字体真生效"：
 *   1. 算出来的字体栈里必须真的带着那三款字体名（令牌有没有落到元素上）；
 *   2. document.fonts.check() 三款都为 true（字体文件真的被加载了，不只是名字写对了）；
 *   3. 同一段中文量宽度：带字体的栈 vs 纯系统兜底，宽度必须不同
 *      —— 这条最硬："名字写上了但文件没加载"时两边宽度会一模一样。
 */
const PROBE_FONTS = `(() => {
  const css = getComputedStyle(document.documentElement)
  const read = (name) => css.getPropertyValue(name).trim()
  const bodyStack = read('--myave-font-body')
  const displayStack = read('--myave-font-display')
  const monoStack = read('--myave-font-mono')

  const measure = (text, family) => {
    const el = document.createElement('span')
    el.style.cssText = 'position:absolute;left:-9999px;top:-9999px;white-space:nowrap;font-size:40px;font-family:' + family
    el.textContent = text
    document.body.appendChild(el)
    const w = el.getBoundingClientRect().width
    document.body.removeChild(el)
    return w
  }

  const zhText = '春日影の歌 MyGO'
  const withFonts = measure(zhText, bodyStack)
  const withSystem = measure(zhText, '"Microsoft YaHei", "SimSun", sans-serif')
  const titleWithFonts = measure('Ave Mujica 春日影', displayStack)
  const titleWithSystem = measure('Ave Mujica 春日影', 'system-ui, "Microsoft YaHei", sans-serif')

  const h1 = document.querySelector('main h1')
  const navLabel = document.querySelector('.nav__label')
  const statusbar = document.querySelector('.statusbar')
  const monoCode = document.querySelector('.swatch__code')

  return JSON.stringify({
    tokens: { body: bodyStack, display: displayStack, mono: monoStack },
    computed: {
      h1: h1 ? getComputedStyle(h1).fontFamily : null,
      navLabel: navLabel ? getComputedStyle(navLabel).fontFamily : null,
      statusbar: statusbar ? getComputedStyle(statusbar).fontFamily : null,
      monoCode: monoCode ? getComputedStyle(monoCode).fontFamily : null
    },
    fontsCheck: {
      notoSansSc: document.fonts.check('16px "Noto Sans SC"'),
      mplusRounded1c: document.fonts.check('16px "M PLUS Rounded 1c"'),
      jetbrainsMono: document.fonts.check('16px "JetBrains Mono"')
    },
    cjkWidthProbe: {
      withFonts: withFonts,
      withSystem: withSystem,
      differs: Math.abs(withFonts - withSystem) > 0.6
    },
    titleWidthProbe: {
      withFonts: titleWithFonts,
      withSystem: titleWithSystem,
      differs: Math.abs(titleWithFonts - titleWithSystem) > 0.6
    },
    loadedFaces: Array.from(document.fonts).map((f) => f.family + ' ' + f.weight + ' ' + f.status)
  })
})()`

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

app.on('browser-window-created', (_event, win) => {
  win.once('ready-to-show', () => win.hide())
})

function waitForWindow() {
  return new Promise((resolve, reject) => {
    // 同 route-probe：DP-01 之后进程里有两扇窗口，这里要的是主窗口（桌宠窗口标题是 MyAvePet）
    const pickMain = () =>
      BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.getTitle() !== 'MyAvePet') || null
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

async function waitForShell(win) {
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    try {
      const ready = await win.webContents.executeJavaScript(
        // 注意：这里用 [data-theme-btn]（两个主题按钮）而不是 .theme__btn ——
        // 背景图区那两个按钮（P2-T06 的"添加本地图片"/"不用背景图"）也共用 .theme__btn 这个类，
        // 数类名会数出 4 个来（2026-10-13 就是这么超时的）。契约要钉在 data 属性上。
        "(document.querySelectorAll('.nav__link').length === 5 && document.querySelectorAll('[data-theme-btn]').length === 2 && " +
          "!!document.querySelector('.statusbar') && !!document.querySelector('main h1') && !!document.querySelector('.shell'))",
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

/** 浏览器把 #f5f6fa 规范化成 rgb(245, 246, 250)，所以逐字比对按数值来 */
function hexToRgbText(hex) {
  const h = hex.replace('#', '')
  const n = parseInt(h, 16)
  return 'rgb(' + ((n >> 16) & 255) + ', ' + ((n >> 8) & 255) + ', ' + (n & 255) + ')'
}

function checkTokens(themeName, tokens) {
  const expected = EXPECTED[themeName]
  const diffs = []
  for (const name of Object.keys(expected)) {
    const got = tokens[name]
    const want = expected[name]
    if (got !== want && got !== hexToRgbText(want)) {
      diffs.push(name + ': 实际 ' + JSON.stringify(got) + ' / 应为 ' + want)
    }
  }
  // 反向：MyGO 那套不该有金（金是 Ave Mujica 专属），免得两套令牌串味
  if (themeName === 'mygo' && tokens['--myave-gold'] !== null) {
    diffs.push('--myave-gold 在 mygo 下不该有值，实际 ' + JSON.stringify(tokens['--myave-gold']))
  }
  return { checked: Object.keys(expected).length, diffs }
}

async function main() {
  require(OUT_MAIN)

  await app.whenReady()
  const win = await waitForWindow()
  await waitForShell(win)
  await delay(400)

  const apiCheck = await win.webContents.executeJavaScript("typeof window.myave.getTheme === 'function' && typeof window.myave.setTheme === 'function' && typeof window.myave.onThemeToggle === 'function'", true)
  if (!apiCheck) throw new Error('semantic theme IPC and dedicated shortcut subscription missing')
  check(globalShortcut.isRegistered('Control+Shift+T'), 'Ctrl+Shift+T is not registered globally')

  // 1) 默认主题（mygo）+ 令牌原值
  const before = JSON.parse(await win.webContents.executeJavaScript(READ_THEME_STATE, true))
  const beforeTokenCheck = checkTokens('mygo', before.tokens)
  line('THEME_PROBE_DEFAULT', {
    dataTheme: before.dataTheme,
    stored: before.stored,
    tokens: before.tokens,
    colors: before.colors,
    activeNavLabel: before.activeNavLabel,
    themeButtons: before.themeButtons,
    tokensMatched: beforeTokenCheck.checked - beforeTokenCheck.diffs.length,
    tokenDiffs: beforeTokenCheck.diffs
  })
  check(before.dataTheme === 'mygo', '默认主题不是 mygo，而是 ' + JSON.stringify(before.dataTheme))
  check(before.navCount === 5, '导航项 = ' + before.navCount + '，应为 5（主题改动不该影响 P2-T03 的路由）')
  check(beforeTokenCheck.diffs.length === 0, 'mygo 令牌原值对不上：' + JSON.stringify(beforeTokenCheck.diffs))

  // 2) 先钉住骨架节点身份，再点真按钮切到 mujica，同时观察 DOM
  const marked = JSON.parse(await win.webContents.executeJavaScript(MARK_SKELETON, true))
  const switched = JSON.parse(await win.webContents.executeJavaScript(CLICK_THEME_AND_WATCH, true))
  const shape = JSON.parse(await win.webContents.executeJavaScript(CHECK_SKELETON_AFTER, true))
  const after = JSON.parse(await win.webContents.executeJavaScript(READ_THEME_STATE, true))
  const afterTokenCheck = checkTokens('mujica', after.tokens)

  const colorDiffs = {}
  for (const key of Object.keys(before.colors)) {
    if (before.colors[key] !== after.colors[key]) {
      colorDiffs[key] = { mygo: before.colors[key], mujica: after.colors[key] }
    }
  }

  line('THEME_PROBE_SWITCH', {
    clickedLabel: switched.clickedLabel,
    dataThemeBefore: before.dataTheme,
    dataThemeAfter: switched.dataTheme,
    storedBefore: before.stored,
    storedAfter: switched.stored,
    colorsBefore: before.colors,
    colorsAfter: after.colors,
    changedColors: colorDiffs,
    changedColorCount: Object.keys(colorDiffs).length,
    tokens: after.tokens,
    tokensMatched: afterTokenCheck.checked - afterTokenCheck.diffs.length,
    tokenDiffs: afterTokenCheck.diffs
  })

  check(switched.error === undefined, '切换失败：' + JSON.stringify(switched.error))
  check(switched.dataTheme === 'mujica', '点按钮后 <html data-theme> = ' + JSON.stringify(switched.dataTheme) + '，应为 mujica')
  check(switched.stored === 'mujica', "localStorage['myave.theme'] = " + JSON.stringify(switched.stored) + '，应为 mujica')
  check(afterTokenCheck.diffs.length === 0, 'mujica 令牌原值对不上：' + JSON.stringify(afterTokenCheck.diffs))

  // 3) 「切换真的生效」的硬证据：同一个元素在两套主题下算出的颜色不同
  const requiredDifferences = ['shellBg', 'shellText', 'navBg', 'navBorder', 'activeBg', 'activeText', 'statusBarBg']
  const missingDiffs = requiredDifferences.filter((k) => !colorDiffs[k])
  line('THEME_PROBE_EFFECT', {
    statement: '同一个窗口、同一批 DOM 节点，只改 <html data-theme>，getComputedStyle 读到的颜色如下（左 mygo / 右 mujica）',
    evidence: colorDiffs,
    expectedAtLeast: requiredDifferences,
    missingDifferences: missingDiffs
  })
  check(missingDiffs.length === 0, '这些属性的颜色在两套主题下居然一样（主题没生效）：' + JSON.stringify(missingDiffs))
  // 两套的壳底必须一条亮一条暗，"不同"还不够
  check(
    !!colorDiffs.shellBg &&
      colorDiffs.shellBg.mygo === hexToRgbText('#f5f6fa') &&
      colorDiffs.shellBg.mujica === hexToRgbText('#15121c'),
    '壳底不是「#f5f6fa -> #15121c」：' + JSON.stringify(colorDiffs.shellBg)
  )

  // 4) 不重建 DOM：节点身份 + 骨架形状 + 子节点增删（色板读数单独算，如实报出来）
  const identity = switched.identity || {}
  const notSame = Object.keys(identity).filter((k) => identity[k] !== true)
  const shapeChecks = {
    navChildrenSame: shape.navChildrenSame,
    mainChildrenSame: shape.mainChildrenSame,
    articleChildrenSame: shape.articleChildrenSame,
    navListChildrenSame: shape.navListChildrenSame,
    statusbarChildrenSame: shape.statusbarChildrenSame,
    swatchCountSame: shape.swatchCountSame,
    navStillFiveLinks: shape.navStillFiveLinks,
    h1StillThere: shape.h1StillThere
  }
  const shapeFailed = Object.keys(shapeChecks).filter((k) => shapeChecks[k] !== true)
  line('THEME_PROBE_NO_REBUILD', {
    statement: '切主题 = 只在 <html> 上改一次 data-theme 属性；组件不卸载、DOM 不重建',
    markedNodesMissing: marked.missing,
    identitySameAfterSwitch: identity,
    nodesNotSame: notSame,
    skeletonShape: shapeChecks,
    skeletonShapeFailed: shapeFailed,
    childListInSkeleton: switched.childListInSkeleton,
    childListInSkeletonSamples: switched.childListMutationSamples,
    childListInSwatchReadout: switched.childListInSwatchReadout,
    dataThemeAttributeMutations: switched.dataThemeAttrMutations,
    attributeMutations: switched.attributeMutations,
    mutationTotal: switched.mutationTotal,
    note:
      'childListInSwatchReadout 是主题定制页色板里"色号"文字的更新（令牌换了值，读出来的十六进制自然跟着变），' +
      '属于读数、不是重建；骨架内的子节点增删（childListInSkeleton）必须为 0。'
  })
  check(marked.missing.length === 0, '有骨架节点没找到，探测不完整：' + JSON.stringify(marked.missing))
  check(notSame.length === 0, '切换后这些节点不是同一个 DOM 节点了（说明被重建）：' + JSON.stringify(notSame))
  check(shapeFailed.length === 0, '切换后骨架形状变了：' + JSON.stringify(shapeFailed.map((k) => k + ':' + shapeChecks[k])))
  check(switched.dataThemeAttrMutations >= 1, '没观察到 <html> 上的 data-theme 属性变化（切换机制不对）')
  check(
    switched.childListInSkeleton === 0,
    '骨架里出现了 ' + switched.childListInSkeleton + ' 次子节点增删（不该重建 DOM）：' +
      JSON.stringify(switched.childListMutationSamples)
  )

  // 4.5) 字体探针：主人圈定的"方案 C · 柔和圆体"是不是真落在界面上、文件是不是真加载了
  await win.webContents.executeJavaScript('document.fonts.ready', true).catch(() => null)
  await delay(300)
  const fonts = JSON.parse(await win.webContents.executeJavaScript(PROBE_FONTS, true))
  const stackHas = (stack, name) => typeof stack === 'string' && stack.indexOf(name) >= 0
  const fontChecks = {
    bodyTokenHasNotoSansSc: stackHas(fonts.tokens.body, 'Noto Sans SC'),
    bodyTokenHasMplus: stackHas(fonts.tokens.body, 'M PLUS Rounded 1c'),
    displayTokenHasMplus: stackHas(fonts.tokens.display, 'M PLUS Rounded 1c'),
    monoTokenHasJetBrains: stackHas(fonts.tokens.mono, 'JetBrains Mono'),
    h1UsesDisplayStack: stackHas(fonts.computed.h1, 'M PLUS Rounded 1c'),
    navUsesBodyStack: stackHas(fonts.computed.navLabel, 'Noto Sans SC'),
    statusbarUsesBodyStack: stackHas(fonts.computed.statusbar, 'Noto Sans SC'),
    monoCodeUsesMonoStack: stackHas(fonts.computed.monoCode, 'JetBrains Mono'),
    fontsCheckNotoSansSc: fonts.fontsCheck.notoSansSc === true,
    fontsCheckMplus: fonts.fontsCheck.mplusRounded1c === true,
    fontsCheckJetBrainsMono: fonts.fontsCheck.jetbrainsMono === true,
    cjkWidthDiffers: fonts.cjkWidthProbe.differs === true,
    titleWidthDiffers: fonts.titleWidthProbe.differs === true
  }
  const fontFailed = Object.keys(fontChecks).filter((k) => fontChecks[k] !== true)
  line('FONT_PROBE', {
    statement: '主人圈定的三款字体（Noto Sans SC / M PLUS Rounded 1c / JetBrains Mono）已随包分发并真的生效',
    tokens: fonts.tokens,
    computed: fonts.computed,
    fontsCheck: fonts.fontsCheck,
    cjkWidthProbe: fonts.cjkWidthProbe,
    titleWidthProbe: fonts.titleWidthProbe,
    checks: fontChecks,
    failed: fontFailed,
    loadedFaces: fonts.loadedFaces,
    note:
      'cjkWidthProbe / titleWidthProbe 是"最硬"的那条证据：带字体栈与纯系统兜底渲染同一段字的宽度不同，' +
      '说明渲染真的走了字体文件，而不是只写了个名字。'
  })
  check(fontFailed.length === 0, '字体自检没过：' + JSON.stringify(fontFailed.map((k) => k + '=' + fontChecks[k])))

  // 5) 刷新后主题保持（用 localStorage，不碰 settings 表）
  await new Promise((resolve) => {
    win.webContents.once('did-finish-load', resolve)
    win.webContents.reload()
  })
  await waitForShell(win)
  await delay(400)
  const afterReload = JSON.parse(await win.webContents.executeJavaScript(READ_THEME_STATE, true))
  line('THEME_PROBE_RELOAD_KEEP', {
    dataThemeAfterReload: afterReload.dataTheme,
    stored: afterReload.stored,
    shellBgAfterReload: afterReload.colors.shellBg,
    kept: afterReload.dataTheme === 'mujica'
  })
  check(afterReload.dataTheme === 'mujica', '刷新后 data-theme = ' + JSON.stringify(afterReload.dataTheme) + '，主题没保持')
  check(
    afterReload.colors.shellBg === hexToRgbText('#15121c'),
    '刷新后壳底不是暗色：' + JSON.stringify(afterReload.colors.shellBg)
  )

  // 6) 收尾：切回 mygo，别把探测状态留在用户 profile 里
  await win.webContents.executeJavaScript("document.querySelectorAll('.theme__btn')[0].click(); true", true)
  await delay(250)
  const restored = JSON.parse(await win.webContents.executeJavaScript(READ_THEME_STATE, true))
  line('THEME_PROBE_RESTORED', { dataTheme: restored.dataTheme, stored: restored.stored })
  check(restored.dataTheme === 'mygo', '收尾没切回 mygo：' + JSON.stringify(restored.dataTheme))

  if (failures.length > 0) {
    line('THEME_PROBE_FAIL', failures)
    app.exit(1)
    return
  }
  line('THEME_PROBE_OK', {
    defaultTheme: 'mygo',
    switchWorks: true,
    colorsDiffer: Object.keys(colorDiffs).length + ' 项',
    noDomRebuild: true,
    reloadKeepsTheme: true,
    tokensFromTaskSpec: true,
    fontsFromOwnerChoice: true
  })
  app.exit(0)
}

const guard = setTimeout(() => {
  process.stderr.write('THEME_PROBE_TIMEOUT\n')
  app.exit(1)
}, TOTAL_TIMEOUT_MS)

main()
  .catch((err) => {
    clearTimeout(guard)
    process.stdout.write('THEME_PROBE_ERROR ' + String(err && err.message ? err.message : err) + '\n')
    app.exit(1)
  })
  .finally(() => {
    clearTimeout(guard)
  })
