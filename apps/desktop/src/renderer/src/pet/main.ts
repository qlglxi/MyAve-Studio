/*
 * 桌宠渲染入口（DP-01 占位 + DP-04 台词气泡）。
 *
 * 这一版做两件事：
 *   1. 透明窗口里一块**占位**（形象/动作是 DP-02 的活，要先问主人，不动）；
 *   2. 台词气泡（DP-04）：向主进程要一句"这只桌宠自己的"台词，冒一会儿自动消失，
 *      点一下让主窗口切到台词库并定位到那一条。
 *
 * 三条红线（写在代码里，改的时候别越）：
 *   · 气泡里的话**只能来自台词库**：主进程回 `quote: null`（没数据 / 免打扰）时就什么都不显示，
 *     绝不在这里编一句；
 *   · 渲染层**不碰数据库**：只调 preload 暴露的两个语义化方法；
 *   · 气泡不许挡住操作：`pointer-events` 只在气泡本体上开，其余区域仍然穿透。
 *
 * 刻意不引入 Vue / 路由：占位 + 一个气泡，原生 DOM 够了。
 */
import './pet.css'
import { QUOTE_VISIBLE_MS } from '@shared/pet-quotes'
import type { PetQuote } from '@shared/pet-quotes'
import type { ReminderKind, ReminderMessage } from '@shared/pet-companion'
import type { PetSettings } from '@shared/pet-settings'
import { PET_CHARACTERS, type PetCharacter } from '@shared/pet-settings'
import { petBlinkFrame, petFigure } from '@renderer/assets/pet'
import { openPetMenu, type MenuAction } from './menu'

/** 给自检用的标记：证明这个独立入口真的跑起来了（而不是加载了主窗口那套） */
document.documentElement.dataset.petRenderer = 'dp-04'

const root = document.querySelector<HTMLDivElement>('#pet-root')
if (root) {
  root.innerHTML = `
    <div class="pet-stage">
      <div class="pet-bubble" data-pet-bubble hidden>
        <p class="pet-bubble__text" data-pet-bubble-text></p>
        <p class="pet-bubble__meta">点一下，去看这句的上下文</p>
      </div>
      <div class="pet-placeholder" data-pet-placeholder="1">
        <img class="pet-figure" data-pet-figure alt="" hidden />
        <div class="pet-placeholder__disc" data-pet-fallback aria-hidden="true">占位</div>
        <p class="pet-placeholder__text">桌宠窗口占位（DP-02 接 Live2D）</p>
        <p class="pet-placeholder__note">还没有形象 / 动作：等主人点头后再画</p>
      </div>
      <form class="pet-chat" data-pet-chat>
        <p class="pet-chat__reply" data-pet-chat-reply hidden></p>
        <div class="pet-chat__bar">
          <input
            class="pet-chat__input"
            data-pet-chat-input
            type="text"
            maxlength="200"
            placeholder="说两句…"
            autocomplete="off"
          />
          <button class="pet-chat__send" data-pet-chat-send type="submit">发送</button>
        </div>
        <p class="pet-chat__hint" data-pet-chat-hint hidden></p>
      </form>
    </div>
  `
}

const bubble = document.querySelector<HTMLDivElement>('[data-pet-bubble]')
const bubbleText = document.querySelector<HTMLParagraphElement>('[data-pet-bubble-text]')

/** 当前气泡里那条台词（点击时要用它的 id 跳转） */
let current: PetQuote | null = null
/** 当前气泡是不是陪伴提醒（点一下 = 知道了，不跳转） */
let currentReminder: ReminderKind | null = null
/** 气泡自动消失的定时器 */
let hideTimer: number | null = null

/** 现在能不能问主进程要台词（preload 挂了就安静待着，不报错弹窗） */
function api() {
  return typeof window !== 'undefined' && window.myave ? window.myave : null
}

function hideBubble(): void {
  if (bubble) bubble.hidden = true
  current = null
  currentReminder = null
  const meta = document.querySelector('.pet-bubble__meta')
  if (meta) meta.textContent = '点一下，去看这句的上下文'
}

/** 显示一句话；空串/没数据就不显示（绝不拿占位文案冒充台词） */
function showQuote(quote: PetQuote): void {
  if (!bubble || !bubbleText) return
  if (quote.text.trim() === '') return
  current = quote
  bubbleText.textContent = quote.text
  bubble.hidden = false
  if (hideTimer !== null) window.clearTimeout(hideTimer)
  hideTimer = window.setTimeout(() => hideBubble(), QUOTE_VISIBLE_MS)
}

/** 问一次台词；免打扰或没数据时主进程会回 quote: null，这边就什么都不做 */
async function refreshQuote(): Promise<void> {
  const bridge = api()
  if (!bridge) return
  try {
    const result = await bridge.petQuote()
    if (!result.ok) return
    if (result.quote === null) {
      // 免打扰 / 台词库没这个人的台词：静默是正常状态，不留"说不出来"的痕迹
      return
    }
    showQuote(result.quote)
  } catch {
    // 桌宠永远不该因为抖一下就弹错误框；下一次轮询再试
  }
}

/** 点气泡 = 让主窗口跳到这一条台词 */
async function reveal(): Promise<void> {
  const bridge = api()
  // 陪伴提醒：点一下 = 知道了，回写计时，不跳台词库
  if (currentReminder !== null) {
    const kind = currentReminder
    hideBubble()
    try {
      await bridge?.petCompanionAck({ kind })
    } catch {
      // 忽略：下一次提醒照常
    }
    return
  }
  const quote = current
  if (!bridge || !quote) return
  try {
    await bridge.petReveal({ lineId: quote.lineId })
  } catch {
    // 主窗口不在之类的情况：忽略，气泡照常自动消失
  }
  hideBubble()
}

bubble?.addEventListener('click', () => {
  void reveal()
})

/* ── DP-05 拖拽 ─────────────────────────────────────────────
 * 位置由主进程 setPosition 算：这里只报「阶段 + 鼠标屏幕坐标」。
 * 阈值 4px 用来区分"点一下"和"拖一下"，避免点一下就抖位置。
 */
const DRAG_THRESHOLD = 4
let dragging = false
let pressed = false
let startPoint = { x: 0, y: 0 }

const stage = document.querySelector<HTMLDivElement>('.pet-placeholder')

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0) return
  const bridge = api()
  if (!bridge) return
  pressed = true
  dragging = false
  startPoint = { x: event.screenX, y: event.screenY }
  ;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
}

function onPointerMove(event: PointerEvent): void {
  if (!pressed) return
  const bridge = api()
  if (!bridge) return
  const moved = Math.abs(event.screenX - startPoint.x) + Math.abs(event.screenY - startPoint.y)
  if (!dragging && moved < DRAG_THRESHOLD) return
  if (!dragging) {
    dragging = true
    void bridge.petDrag({ phase: 'start', screenX: startPoint.x, screenY: startPoint.y })
  }
  void bridge.petDrag({ phase: 'move', screenX: event.screenX, screenY: event.screenY })
}

function onPointerUp(event: PointerEvent): void {
  if (!pressed) return
  pressed = false
  const bridge = api()
  if (dragging) {
    dragging = false
    void bridge?.petDrag({ phase: 'end', screenX: event.screenX, screenY: event.screenY })
    ;(event.currentTarget as HTMLElement).releasePointerCapture?.(event.pointerId)
    return
  }
  ;(event.currentTarget as HTMLElement).releasePointerCapture?.(event.pointerId)
  // 没拖动 = 点了一下 → 打开这只桌宠对应角色的会话（DP-06）
  void bridge?.petOpenChat()
}

stage?.addEventListener('pointerdown', onPointerDown)
window.addEventListener('pointermove', onPointerMove)
window.addEventListener('pointerup', onPointerUp)
// 拖拽时不许选中文字
document.addEventListener('dragstart', (event) => event.preventDefault())

/* ── DP-05 右键菜单 ───────────────────────────────────────── */

async function runMenuAction(action: MenuAction): Promise<void> {
  const bridge = api()
  if (!bridge) return
  try {
    if (action.kind === 'quote') {
      await refreshQuote()
      return
    }
    if (action.kind === 'page') {
      await bridge.petOpenPage({ page: action.page })
      return
    }
    if (action.kind === 'toggle-theme') {
      const current = await bridge.getTheme()
      if (current.ok) {
        await bridge.setTheme(current.theme === 'mygo' ? 'mujica' : 'mygo')
      }
      return
    }
    if (action.kind === 'switch-character') {
      // 先落库（主进程会顺手推一次 PetSettingsChanged），再本地立刻换图 —— 两条路都走，
      // 因为推送有可能正好撞上窗口重载而丢掉，本地这一下保证"点了就一定变"。
      const saved = await bridge.petSaveSettings({ patch: { character: action.character } })
      if (saved.ok) {
        applyFigure(saved.settings.character)
      } else {
        applyFigure(action.character)
      }
      return
    }
    if (action.kind === 'click-through') {
      await bridge.petSetClickThrough({ enabled: true })
      return
    }
    if (action.kind === 'hide') {
      await bridge.petHide()
    }
  } catch {
    // 菜单动作失败不该弹错误框；下一次操作再试
  }
}

window.addEventListener('contextmenu', (event) => {
  event.preventDefault()
  if (!api()) return
  openPetMenu({
    x: event.clientX,
    y: event.clientY,
    character: currentCharacter,
    onPick: (action) => {
      void runMenuAction(action)
    }
  })
})

/* ── DP-07 陪伴提醒 ─────────────────────────────────────────
 * 提醒和台词走同一个气泡，但**标明是「提醒」**，点一下表示"知道了"（回写计时），不跳台词库。
 */
function showReminder(message: ReminderMessage): void {
  if (!bubble || !bubbleText) return
  current = null
  currentReminder = message.kind
  bubbleText.textContent = message.text
  const meta = document.querySelector('.pet-bubble__meta')
  if (meta) meta.textContent = `${message.label} · 点一下表示知道了`
  bubble.hidden = false
  if (hideTimer !== null) window.clearTimeout(hideTimer)
  hideTimer = window.setTimeout(() => hideBubble(), QUOTE_VISIBLE_MS)
}

api()?.onCompanionReminder?.((message) => {
  showReminder(message)
})

/* ── DP-09 两只互相吐槽（彩蛋） ─────────────────────────────
 * 主进程已经判好了开关与频率，这里只负责把两句**轮流**冒出来：
 * 先说话的那只，再隔一会儿接话的那只。点气泡不跳转（这不是台词库里的句子）。
 */
function showBanterLine(text: string): void {
  if (!bubble || !bubbleText) return
  if (text.trim() === '') return
  current = null
  currentReminder = null
  bubbleText.textContent = text
  const meta = document.querySelector('.pet-bubble__meta')
  if (meta) meta.textContent = '二创台词（不是官方原话）'
  bubble.hidden = false
  if (hideTimer !== null) window.clearTimeout(hideTimer)
  hideTimer = window.setTimeout(() => hideBubble(), QUOTE_VISIBLE_MS)
}

api()?.onPetBanter?.((line) => {
  showBanterLine(line.fromLine)
  window.setTimeout(() => {
    showBanterLine(line.toLine)
  }, QUOTE_VISIBLE_MS + 600)
})

/* ── DP-08：间隔与开关从设置里读（设置页改完即时生效，不用重启桌宠） ── */
let quoteTimer: number | null = null
let intervalSec = 60
let enabled = true

/**
 * 立绘（P6-T02 素材）：素材库里有这只桌宠的图就换上，没有才留占位。
 * 占位文案也跟着收起来 —— 有形象了还挂着"占位"两个字，交作业不好看。
 * Q 版两帧（idle / blink）齐了就让眼睛偶尔眨一下。
 */
let blinkTimer: number | null = null

/** 现在出场的是谁（右键菜单据此给出「换成 X」；applyFigure 时更新） */
let currentCharacter: PetCharacter = 'anon'

function stopBlink(): void {
  if (blinkTimer !== null) {
    window.clearInterval(blinkTimer)
    blinkTimer = null
  }
}

function startBlink(figure: HTMLImageElement, idleUrl: string, slug: string): void {
  const blinkUrl = petBlinkFrame(slug)
  if (!blinkUrl) return
  const preload = new Image()
  preload.src = blinkUrl
  blinkTimer = window.setInterval(() => {
    if (figure.hidden) return
    figure.src = blinkUrl
    window.setTimeout(() => {
      figure.src = idleUrl
    }, 160)
  }, 4200)
}

function applyFigure(slug: string): void {
  const figure = document.querySelector<HTMLImageElement>('[data-pet-figure]')
  const fallback = document.querySelector<HTMLElement>('[data-pet-fallback]')
  const texts = document.querySelectorAll<HTMLElement>('.pet-placeholder__text, .pet-placeholder__note')
  const url = petFigure(slug)
  // 记下现在是谁：右键菜单的「换成谁」要按它算
  if ((PET_CHARACTERS as readonly string[]).includes(slug)) currentCharacter = slug as PetCharacter
  stopBlink()
  if (!figure) return
  if (url === null) {
    figure.hidden = true
    figure.removeAttribute('src')
    if (fallback) fallback.hidden = false
    texts.forEach((node) => {
      node.hidden = false
    })
    return
  }
  figure.src = url
  figure.alt = slug
  figure.hidden = false
  if (fallback) fallback.hidden = true
  texts.forEach((node) => {
    node.hidden = true
  })
  startBlink(figure, url, slug)
}

/* ── 桌宠内聊天框（2026-11-19） ─────────────────────────────
 * 占位区下面一条能直接说话的小聊天条：说一句 → 主进程落库 → 网关 → 回复冒在小气泡里。
 * 三条规矩：
 *   · 会话/消息全由主进程管，这里只调 preload 的语义化方法（不碰数据库）；
 *   · 窗口平时 focusable:false 不抢焦点，**点了输入框**才临时放开，失焦立刻收回；
 *   · 发不出去（AI 接口没配好 / 断网）就把原因写在输入框下面，不许假装发出去了。
 */
const chatForm = document.querySelector<HTMLFormElement>('[data-pet-chat]')
const chatInput = document.querySelector<HTMLInputElement>('[data-pet-chat-input]')
const chatReply = document.querySelector<HTMLParagraphElement>('[data-pet-chat-reply]')
const chatHint = document.querySelector<HTMLParagraphElement>('[data-pet-chat-hint]')

/** 要聊的那个会话（主进程按设置里的出场角色算出来的） */
let chatSessionId: number | null = null
/** 这只桌宠叫什么（提示文案里用） */
let chatCharacterName = ''
/** 正在等回复，别让人连点 */
let chatSending = false

function setChatHint(text: string): void {
  if (!chatHint) return
  chatHint.textContent = text
  chatHint.hidden = text === ''
}

function showReply(text: string): void {
  if (!chatReply) return
  chatReply.textContent = text
  chatReply.hidden = text === ''
}

/** 把这只桌宠的会话准备好（第一次进来时调一次；失败就把原因摆在输入框下面） */
async function initChat(): Promise<void> {
  const bridge = api()
  if (!bridge || !chatInput) return
  try {
    const target = await bridge.petChatTarget()
    if (!target.ok) {
      chatInput.disabled = true
      setChatHint(target.error)
      return
    }
    chatSessionId = target.sessionId
    chatCharacterName = target.characterName
    chatInput.placeholder = `和${chatCharacterName}说两句…`
    // 上次聊到哪儿：把最后一条助手回复摆出来，进来就知道接得上
    const history = await bridge.chatMessages({ sessionId: target.sessionId })
    if (history.ok) {
      const last = [...history.messages].reverse().find((row) => row.role === 'assistant')
      if (last && last.content.trim() !== '') showReply(last.content)
    }
  } catch {
    setChatHint('聊天框没准备好，稍后再试')
  }
}

/** 点输入框 = 这一刻允许抢焦点；离开就收回（DP-01 的"不抢焦点"仍然成立） */
chatInput?.addEventListener('focus', () => {
  void api()?.petChatFocusable({ focusable: true })
})
chatInput?.addEventListener('blur', () => {
  // 焦点可能只是从输入框挪到"发送"按钮上，那一瞬间别把窗口焦点收回，
  // 等下个 tick 看焦点还在不在聊天条里再决定。
  setTimeout(() => {
    const stillInChat = document.activeElement instanceof HTMLElement && document.activeElement.closest('[data-pet-chat]') !== null
    if (!stillInChat) void api()?.petChatFocusable({ focusable: false })
  }, 0)
})

/*
 * 先手：桌宠窗口默认 focusable:false（DP-01 不抢焦点），这种窗口在 Windows 上
 * 连"点一下输入框"都拿不到键盘焦点。所以 down 下去先把窗口放开，再手动 focus，
 * 靠 focus/blur 两个事件收尾 —— 顺序错了输入框永远打不进字。
 */
chatForm?.addEventListener('pointerdown', () => {
  const bridge = api()
  if (!bridge || !chatInput || chatInput.disabled) return
  void bridge.petChatFocusable({ focusable: true }).then(() => chatInput.focus())
})

async function sendChat(): Promise<void> {
  const bridge = api()
  if (!bridge || !chatInput || chatSending) return
  const text = chatInput.value.trim()
  if (text === '') return
  if (chatSessionId === null) {
    setChatHint('会话还没准备好，稍等一秒再发')
    return
  }
  chatSending = true
  setChatHint('')
  const sendBtn = document.querySelector<HTMLButtonElement>('[data-pet-chat-send]')
  if (sendBtn) sendBtn.disabled = true
  try {
    const result = await bridge.chatSend({ sessionId: chatSessionId, text })
    if (!result.ok) {
      setChatHint(result.error)
      return
    }
    chatInput.value = ''
    const reply = [...result.messages].reverse().find((row) => row.role === 'assistant')
    showReply(reply ? reply.content : '')
  } catch {
    setChatHint('这句话没发出去，网络或接口出了问题')
  } finally {
    chatSending = false
    if (sendBtn) sendBtn.disabled = false
    chatInput.focus()
  }
}

chatForm?.addEventListener('submit', (event) => {
  event.preventDefault()
  void sendChat()
})

void initChat()

/** 只把设置读进内存（不排定时器）；读不到就保持原值，桌宠不该因此闭嘴 */async function readSettings(): Promise<void> {
  const bridge = api()
  if (!bridge) return
  try {
    const result = await bridge.petGetSettings()
    if (!result.ok) return
    enabled = result.settings.enabled
    intervalSec = result.settings.quoteIntervalSec
    applyFigure(result.settings.character)
  } catch {
    // 读不到就用原值
  }
}

function schedule(): void {
  if (quoteTimer !== null) window.clearTimeout(quoteTimer)
  if (!enabled) return
  quoteTimer = window.setTimeout(async () => {
    // 每轮都重读一次：设置页里改「台词间隔」或总开关后即时生效，
    // 不用重启桌宠（窗口级的透明度/大小/置顶由主进程那边即时应用）。
    await readSettings()
    if (!enabled) {
      hideBubble()
      return
    }
    await refreshQuote()
    schedule()
  }, Math.max(30, intervalSec) * 1000)
}

/* ── 设置变更即时生效（2026-11-25） ─────────────────────────────
 * 主进程在写库之后会推一次完整设置，这里立刻照着重画。
 *
 * 修的是什么：以前 `applyFigure()` 只在 `readSettings()` 里调，而 readSettings 只跑在
 * 启动时和台词轮询里（默认 60 秒一次）；`enabled=false` 时轮询压根不排，于是
 * 「设置页切成祥子 → 桌宠还是爱音 → 以为祥子没做进去」。现在切完即换。
 *
 * 顺带把间隔与总开关也一起应用，省得再等一轮。
 */
function applyIncomingSettings(settings: PetSettings): void {
  enabled = settings.enabled
  intervalSec = settings.quoteIntervalSec
  applyFigure(settings.character)
  if (!enabled) {
    if (quoteTimer !== null) {
      window.clearTimeout(quoteTimer)
      quoteTimer = null
    }
    hideBubble()
    return
  }
  schedule()
}

api()?.onPetSettingsChanged?.((settings) => {
  applyIncomingSettings(settings)
})

async function loadSettings(): Promise<void> {
  await readSettings()
  if (!enabled) {
    hideBubble()
    return
  }
  schedule()
}

// 第一次稍等一下再冒泡（窗口刚起来时先让主人看清占位）
window.setTimeout(() => {
  void loadSettings()
}, 1500)
