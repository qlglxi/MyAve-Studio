/**
 * 真机探针 · AI 聊天端到端（P4-T02 / T03 的"真的能收发"证据）
 *
 * 跑法（必须在 electron 里跑；纯 node 起不了窗口，也读不了 safeStorage）：
 *   Remove-Item Env:\ELECTRON_RUN_AS_NODE
 *   npm run probe:chat
 *
 * 它做的是**全链路**：起一个本地假的 OpenAI 兼容服务端 → 用界面上的表单存一份指向它的配置 →
 * 让软件自己加密存密钥 → 去聊天页点「新建会话」→ 发一句话 → 等回复 → 再去库里核对消息。
 *
 * 为什么值得这么麻烦：单元自检只能测"拼字符串"，而这条链路真正容易翻车的地方
 * （密钥加密能不能落地、网关能不能用上这份配置、消息有没有真的落库）只有真机跑得出来。
 *
 * 隔离：userData、数据库、密钥文件全部指到临时目录，跑完删掉 —— 不碰主人自己的配置与草稿。
 */
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const http = require('node:http')

if (process.env.ELECTRON_RUN_AS_NODE) {
  console.error('这个探针必须在真 electron 里跑（先 Remove-Item Env:\\ELECTRON_RUN_AS_NODE）')
  app.exit(2)
}

const DESKTOP = path.resolve(__dirname, '..')

const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'myave-chat-probe-'))
fs.mkdirSync(path.join(TEMP, 'profile'), { recursive: true })

// 库与配置全部隔离到临时目录（必须在 app ready 之前设好）
const PROBE_DB = path.join(TEMP, 'probe.db')
// 首启流程会在此创建测试库并播种默认角色。
process.env.MYAVE_DB = PROBE_DB
app.setPath('userData', path.join(TEMP, 'profile'))

let pass = 0
let fail = 0
function check(ok, label, extra = '') {
  if (ok) {
    pass += 1
    console.log(`  ok  ${label}`)
  } else {
    fail += 1
    console.log(`  FAIL ${label}${extra ? ' :: ' + extra : ''}`)
  }
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 本地假的 OpenAI 兼容服务端：只监听 127.0.0.1，不出网 */
const MOCK_PORT = 18991
const MOCK_BASE = `http://127.0.0.1:${MOCK_PORT}/v1`
const REPLY = 'pong：收到你的消息了。'

function startMockServer() {
  const seen = []
  const server = http.createServer((req, res) => {
    const send = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(body))
    }
    if (req.url && req.url.includes('/models')) {
      seen.push('models')
      return send(200, { object: 'list', data: [{ id: 'mock-chat' }] })
    }
    if (req.url && req.url.includes('/chat/completions')) {
      seen.push('chat')
      return send(200, {
        id: 'chatcmpl-mock',
        object: 'chat.completion',
        model: 'mock-chat',
        choices: [{ index: 0, message: { role: 'assistant', content: REPLY }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 21, completion_tokens: 8, total_tokens: 29 }
      })
    }
    return send(404, { error: { message: 'not found' } })
  })
  server.listen(MOCK_PORT, '127.0.0.1')
  return { server, seen }
}

// 必须在 ready 之前 require：主进程在模块加载时就会注册自定义协议
require(path.join(DESKTOP, 'out', 'main', 'index.js'))

const { server: mock, seen } = startMockServer()

/** 等主窗口（排除桌宠窗口） */
function waitWindow() {
  return new Promise((resolve, reject) => {
    const pick = () => BrowserWindow.getAllWindows().find((w) => w.getTitle() !== 'MyAvePet' && !w.isDestroyed())
    const found = pick()
    if (found) return resolve(found)
    const timer = setTimeout(() => reject(new Error('等主窗口超时')), 20000)
    app.on('browser-window-created', () => {
      const w = pick()
      if (w) {
        clearTimeout(timer)
        resolve(w)
      }
    })
  })
}

/** 在页面里反复试一段断言，直到为真或超时 */
async function waitFor(win, expression, timeoutMs = 8000, label = '条件') {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const ok = await win.webContents.executeJavaScript(`(() => { try { return Boolean(${expression}) } catch { return false } })()`, true)
    if (ok) return true
    await delay(200)
  }
  console.log(`  (等超时：${label})`)
  return false
}

/** 读库里的消息（同一个进程里另开一个只读连接） */
function readDbMessages() {
  const Database = require('better-sqlite3')
  const db = new Database(PROBE_DB, { readonly: true })
  try {
    return db.prepare('SELECT role, content FROM messages ORDER BY id').all()
  } finally {
    db.close()
  }
}

app.whenReady().then(async () => {
  const win = await waitWindow()
  win.show()
  win.setSize(1280, 800)
  await delay(1200)

  console.log('\n[1] 没配接口时：聊天页如实说明，输入框禁用（不假装能发）')
  await win.webContents.executeJavaScript("location.hash = '#/chat'", true)
  await delay(900)
  check(await waitFor(win, "document.querySelector('[data-testid=\"chat-unconfigured\"]')"), '有"还没配好接口"的提示条')
  const inputDisabled = await win.webContents.executeJavaScript(
    "(() => { const el = document.querySelector('[data-testid=\"chat-input\"]'); return el ? el.disabled : null })()",
    true
  )
  check(inputDisabled === true, '输入框是禁用的', String(inputDisabled))
  const sendDisabled = await win.webContents.executeJavaScript(
    "(() => { const el = document.querySelector('[data-testid=\"chat-send\"]'); return el ? el.disabled : null })()",
    true
  )
  check(sendDisabled === true, '发送按钮是禁用的', String(sendDisabled))

  console.log('\n[2] 用界面存一份指向本地假服务端的配置（密钥走真加密存储）')
  await win.webContents.executeJavaScript("location.hash = '#/settings'", true)
  await delay(900)
  const filled = await win.webContents.executeJavaScript(
    `(() => {
      const fill = (sel, value) => {
        const el = document.querySelector(sel)
        if (!el) return false
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
        setter.call(el, value)
        el.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      }
      const a = fill('[data-testid="ai-name"]', '探针')
      const b = fill('[data-testid="ai-url"]', ${JSON.stringify(MOCK_BASE)})
      const c = fill('[data-testid="ai-model"]', 'mock-chat')
      const d = fill('[data-testid="ai-key"]', 'sk-probe-1234567890abcdef')
      return a && b && c && d
    })()`,
    true
  )
  check(filled === true, '配置表单四个字段都填上了')
  await win.webContents.executeJavaScript("document.querySelector('[data-testid=\"ai-save\"]').click()", true)
  const tested = await waitFor(
    win,
    "document.querySelector('[data-testid=\"ai-test-result\"]') && document.querySelector('[data-testid=\"ai-test-result\"]').innerText.includes('连通正常')",
    12000,
    '连通性测试通过'
  )
  check(tested, '保存后自动连通性测试通过（说明密钥真的解密出来发给了服务端）')
  check(seen.includes('models') && seen.includes('chat'), '假服务端确实收到了两个请求', JSON.stringify(seen))

  console.log('\n[3] 聊天页：新建会话 → 发一句话 → 收到回复')
  await win.webContents.executeJavaScript("location.hash = '#/chat'", true)
  await delay(1000)
  check(await waitFor(win, "!document.querySelector('[data-testid=\"chat-unconfigured\"]')"), '配好之后提示条消失')
  await win.webContents.executeJavaScript("document.querySelector('[data-testid=chat-new-toggle]').click()", true)
  await win.webContents.executeJavaScript(
    "(() => { const b = document.querySelector('[data-testid^=\"chat-character-\"]'); if (b) b.click(); return Boolean(b) })()",
    true
  )
  await delay(900)
  const sessionCount = await win.webContents.executeJavaScript(
    "document.querySelectorAll('[data-testid=\"chat-session\"]').length",
    true
  )
  check(sessionCount >= 1, '新建会话出现在会话列表里', String(sessionCount))

  await win.webContents.executeJavaScript(
    `(() => {
      const input = document.querySelector('[data-testid="chat-input"]')
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
      setter.call(input, '你好，我是从界面发出来的')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`,
    true
  )
  await delay(300)
  await win.webContents.executeJavaScript("document.querySelector('[data-testid=\"chat-send\"]').click()", true)
  const replied = await waitFor(
    win,
    "Array.from(document.querySelectorAll('[data-testid=\"chat-message\"]')).some((el) => el.innerText.includes('pong'))",
    15000,
    '回复气泡出现'
  )
  check(replied, '回复出现在界面上（含 pong）')
  const bubbles = await win.webContents.executeJavaScript(
    "document.querySelectorAll('[data-testid=\"chat-message\"]').length",
    true
  )
  check(bubbles >= 2, '界面上至少有一问一答两条气泡', String(bubbles))

  console.log('\n[4] 库里核对：消息真的落库了（不是只显示在界面上）')
  const rows = readDbMessages()
  check(rows.length === 2, 'messages 表里正好 2 条', String(rows.length))
  check(rows[0]?.role === 'user' && rows[0].content.includes('从界面发出来'), '第一条是用户那句话', JSON.stringify(rows[0]))
  check(rows[1]?.role === 'assistant' && rows[1].content.includes('pong'), '第二条是助手回复', JSON.stringify(rows[1]))

  console.log('\n[5] 收尾：删会话（消息应级联删除）')
  await win.webContents.executeJavaScript(
    "(() => { const b = document.querySelector('[data-testid=\"chat-session\"] .row__del'); if (b) b.click(); return Boolean(b) })()",
    true
  )
  await delay(200)
  await win.webContents.executeJavaScript(
    "(() => { const b = document.querySelector('.row__del--on'); if (b) b.click(); return Boolean(b) })()",
    true
  )
  await delay(600)
  check(readDbMessages().length === 0, '删会话后 messages 清零（级联删除生效）', String(readDbMessages().length))

  mock.close()
  try {
    fs.rmSync(TEMP, { recursive: true, force: true })
  } catch {
    // 清理失败不影响结论
  }
  console.log(`\n结论：通过 ${pass} 项，失败 ${fail} 项`)
  app.exit(fail === 0 ? 0 : 1)
}).catch((err) => {
  console.error('探针崩了：', err)
  mock.close()
  app.exit(2)
})
