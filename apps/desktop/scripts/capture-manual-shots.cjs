/**
 * 使用说明书配图截图（软著文档作业用）
 *
 * 干什么：真起一次应用（真实的 main → preload → 渲染层），把五个模块页 + 两套主题
 * 各截一张**完整窗体**图，存到 docs/软著/shots/。
 *
 * 为什么不用手截：手截容易漏页、尺寸不一、还会把别的窗口拍进去；
 * 这个脚本用 webContents.capturePage()（只拍窗口内容，尺寸固定 1280x800），可重复跑。
 *
 * 跑法（必须真 electron，先 build）：
 *   Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
 *   cd <工作区>\apps\desktop
 *   & '<盘符>:\toolchain\node\node.exe' node_modules\electron\cli.js scripts/capture-manual-shots.cjs
 *   （或 npm run shots:manual）
 *
 * 用的库：默认用仓库里的 db/myave.db（这样状态条显示的是真库），
 * 需要隔离时用 MYAVE_DB 指到别处。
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
const { app, BrowserWindow } = electron

if (!app || typeof app.whenReady !== 'function') {
  console.error(
    '本脚本必须在真正的 electron 里跑（现在拿到的是字符串）—— 环境里有 ELECTRON_RUN_AS_NODE 时会这样。\n' +
      '  Remove-Item Env:\\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue'
  )
  process.exit(2)
}

// 截图要"完整窗体"，所以**不**走冒烟逻辑（那一套会立刻退出）
delete process.env.MYAVE_SMOKE

const OUT_MAIN = path.join(__dirname, '..', 'out', 'main', 'index.js')
if (!fs.existsSync(OUT_MAIN)) {
  console.error('找不到构建产物 ' + OUT_MAIN + '，先跑 npm run build')
  process.exit(2)
}

/*
 * 【2026-10-13 修】让截图跑在**和生产一样的路径**下。
 *
 * 坑：`electron scripts/capture-manual-shots.cjs` 这种启动方式，Electron 会把
 * **appPath 认成脚本所在的 scripts/ 目录**（而不是 apps/desktop），于是
 *   · 内置背景图/音乐目录解析成 `scripts/assets/theme|audio`（那里什么都没有）；
 *   · userData 变成 `Roaming\Electron`（另一个空偏好目录）。
 * 结果截图里的主题页会出现"曲子找不到文件了"这种**截图工具自己造出来的**假状态，
 * 拿去做说明书就是错的（上一版图 4 就踩了这个）。
 * 两个环境变量正是 data-paths.ts 给自检留的注入点，指回真实的 assets/ 就行；
 * userData 显式对齐到真实应用名，保证主题/自定义方案/偏好都是真的那一份。
 */
const APP_DIR = path.join(__dirname, '..')
process.env.MYAVE_BG_BUILTIN_DIR = path.join(APP_DIR, 'assets', 'theme')
process.env.MYAVE_AUDIO_BUILTIN_DIR = path.join(APP_DIR, 'assets', 'audio')
try {
  app.setPath('userData', path.join(app.getPath('appData'), 'MyAve Studio'))
} catch (err) {
  console.error('设置 userData 失败：' + String(err))
}

const OUT_DIR = process.env.MYAVE_SHOTS_DIR
  ? path.resolve(process.env.MYAVE_SHOTS_DIR)
  : path.resolve(__dirname, '..', '..', '..', 'docs', '软著', 'shots')

/** 要拍的页面（顺序 = 文档里的图号顺序） */
const SHOTS = [
  { file: '01-mygo-theme.png', hash: '#/theme', theme: 'mygo', waitMs: 900 },
  { file: '02-mujica-theme.png', hash: '#/theme', theme: 'mujica', waitMs: 900 },
  // 主题页的几个分区各来一张（P2-T06~T09 的功能都在这一页的下半部分）
  { file: '03-theme-background.png', hash: '#/theme', theme: 'mygo', scroll: '[data-bg-preview]', waitMs: 900 },
  {
    file: '04-theme-music.png',
    hash: '#/theme',
    theme: 'mygo',
    // 滚到**播放器控件**（不是曲目列表）：要让图里看到"正在播放"与进度在走
    scroll: '[data-audio-player]',
    // 把音乐真放起来再拍，这样图里是播放中的真实状态，而不是一张静止的控制面板
    before: 'const b = document.querySelector("[data-audio-toggle]"); if (b) b.click();',
    waitMs: 1500
  },
  { file: '05-theme-linkage.png', hash: '#/theme', theme: 'mygo', scroll: '[data-linkage]', waitMs: 900 },
  { file: '06-theme-custom.png', hash: '#/theme', theme: 'mygo', scroll: '[data-custom]', waitMs: 900 },
  { file: '07-settings.png', hash: '#/settings', theme: 'mygo', waitMs: 700 },
  {
    // AI 聊天（P4-T02/T03）：打开演示库里那段样例会话，能看到消息与时间轴
    file: '08-chat.png',
    hash: '#/chat',
    theme: 'mygo',
    before: `
      await new Promise((r) => setTimeout(r, 700))
      const session = document.querySelector('[data-testid="chat-session"] button')
      if (session) session.click()
      await new Promise((r) => setTimeout(r, 900))
      return true
    `,
    waitMs: 900
  },
  { file: '09-workbench.png', hash: '#/workbench', theme: 'mygo', waitMs: 700 },
  { file: '10-lines.png', hash: '#/lines', theme: 'mygo', waitMs: 700 }
]

/*
 * 2026-10-20 新增：设置中心与台词检索的**真状态**截图（作业要"增删改 / 查询 / 统计"的完整窗体）。
 *
 * 做法：
 *   1. 起一个本地假的 OpenAI 兼容服务端（只监听 127.0.0.1，不出网），让"连通性测试"能真的成功；
 *   2. 用**界面上的输入框**填一份配置（派发 input 事件，等于真打字），再点保存按钮 ——
 *      不绕过界面直接调 API，否则截图里体现不了"这个功能真的能用"；
 *   3. 台词检索用演示库（db/_manual_demo.db，156 行样例台词）查一个真能命中的词。
 */
const MOCK_PORT = 18999
const MOCK_BASE = `http://127.0.0.1:${MOCK_PORT}/v1`

function startMockServer() {
  const http = require('node:http')
  const server = http.createServer((req, res) => {
    const send = (code, body) => {
      const payload = JSON.stringify(body)
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
      res.end(payload)
    }
    if (req.url && req.url.includes('/models')) {
      return send(200, { object: 'list', data: [{ id: 'mock-chat' }, { id: 'mock-chat-mini' }] })
    }
    if (req.url && req.url.includes('/chat/completions')) {
      return send(200, {
        id: 'chatcmpl-mock',
        object: 'chat.completion',
        model: 'mock-chat',
        choices: [{ index: 0, message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 12, completion_tokens: 1, total_tokens: 13 }
      })
    }
    return send(404, { error: { message: 'not found' } })
  })
  server.listen(MOCK_PORT, '127.0.0.1')
  return server
}

/** 在页面里"像人一样"填空：Vue 的 v-model 认 input 事件，直接改 value 它看不见 */
const FILL_AI_FORM = `
  const fill = (sel, value) => {
    const el = document.querySelector(sel)
    if (!el) return false
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  }
  fill('[data-testid="ai-name"]', '主力接口')
  fill('[data-testid="ai-url"]', ${JSON.stringify(MOCK_BASE)})
  fill('[data-testid="ai-model"]', 'mock-chat')
  fill('[data-testid="ai-key"]', 'sk-mock-1234567890abcdef')
`

const EXTRA_SHOTS = [
  {
    file: '07-settings.png',
    hash: '#/settings',
    theme: 'mygo',
    before: FILL_AI_FORM + 'return true;',
    waitMs: 900
  },
  {
    file: '12-settings-test.png',
    hash: '#/settings',
    theme: 'mygo',
    before: `
      const save = document.querySelector('[data-testid="ai-save"]')
      if (save) save.click()
      await new Promise((r) => setTimeout(r, 2500))
      const el = document.querySelector('[data-testid="ai-section-test"]')
      if (el) el.scrollIntoView({ block: 'start' })
      return true
    `,
    waitMs: 1200
  },
  {
    // 角色管理 · 自建表单（P4-T04/T06）：点开「新建角色」，七项字段全在图上
    file: '22-character-editor.png',
    hash: '#/chat',
    theme: 'mygo',
    before: `
      await new Promise((r) => setTimeout(r, 700))
      const list = document.querySelector('.ce__tools button:last-child')
      if (list) list.click()
      await new Promise((r) => setTimeout(r, 400))
      const add = document.querySelector('[data-testid="character-new"]')
      if (add) add.click()
      await new Promise((r) => setTimeout(r, 600))
      const panel = document.querySelector('[data-testid="character-editor"]')
      if (panel) panel.scrollIntoView({ block: 'start' })
      return true
    `,
    waitMs: 900
  },
  {
    // AI 聊天 · 已配好接口（P4）：存完配置后真发一句，截到回复气泡
    file: '21-chat-live.png',
    hash: '#/chat',
    theme: 'mygo',
    before: `
      await new Promise((r) => setTimeout(r, 800))
      const who = document.querySelector('[data-testid^="chat-character-"]')
      if (who) who.click()
      await new Promise((r) => setTimeout(r, 700))
      const input = document.querySelector('[data-testid="chat-input"]')
      if (input) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
        setter.call(input, '晚上好，今天也一起练琴吧')
        input.dispatchEvent(new Event('input', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 200))
        const send = document.querySelector('[data-testid="chat-send"]')
        if (send) send.click()
      }
      await new Promise((r) => setTimeout(r, 2500))
      return true
    `,
    waitMs: 1200
  },
  {
    // 桌宠设置（DP-08）：设置中心里的桌宠分区
    file: '24-pet-settings.png',
    hash: '#/settings',
    theme: 'mygo',
    before: `
      await new Promise((r) => setTimeout(r, 700))
      const panel = document.querySelector('[data-testid="pet-settings"]')
      if (panel) panel.scrollIntoView({ block: 'start' })
      return true
    `,
    waitMs: 900
  },
  {
    file: '13-settings-usage.png',
    hash: '#/settings',
    theme: 'mygo',
    before: `
      const el = document.querySelector('[data-testid="ai-section-usage"]')
      if (el) el.scrollIntoView({ block: 'start' })
      return true
    `,
    waitMs: 1200
  },
  {
    file: '14-settings-list.png',
    hash: '#/settings',
    theme: 'mujica',
    before: `
      const el = document.querySelector('[data-testid="ai-section-list"]')
      if (el) el.scrollIntoView({ block: 'start' })
      return true
    `,
    waitMs: 900
  },
  {
    // 「删除」的二次确认态：证明删除是真有确认，而不是点一下就没了
    file: '16-settings-delete.png',
    hash: '#/settings',
    theme: 'mygo',
    before: `
      const buttons = document.querySelectorAll('[data-testid="ai-row"] .btn--danger')
      if (buttons.length > 0) buttons[0].click()
      await new Promise((r) => setTimeout(r, 400))
      const el = document.querySelector('[data-testid="ai-section-list"]')
      if (el) el.scrollIntoView({ block: 'start' })
      return true
    `,
    waitMs: 900
  },
  {
    // 剧情浏览 · 按集（P3-T06）：切到浏览模式，看到 26 集的条数
    file: '18-lines-browse-episodes.png',
    hash: '#/lines',
    theme: 'mygo',
    before: `
      const tab = document.querySelector('[data-lines-mode-browse]')
      if (tab) tab.click()
      await new Promise((r) => setTimeout(r, 800))
      const el = document.querySelector('[data-testid="lines-browse"]')
      if (el) el.scrollIntoView({ block: 'start' })
      return true
    `,
    waitMs: 900
  },
  {
    // 剧情浏览 · 人工标注（P3-T04）：打开「未标注」组，每条台词旁边有「标给…」下拉框
    file: '20-lines-labeling.png',
    hash: '#/lines',
    theme: 'mygo',
    before: `
      const browse = document.querySelector('[data-lines-mode-browse]')
      if (browse) browse.click()
      await new Promise((r) => setTimeout(r, 700))
      const tab = document.querySelector('[data-lines-mode="character"]')
      if (tab) tab.click()
      await new Promise((r) => setTimeout(r, 400))
      const unlabeled = document.querySelector('[data-lines-unlabeled] button')
      if (unlabeled) unlabeled.click()
      await new Promise((r) => setTimeout(r, 900))
      const panel = document.querySelector('[data-testid="lines-browse-panel"]')
      if (panel) panel.scrollIntoView({ block: 'start' })
      return true
    `,
    waitMs: 1000
  },
  {
    // 剧情浏览 · 剧情线（P3-T06）：切到剧情线，填一个集标题（不点保存，截到"改完待保存"的样子）
    file: '19-lines-browse-story.png',
    hash: '#/lines',
    theme: 'mygo',
    before: `
      const story = document.querySelector('[data-lines-mode="story"]')
      if (story) story.click()
      await new Promise((r) => setTimeout(r, 500))
      const input = document.querySelector('[data-lines-title-input="mygo-3"]')
      if (input) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
        setter.call(input, '春日影')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
      await new Promise((r) => setTimeout(r, 300))
      const el = document.querySelector('[data-testid="lines-browse"]')
      if (el) el.scrollIntoView({ block: 'start' })
      return true
    `,
    waitMs: 900
  },
  {
    // 字幕导入区（P3-T01）：只截空态卡片（文件选择器没法自动点，截到卡片本身就够了）
    file: '17-subtitle-import.png',
    hash: '#/lines',
    theme: 'mygo',
    before: `
      const el = document.querySelector('[data-testid="subtitle-import"]')
      if (el) el.scrollIntoView({ block: 'start' })
      return true
    `,
    waitMs: 900
  },
  {
    // 台词检索：真打字 + 真点搜索，结果里能看到命中高亮与计数
    file: '15-lines-search.png',
    hash: '#/lines',
    theme: 'mygo',
    before: `
      const input = document.querySelector('[data-testid="lines-query"]')
      if (input) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
        setter.call(input, '迷子')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
      await new Promise((r) => setTimeout(r, 200))
      const button = document.querySelector('[data-testid="lines-search"]')
      if (button) button.click()
      await new Promise((r) => setTimeout(r, 1200))
      return true
    `,
    waitMs: 900
  }
]

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function captureMainWindow() {
  const win = await new Promise((resolve, reject) => {
    const pick = () => BrowserWindow.getAllWindows().find((w) => w.getTitle() !== 'MyAvePet' && !w.isDestroyed())
    const found = pick()
    if (found) {
      resolve(found)
      return
    }
    const timer = setTimeout(() => reject(new Error('等主窗口超时')), 20000)
    app.on('browser-window-created', () => {
      const w = pick()
      if (w) {
        clearTimeout(timer)
        resolve(w)
      }
    })
  })

  // 截图期间必须真显示：隐藏窗口在部分平台上截出来是空白
  win.show()
  win.setSize(1280, 800)
  await delay(600)
  return win
}

/*
 * 【2026-10-13 修】必须在 app ready **之前** require 真 main：
 * 它在模块加载时就调 protocol.registerSchemesAsPrivileged（背景图自定义协议，P2-T06），
 * ready 之后再调会直接抛 "should be called before app is ready" —— 这个脚本以前是写在
 * whenReady() 里面 require 的，加了背景图之后就必然起不来。
 */
// 截图要有台词可查：默认指向演示库（156 行样例台词），真库不会被改动
if (!process.env.MYAVE_DB) {
  process.env.MYAVE_DB = path.resolve(__dirname, '..', '..', '..', 'db', '_manual_demo.db')
}
const mockServer = startMockServer()

require(OUT_MAIN)

app.whenReady().then(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true })

  const win = await captureMainWindow()
  const written = []

  for (const shot of [...SHOTS, ...EXTRA_SHOTS]) {
    await win.webContents.executeJavaScript(`(() => { location.hash = ${JSON.stringify(shot.hash)} })()`, true)
    await win.webContents.executeJavaScript(
      `(() => { document.documentElement.dataset.theme = ${JSON.stringify(shot.theme)} })()`,
      true
    )
    await delay(shot.waitMs)
    // 需要往下滚才看得见的分区（主题页很长）：先把目标区滚到视野里再拍
    if (shot.scroll) {
      await win.webContents.executeJavaScript(
        `(() => {
          const el = document.querySelector(${JSON.stringify(shot.scroll)});
          if (el) el.scrollIntoView({ block: 'start' });
          return Boolean(el);
        })()`,
        true
      )
      await delay(400)
    }
    // 有的图要"先做一步操作"（比如把音乐放起来）再拍
    if (shot.before) {
      await win.webContents.executeJavaScript(`(async () => { ${shot.before} return true; })()`, true)
      await delay(shot.waitMs)
    }
    const image = await win.webContents.capturePage()
    const target = path.join(OUT_DIR, shot.file)
    fs.writeFileSync(target, image.toPNG())
    const size = image.getSize()
    // 每次顺手报一下"拍到的到底是哪个页面"：截图工具自己造出来的假状态（拍错页）必须当场看得见，
    // 否则就会像 2026-10-13 那次一样，把别的页面当主题页写进说明书。
    const seen = await win.webContents.executeJavaScript(
      `(() => {
        const main = document.querySelector('main') || document.body;
        return {
          hash: location.hash,
          h1: (document.querySelector('h1') || {}).textContent || '',
          head: (main.innerText || '').replace(/\\s+/g, ' ').slice(0, 24)
        };
      })()`,
      true
    )
    written.push({ file: shot.file, width: size.width, height: size.height, hash: seen.hash, h1: seen.h1 })
    console.log(`SHOT ${shot.file} ${size.width}x${size.height} ${seen.hash} ${seen.h1} 「${seen.head}」`)
  }

  // 桌宠窗口单独一张（它是独立的小窗，截出来就是它自己的样子）
  const pet = BrowserWindow.getAllWindows().find((w) => w.getTitle() === 'MyAvePet' && !w.isDestroyed())
  if (pet) {
    pet.showInactive()
    // 桌宠的台词气泡是加载后 1.5 秒才冒出来的，而且 9 秒后自动消失；
    // 重新加载一次再等一会，才能稳定拍到气泡（否则拍到的多半是空的占位块）
    pet.webContents.reload()
    await delay(2800)
    const image = await pet.webContents.capturePage()
    const target = path.join(OUT_DIR, '11-pet.png')
    fs.writeFileSync(target, image.toPNG())
    const size = image.getSize()
    written.push({ file: '11-pet.png', width: size.width, height: size.height })
    console.log(`SHOT 11-pet.png ${size.width}x${size.height}`)

    // DP-07 陪伴提醒：直接给桌宠窗口推一条提醒（截图用；真实触发由主进程调度）
    pet.webContents.send('pet:companion', {
      kind: 'sit',
      text: '……你打算一直坐着到什么时候？站起来走两步。别让我说第二遍。',
      label: '提醒',
      tone: 'move'
    })
    await delay(600)
    const reminder = await pet.webContents.capturePage()
    fs.writeFileSync(path.join(OUT_DIR, '25-pet-reminder.png'), reminder.toPNG())
    const reminderSize = reminder.getSize()
    written.push({ file: '25-pet-reminder.png', width: reminderSize.width, height: reminderSize.height })
    console.log(`SHOT 25-pet-reminder.png ${reminderSize.width}x${reminderSize.height}`)

    // DP-05 右键菜单：在占位块上派发一次 contextmenu，把菜单拍下来
    await pet.webContents.executeJavaScript(
      `(() => {
        const target = document.querySelector('.pet-placeholder') || document.body
        const rect = target.getBoundingClientRect()
        target.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true,
          clientX: rect.left + 40,
          clientY: rect.top + 40
        }))
        return Boolean(document.querySelector('.pet-menu'))
      })()`,
      true
    )
    await delay(500)
    const menu = await pet.webContents.capturePage()
    fs.writeFileSync(path.join(OUT_DIR, '23-pet-menu.png'), menu.toPNG())
    const menuSize = menu.getSize()
    written.push({ file: '23-pet-menu.png', width: menuSize.width, height: menuSize.height })
    console.log(`SHOT 23-pet-menu.png ${menuSize.width}x${menuSize.height}`)
  } else {
    console.log('SHOT 11-pet.png 跳过（没找到桌宠窗口）')
  }

  mockServer.close()
  console.log('SHOTS_DONE ' + JSON.stringify({ dir: OUT_DIR, files: written }))
  app.exit(0)
})
