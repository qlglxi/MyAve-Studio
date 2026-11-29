<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ModulePage from './ModulePage.vue'
import { useTheme } from '@renderer/composables/useTheme'
import { effectiveSlot, useBackgrounds } from '@renderer/composables/useBackgrounds'
import { effectiveAudioSlot, useAudio } from '@renderer/composables/useAudio'
import { THEME_LABELS, type ThemeName } from '@renderer/theme'
import { linkageApi } from '@renderer/theme/linkage-api'
import { notifyMediaResync, onMediaResync } from '@renderer/theme/media-resync'
import { applyCustomTokens, useCustomThemes } from '@renderer/composables/useCustomThemes'
import { CUSTOM_THEME_TOKENS, type CustomThemeToken } from '@shared/custom-theme'
import { fitWithinBox } from '@shared/background-fit'
import type { AudioSlot } from '@shared/audio'
import type { LinkableItem } from '@shared/types'

/**
 * 主题定制（功能一）—— P2-T04 交付"能切、能看见色"的最小可用形态。
 *
 * 这一页今天做三件事：
 *   1. 两个按钮真切换 <html data-theme>（走 theme/index.ts，不重建组件、不写 settings 表）；
 *   2. 把 P2-T04 定稿的令牌色板摊开给主人看 —— 色块颜色直接读浏览器里的真值，
 *      所以**页面上没有第二份色值**，改 tokens.css 这一页自动跟着变；
 *   3. 说明清楚哪些是这一条的活、哪些留给后面的任务（背景图 / 音乐 / 快捷键）。
 *
 * 页面文案全部是大白话（主人不做编程）。
 */

const { theme, set, state, shortcut } = useTheme()

/**
 * 快捷键那一行的整句文案（单字符串，见模板里的说明）。
 * 三种状态分开说清楚，不糊成一句"快捷键不可用"。
 */
const shortcutLine = computed(() => {
  const base = `按 ${shortcut} 也能换主题（全局快捷键，在哪个页面都生效）。`
  if (state.shortcutAvailable === true) return `${base}当前状态：已在系统里注册成功。`
  if (state.shortcutAvailable === false) {
    return `${base}当前状态：系统里没抢到这个组合键（${state.shortcutError ?? '原因未知'}），窗口内按仍然有效。`
  }
  return `${base}当前状态：正在确认…`
})

/** 保存状态那一行的整句文案：不许把"没存上"说成"已保存" */
const persistenceLine = computed(() => {
  switch (state.persistence) {
    case 'saved':
      return '保存状态：已存进数据库，下次启动会恢复这一套。'
    case 'saving':
      return '保存状态：正在保存…'
    case 'error':
      return `保存状态：没保存成功（${state.error ?? '原因未知'}）—— 界面配色已经换了，但重启后可能回到上一套。`
    default:
      return '保存状态：本次还没改过主题。'
  }
})

/** 背景图那一行的读数（单字符串，理由同上：不许因 v-if 增删子节点） */
const backgroundLine = computed(() => {
  const slot = currentBackground.value
  if (!slot) return '背景图：当前没选背景图，用的是主题底色。'
  if (!slot.available) return `背景图：${slot.label}（文件取不到，界面按占位显示）。`
  const size = slot.naturalWidth && slot.naturalHeight ? `${slot.naturalWidth}×${slot.naturalHeight}` : '尺寸未知'
  const bytes = slot.bytes === null ? '' : `，${humanBytes(slot.bytes)}`
  return `背景图：正在用「${slot.label}」（${size}${bytes}）。`
})

/** 人看的体积：不足 1KB 就报字节数（别把 323 字节写成"0 KB"） */
function humanBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} 字节`
  return `${Math.round(bytes / 1024)} KB`
}

/** 清单里每一项的副标题：来源与可用性都说清楚，缺图不装作有 */
function describeSlot(slot: { kind: string; available: boolean; naturalWidth: number | null; naturalHeight: number | null; bytes: number | null }): string {
  const source = slot.kind === 'builtin' ? '内置图位' : '我导入的'
  if (!slot.available) return `${source} · 文件不在了（显示占位）`
  const size = slot.naturalWidth && slot.naturalHeight ? `${slot.naturalWidth}×${slot.naturalHeight}` : '尺寸未知'
  const bytes = slot.bytes === null ? '' : ` · ${humanBytes(slot.bytes)}`
  return `${source} · ${size}${bytes}`
}

/** 一个色板格子：令牌名 + 用途一句话（色号是从 CSS 变量里现读的，不在这写） */
interface Swatch {
  token: string
  usage: string
}

/** 两套主题都必须存在的令牌（缺了会显示「未定义」，那就是 bug，别偷偷兜底） */
const THEME_SWATCHES: Swatch[] = [
  { token: '--myave-primary', usage: '主色：品牌蓝紫。用在导航文字、按钮、链接这类"这里能点"的地方' },
  { token: '--myave-accent', usage: '强调色：这一套的"心头好"色。导航选中态的竖条、重点标记用它' },
  { token: '--myave-info', usage: '信息色：提示、说明、桌宠 idle/working 状态用它' },
  { token: '--myave-bg', usage: '底色：整个窗口的地板色' },
  { token: '--myave-surface', usage: '面板色：导航栏、卡片这些"铺在地板上"的东西' },
  { token: '--myave-surface-2', usage: '浅面板色：比面板再抬一层，用在状态条、选中项背景' },
  { token: '--myave-text', usage: '正文色：标题和主要文字' },
  { token: '--myave-text-soft', usage: '次级文字色：出处、说明、没选中的菜单' },
  { token: '--myave-line', usage: '分隔线：一条线把区域分开' },
  { token: '--myave-primary-fg', usage: '主色上的文字色：主色当背景时，压在上面的字用这个' }
]

/** 只在 Ave Mujica 那套有的令牌 */
const MUJICA_ONLY_SWATCHES: Swatch[] = [
  { token: '--myave-gold', usage: '暗金：Ave Mujica 专属，用在边框、细装饰、焦点环' }
]

/** 两套主题共用的语义色（将来桌宠四态直接复用） */
const SEMANTIC_SWATCHES: Swatch[] = [
  { token: '--myave-success', usage: '成功：桌宠 success 态、导入成功提示' },
  { token: '--myave-warning', usage: '警告：权限不足、模型没下载这类提醒' },
  { token: '--myave-danger', usage: '危险/失败：桌宠 error 态、删除确认' },
  { token: '--myave-pink', usage: '主人给的暖粉基色（品牌锚点）' },
  { token: '--myave-sky', usage: '主人给的天蓝基色（品牌锚点）' },
  { token: '--myave-haze', usage: '主人给的雾蓝紫基色（品牌锚点）' }
]

/** 色号（key = 令牌名）。初始化时先留空，挂载后从 CSS 变量读真值 */
const hex = ref<Record<string, string>>({})

/** 从浏览器里现读某个令牌的值。读不到就返回 null（页面上显示「未定义」） */
function readToken(token: string): string | null {
  const value = getComputedStyle(document.documentElement).getPropertyValue(token).trim()
  return value === '' ? null : value
}

/** 刷新整块色板的读数：切主题后要重读一遍 */
function refreshHex(): void {
  const next: Record<string, string> = {}
  for (const item of [...THEME_SWATCHES, ...MUJICA_ONLY_SWATCHES, ...SEMANTIC_SWATCHES]) {
    next[item.token] = readToken(item.token) ?? '未定义'
  }
  hex.value = next
}

onMounted(refreshHex)
// 切主题 = 换 CSS 变量值，读数是纯展示，不参与主题逻辑
watch(theme, refreshHex)

const buttons: ThemeName[] = ['mygo', 'mujica']

/**
 * 背景图（P2-T06）。
 * 图片地址由主进程给的 `myave-bg://image/<标识>` 决定，界面**看不到任何路径**；
 * `available: false` 时（图还没到位 / 文件被删）必须画占位，不许出破图、不许留空白。
 */
const backgrounds = useBackgrounds()
const currentBackground = computed(() => effectiveSlot(backgrounds))

/**
 * 预览区的显示尺寸：**框跟着图走**（P2-T06 step 1 的"等比缩放不裁切"）。
 *
 * 为什么不是给个固定框 + `object-fit: contain`：那样框是 16:9、图是别的形状，
 * 框里就空出一圈（而且"框多大"跟图完全无关）。规矩只有一份，在 `@shared/background-fit`：
 * 这里只负责量"能给出多大地方"，比例由那份算术保证 —— 极端比例的图会变成一条线，
 * 但**不会被拉伸、也不会被裁掉**。
 */
const previewProxy = ref<HTMLElement | null>(null)
const previewBoxWidth = ref(0)
let previewObserver: ResizeObserver | null = null
/** "媒体状态可能变了"广播的退订函数（切主题 / 改联动开关会用到） */
let offResync: (() => void) | null = null

/** 预览区最大高度：够看清一张横图，又不会把整页顶下去 */
const PREVIEW_MAX_HEIGHT = 240

const previewFit = computed(() => {
  const slot = currentBackground.value
  if (!slot || !slot.available || !slot.url) return null
  if (!slot.naturalWidth || !slot.naturalHeight) return null
  const width = Math.floor(previewBoxWidth.value)
  if (width <= 0) return null // 还没量到宽度：宁可先不显示，也不给一个猜的尺寸（猜错就是变形）
  return fitWithinBox({ width: slot.naturalWidth, height: slot.naturalHeight }, { width, height: PREVIEW_MAX_HEIGHT })
})

/** 预览区没图时那句占位文案（单个字符串，避免 v-if 之外再增删文本节点） */
const previewEmptyText = computed(() => {
  const slot = currentBackground.value
  if (!slot) return '当前没选背景图，用的是主题底色。'
  if (!slot.available) return `${slot.label}：正式图还没到位，这里先留空（不会出现破图）。`
  return '正在读取这张图…'
})

onBeforeUnmount(() => {
  previewObserver?.disconnect()
  previewObserver = null
})

/**
 * 背景音乐（P2-T07）。
 * 播放器元素本身挂在壳层（AppShell 的 BackgroundMusic），这样切页面音乐不会断；
 * 这里只是同一个单例状态的控制界面。曲子同样只拿"标识 + 协议地址"，看不到路径。
 */
const audio = useAudio()
const currentAudio = computed(() => effectiveAudioSlot(audio))

/** 音乐那一行的读数（单字符串，理由同上面几条：不因 v-if 增删子节点） */
const audioLine = computed(() => {
  const slot = currentAudio.value
  if (!slot) return '背景音乐：当前没选音乐。'
  if (!slot.available) return `背景音乐：${slot.label}（曲子还没到位，这里如实说明）。`
  const size = slot.bytes === null ? '' : `，${humanBytes(slot.bytes)}`
  const fmt = slot.format ? slot.format.toUpperCase() : '格式未知'
  return `背景音乐：正在用「${slot.label}」（${fmt}${size}）${audio.playing.value ? '，正在播放' : ''}。`
})

/** 播放按钮上的字 */
const audioToggleLabel = computed(() => (audio.playing.value ? '暂停' : '播放'))

/** 播放进度（只读）：秒数两位；时长还不知道时显示 --:-- */
function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const total = Math.floor(seconds)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

const audioProgress = computed(
  () => `${formatClock(audio.currentTime.value)} / ${audio.duration.value > 0 ? formatClock(audio.duration.value) : '--:--'}`
)

/** 音量条的百分比值（0~100） */
const volumePercent = computed(() => Math.round(audio.prefs.value.volume * 100))

/** 拖动音量条：先本地跟手（useAudio 里做），松手前不必等主进程 */
function onVolumeInput(event: Event): void {
  const raw = Number((event.target as HTMLInputElement).value)
  if (!Number.isFinite(raw)) return
  void audio.setVolume(raw / 100)
}

/** 清单里每一项的副标题 */
function describeAudioSlot(slot: AudioSlot): string {
  const source = slot.kind === 'builtin' ? '内置音乐位' : '我导入的'
  if (!slot.available) return `${source} · 曲子还没到位（等主人选曲后放进来）`
  const fmt = slot.format ? slot.format.toUpperCase() : '格式未知'
  const size = slot.bytes === null ? '' : ` · ${humanBytes(slot.bytes)}`
  return `${source} · ${fmt}${size}`
}

onMounted(() => {
  void backgrounds.load()
  void audio.load()
  void loadLinkage()
  // 自定义配色也要拉一次：它决定 <html> 上那批行内变量
  void custom.load().then(() => seedDraft(custom.active()))
  // 联动会从**两条路**改到这些状态：主人点"恢复跟随主题"（本页），
  // 以及主人在清单里点"用它/删除"（手动挑选 = 自动解耦，主进程改的）。
  // 后一条路界面本来不知道 —— 不订阅的话开关会显示成旧值，下一次点击就点反了
  // （2026-10-13 被 scripts/linkage-probe.cjs 逮到）。所以这里照样订阅一次。
  offResync = onMediaResync(() => {
    void loadLinkage()
    void backgrounds.load()
    void audio.load()
    // 切内置主题 = 退出自定义方案（主进程会清 active），所以这里也要重读一次，
    // 顺便把草稿重置成新主题的令牌值；否则行内样式会一直盖着内置主题。
    void custom.load().then(() => seedDraft(custom.active()))
  })
  const el = previewProxy.value
  if (!el) return
  previewBoxWidth.value = el.clientWidth
  if (typeof ResizeObserver === 'function') {
    previewObserver = new ResizeObserver(() => {
      previewBoxWidth.value = el.clientWidth
    })
    previewObserver.observe(el)
  }
})

onBeforeUnmount(() => {
  offResync?.()
  offResync = null
})

/**
 * 三合一联动开关（P2-T08）。
 * 配色永远跟着主题（它就是主题本身），所以只有背景图与音乐各一个开关：
 * 开着 = 切主题时一起换；关掉 = 主人固定住自己选的那张/那首（切主题不动它）。
 * 开关的真相源在主进程 settings 表里，这里只是它的响应式镜像。
 */
const linkage = ref<{ background: boolean; audio: boolean }>({ background: true, audio: true })
const linkageError = ref<string | null>(null)

/** 一行读数（单字符串，避免因 v-if 增删子节点） */
const linkageLine = computed(() => {
  const word = (linked: boolean): string => (linked ? '跟随主题' : '已固定（切主题不改它）')
  return `联动：背景图 ${word(linkage.value.background)} · 音乐 ${word(linkage.value.audio)}`
})

async function loadLinkage(): Promise<void> {
  const result = await linkageApi.get()
  if (result.ok) {
    linkage.value = result.linkage
    linkageError.value = null
  } else {
    linkageError.value = result.error
  }
}

/** 切换某一项的联动开关。**恢复联动时主进程会立刻套用当前主题那一套**，所以要重读媒体状态。 */
async function toggleLinkage(item: LinkableItem): Promise<void> {
  const result = await linkageApi.set(item, !linkage.value[item])
  if (result.ok) {
    linkage.value = result.linkage
    linkageError.value = null
    notifyMediaResync()
  } else {
    linkageError.value = result.error
  }
}

/**
 * 自定义配色方案（P2-T09）。
 *
 * 编辑方式：先把**当前生效的令牌真值**全读进来当草稿，主人动哪几个颜色就记哪几个
 * （`touched`）—— 保存时只写动过的项，没动的继续跟着内置主题走（这是"配色方案"该有的语义：
 * 只覆盖你改过的，其它保持主题原样）。边调边看：每动一次就把草稿写进 `<html>` 的行内样式。
 */
const custom = useCustomThemes()
const draftName = ref('')
const draft = ref<Record<string, string>>({})
const touched = ref<CustomThemeToken[]>([])

/** 读数 → 取色器认的 #rrggbb（tokens.css 里都是十六进制；万一不是就退回黑色，不猜） */
function toHexColor(raw: string | null): string {
  if (!raw) return '#000000'
  const value = raw.trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/.test(value)) return value
  if (/^#[0-9a-f]{3}$/.test(value)) {
    return `#${value
      .slice(1)
      .split('')
      .map((c) => c + c)
      .join('')}`
  }
  const rgb = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/.exec(value)
  if (rgb) {
    const hex = (n: string): string => Number(n).toString(16).padStart(2, '0')
    return `#${hex(rgb[1])}${hex(rgb[2])}${hex(rgb[3])}`
  }
  return '#000000'
}

/** 全部令牌的当前值（草稿的底子） */
function readAllTokens(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const token of CUSTOM_THEME_TOKENS) out[token] = toHexColor(readToken(token))
  return out
}

/** 用某套方案（或纯内置主题）重置草稿 */
function seedDraft(theme: { tokens: Partial<Record<CustomThemeToken, string>> } | null): void {
  const base = readAllTokens()
  if (theme) {
    for (const token of CUSTOM_THEME_TOKENS) {
      const color = theme.tokens[token]
      if (color !== undefined) base[token] = toHexColor(color)
    }
  }
  draft.value = base
  touched.value = theme ? (Object.keys(theme.tokens) as CustomThemeToken[]) : []
  draftName.value = theme ? theme.name : ''
}

/** 只把"动过"的几个颜色写进 <html>（未动的继续用内置主题的值） */
function applyDraftLive(): void {
  const vars: Record<string, string> = {}
  for (const token of touched.value) {
    const color = draft.value[token]
    if (color !== undefined) vars[token] = color
  }
  applyCustomTokens(Object.keys(vars).length > 0 ? vars : null)
}

function onTokenInput(token: CustomThemeToken, event: Event): void {
  const value = (event.target as HTMLInputElement).value
  draft.value = { ...draft.value, [token]: value }
  if (!touched.value.includes(token)) touched.value = [...touched.value, token]
  applyDraftLive()
}

/** 草稿里"动过"的那部分（保存时只提交它） */
const draftTokens = computed(() => {
  const out: Record<string, string> = {}
  for (const token of touched.value) {
    const color = draft.value[token]
    if (color !== undefined) out[token] = color
  }
  return out
})

/** 当前生效方案的名字读数（单字符串，避免因 v-if 增删子节点） */
const customLine = computed(() => {
  const current = custom.active()
  if (!current) return '自定义配色：没在用（现在用的是内置主题的令牌）。'
  return `自定义配色：正在用「${current.name}」（覆盖了 ${Object.keys(current.tokens).length} 个颜色）。`
})

async function saveAsNew(): Promise<void> {
  await custom.save(draftName.value, draftTokens.value)
  if (!custom.error.value) seedDraft(custom.active())
}

async function saveOverActive(): Promise<void> {
  const current = custom.active()
  if (!current) return
  await custom.save(draftName.value || current.name, draftTokens.value, current.id)
  if (!custom.error.value) seedDraft(custom.active())
}

async function useScheme(id: string): Promise<void> {
  await custom.apply(id)
  if (!custom.error.value) seedDraft(custom.active())
}

async function removeScheme(id: string): Promise<void> {
  await custom.remove(id)
  if (!custom.error.value) seedDraft(custom.active())
}

async function backToBuiltin(): Promise<void> {
  await custom.apply(null)
  if (!custom.error.value) seedDraft(null)
}
</script>

<template>
  <ModulePage
    title="主题定制"
    status="已实现：双主题切换 + 全局快捷键 + 背景图管理"
    future="一键切换 MyGO 白天 / Ave Mujica 黑夜两套主题，配色、背景图与背景音乐同步联动。"
    source="PRD §5.1 功能一（F1-1 全局双主题切换、F1-5 三合一联动）"
    :tasks="[
      'P2-T04 主题令牌系统（双主题）· 本次已落：令牌定稿 + 切换骨架',
      'P2-T05 双主题切换 + 快捷键（Ctrl+Shift+T、重启保持）',
      'P2-T06 背景图管理',
      'P2-T07 背景音乐',
      'P2-T08 三合一联动（配色 / 背景图 / 音乐）',
      'P2-T09 自定义主题'
    ]"
  >
    <section class="theme">
      <h2 class="theme__h2">现在就试试：点一下换主题</h2>
      <p class="theme__lead">
        按一下就整体换色，不用重启、当前页面也不会被刷掉。选择会记住，下次打开还是这一套。
      </p>

      <div class="theme__buttons">
        <button
          v-for="name in buttons"
          :key="name"
          type="button"
          class="theme__btn"
          data-theme-btn
          :class="{ 'theme__btn--on': theme === name }"
          :aria-pressed="theme === name"
          @click="set(name)"
        >
          <span class="theme__btn-name">{{ THEME_LABELS[name].name }}</span>
          <span class="theme__btn-blurb">{{ THEME_LABELS[name].blurb }}</span>
        </button>
      </div>

      <!-- 这一行是"当前生效主题"的读数：令牌一换它就要重读，标记一下免得被自检误当成重建 DOM -->
      <p class="theme__now theme__readout">
        当前生效：<strong>{{ THEME_LABELS[theme].name }}</strong>
        （窗口上方标签页标题旁边看不到变化是正常的，这属于页面内部配色）
      </p>

      <!-- P2-T05：快捷键与保存状态如实显示（保存失败绝不假装已保存）。
           两行都用 computed 拼成**单个字符串**：状态变化只更新文本节点，
           不会增删子节点 —— 主题探针把"骨架内出现 childList 增删"当成重建 DOM，这条红线别破。 -->
      <p class="theme__now theme__readout">
        <strong>{{ shortcutLine }}</strong>
      </p>
      <p class="theme__now theme__readout">
        <strong>{{ persistenceLine }}</strong>
      </p>

      <!-- 三合一联动（P2-T08）：配色永远跟主题走；背景图与音乐各有一个开关 -->
      <div class="linkage" data-linkage>
        <p class="theme__now theme__readout">
          <strong data-linkage-line>{{ linkageLine }}</strong>
        </p>
        <div class="linkage__row">
          <span class="linkage__name">背景图</span>
          <button
            type="button"
            class="player__btn"
            data-linkage-toggle="background"
            :disabled="backgrounds.busy.value"
            @click="toggleLinkage('background')"
          >
            {{ linkage.background ? '固定住' : '恢复跟随主题' }}
          </button>
          <span class="linkage__hint">
            {{ linkage.background ? '切主题时会跟着换成这一套的默认图' : '切主题时不动它（保持你现在选的这张）' }}
          </span>
        </div>
        <div class="linkage__row">
          <span class="linkage__name">背景音乐</span>
          <button
            type="button"
            class="player__btn"
            data-linkage-toggle="audio"
            :disabled="audio.busy.value"
            @click="toggleLinkage('audio')"
          >
            {{ linkage.audio ? '固定住' : '恢复跟随主题' }}
          </button>
          <span class="linkage__hint">
            {{ linkage.audio ? '切主题时跟着换成这一套的默认曲子' : '切主题时不动它（保持你现在选的这首）' }}
          </span>
        </div>
        <p v-if="linkageError" class="theme__note theme__note--error" data-linkage-error>{{ linkageError }}</p>
        <p class="theme__note">
          说明：主题自带的背景图 / 曲子还没到位时（比如现在的内置背景图位是空的），
          联动**不会**把主人的选择换掉 —— 界面会写明"这一套还没有素材"，宁可不变也不给你一张取不到的图。
        </p>
      </div>

      <h2 class="theme__h2">背景图</h2>
      <p class="theme__lead">
        两套内置图位是主题自带的（正式图还没到位时这里<b>留空</b>并写明原因，不会出破图、也不会留白）；
        也可以导入自己的 png / jpg / webp —— 图片按比例完整显示，<b>不裁切、不拉伸变形</b>。
      </p>

      <!-- 预览区：尺寸由 @shared/background-fit 按原图比例算出来（框跟着图走），
           所以既不会裁掉一块、也不会把图拉变形；取不到图就画占位框 -->
      <div class="bg-preview" data-bg-preview>
        <div ref="previewProxy" class="bg-preview__proxy">
          <img
            v-if="currentBackground && currentBackground.available && currentBackground.url && previewFit"
            class="bg-preview__img"
            :src="currentBackground.url"
            :alt="currentBackground.label"
            :style="{ width: `${previewFit.width}px`, height: `${previewFit.height}px` }"
            :data-bg-fit="`${previewFit.width}x${previewFit.height}`"
            :data-bg-natural="`${currentBackground.naturalWidth ?? 0}x${currentBackground.naturalHeight ?? 0}`"
            data-bg-img
          />
          <div v-else class="bg-preview__empty" data-bg-placeholder>
            <span class="bg-preview__empty-text">{{ previewEmptyText }}</span>
          </div>
        </div>
      </div>
      <p class="theme__now theme__readout">
        <strong>{{ backgroundLine }}</strong>
      </p>
      <p v-if="backgrounds.error.value" class="theme__note theme__note--error" data-bg-error>
        {{ backgrounds.error.value }}
      </p>

      <div class="theme__buttons">
        <button type="button" class="theme__btn theme__btn--action" data-bg-import :disabled="backgrounds.busy.value" @click="backgrounds.importOne()">
          <span class="theme__btn-name">添加本地图片</span>
          <span class="theme__btn-blurb">支持 png / jpg / webp；导入后按内容去重保存，同一张不会存两份</span>
        </button>
        <button type="button" class="theme__btn theme__btn--action" data-bg-none :disabled="backgrounds.busy.value" @click="backgrounds.select('none')">
          <span class="theme__btn-name">不用背景图</span>
          <span class="theme__btn-blurb">回到主题令牌的纯色底</span>
        </button>
      </div>

      <ul class="bg-list" data-bg-list>
        <li
          v-for="slot in backgrounds.slots.value"
          :key="slot.ref"
          class="bg-item"
          :class="{ 'bg-item--on': slot.ref === backgrounds.effective.value }"
          data-bg-item
          :data-bg-ref="slot.ref"
        >
          <span class="bg-item__thumb" aria-hidden="true">
            <img v-if="slot.available && slot.url" class="bg-item__img" :src="slot.url" :alt="slot.label" />
            <span v-else class="bg-item__thumb-empty">占位</span>
          </span>
          <span class="bg-item__meta">
            <span class="bg-item__label" data-bg-item-label>{{ slot.label }}</span>
            <span class="bg-item__sub">{{ describeSlot(slot) }}</span>
          </span>
          <span class="bg-item__actions">
            <button
              type="button"
              class="bg-item__btn"
              data-bg-use
              :disabled="backgrounds.busy.value || slot.ref === backgrounds.effective.value"
              @click="backgrounds.select(slot.ref)"
            >
              {{ slot.ref === backgrounds.effective.value ? '正在用' : '用它' }}
            </button>
            <!-- 内置两套不给删（任务书：不要允许删除内置两套） -->
            <button
              v-if="slot.kind === 'custom'"
              type="button"
              class="bg-item__btn bg-item__btn--danger"
              data-bg-remove
              :disabled="backgrounds.busy.value"
              @click="backgrounds.remove(slot.ref)"
            >
              删除
            </button>
          </span>
        </li>
      </ul>

      <h2 class="theme__h2">背景音乐</h2>
      <p class="theme__lead">
        两套内置音乐位是主题自带的（曲子由主人选，还没到位时这里<b>留空</b>并写明原因，不放替代音乐）；
        也可以导入自己的 mp3 / wav / flac —— 坏文件会给出提示并跳过，不影响这一页的其它功能。
      </p>

      <!-- 播放器：元素本身在壳层（切页面音乐不断），这里是控制面板 -->
      <div class="player" data-audio-player>
        <div class="player__row">
          <button type="button" class="player__btn player__btn--main" data-audio-toggle :disabled="audio.busy.value" @click="audio.toggle()">
            {{ audioToggleLabel }}
          </button>
          <button
            type="button"
            class="player__btn"
            data-audio-mute
            :aria-pressed="audio.prefs.value.muted"
            :disabled="audio.busy.value"
            @click="audio.setMuted(!audio.prefs.value.muted)"
          >
            {{ audio.prefs.value.muted ? '取消静音' : '静音' }}
          </button>
          <button
            type="button"
            class="player__btn"
            data-audio-loop
            :aria-pressed="audio.prefs.value.loop"
            :disabled="audio.busy.value"
            @click="audio.setLoop(!audio.prefs.value.loop)"
          >
            {{ audio.prefs.value.loop ? '循环：开' : '循环：关' }}
          </button>
          <span class="player__clock" data-audio-clock>{{ audioProgress }}</span>
        </div>

        <label class="player__volume">
          <span class="player__volume-label">音量 {{ volumePercent }}%</span>
          <input
            type="range"
            min="0"
            max="100"
            step="1"
            :value="volumePercent"
            data-audio-volume
            :disabled="audio.busy.value"
            @input="onVolumeInput"
          />
        </label>

        <p class="theme__now theme__readout">
          <strong data-audio-line>{{ audioLine }}</strong>
        </p>
        <p v-if="audio.notice.value" class="theme__note theme__note--warn" data-audio-notice>{{ audio.notice.value }}</p>
        <p v-if="audio.error.value" class="theme__note theme__note--error" data-audio-error>{{ audio.error.value }}</p>

        <div class="theme__buttons">
          <button type="button" class="theme__btn theme__btn--action" data-audio-import :disabled="audio.busy.value" @click="audio.importOne()">
            <span class="theme__btn-name">添加本地音乐</span>
            <span class="theme__btn-blurb">支持 mp3 / wav / flac；按内容去重保存，同一首不会存两份</span>
          </button>
          <button type="button" class="theme__btn theme__btn--action" data-audio-none :disabled="audio.busy.value" @click="audio.select('none')">
            <span class="theme__btn-name">不用背景音乐</span>
            <span class="theme__btn-blurb">安静模式：不播放任何曲子</span>
          </button>
        </div>

        <ul class="bg-list" data-audio-list>
          <li
            v-for="slot in audio.slots.value"
            :key="slot.ref"
            class="bg-item"
            :class="{ 'bg-item--on': slot.ref === audio.effective.value }"
            data-audio-item
            :data-audio-ref="slot.ref"
          >
            <span class="bg-item__thumb bg-item__thumb--audio" aria-hidden="true">{{ slot.format ? slot.format.toUpperCase() : '空' }}</span>
            <span class="bg-item__meta">
              <span class="bg-item__label" data-audio-item-label>{{ slot.label }}</span>
              <span class="bg-item__sub">{{ describeAudioSlot(slot) }}</span>
            </span>
            <span class="bg-item__actions">
              <button
                type="button"
                class="bg-item__btn"
                data-audio-use
                :disabled="audio.busy.value || !slot.available || slot.ref === audio.effective.value"
                @click="audio.select(slot.ref)"
              >
                {{ slot.ref === audio.effective.value ? '正在用' : '用它' }}
              </button>
              <!-- 内置音乐位不给删（任务书：内置两套不可删） -->
              <button
                v-if="slot.kind === 'custom'"
                type="button"
                class="bg-item__btn bg-item__btn--danger"
                data-audio-remove
                :disabled="audio.busy.value"
                @click="audio.remove(slot.ref)"
              >
                删除
              </button>
            </span>
          </li>
        </ul>
      </div>

      <h2 class="theme__h2">这套主题用了哪些颜色</h2>
      <p class="theme__lead">
        色号是从正在生效的主题令牌里现读出来的，不是我在页面上另抄一份 —— 改令牌这里就跟着变。
      </p>

      <div class="theme__grid">
        <div v-for="item in THEME_SWATCHES" :key="item.token" class="swatch">
          <span class="swatch__chip" :style="{ background: `var(${item.token})` }" aria-hidden="true" />
          <span class="swatch__meta">
            <code class="swatch__code">{{ hex[item.token] }} · {{ item.token }}</code>
            <span class="swatch__usage">{{ item.usage }}</span>
          </span>
        </div>

        <!-- 金只有 Ave Mujica 那套有；MyGO 下如实标出来，不假装 -->
        <div v-for="item in MUJICA_ONLY_SWATCHES" :key="item.token" class="swatch">
          <span class="swatch__chip" :style="{ background: `var(${item.token})` }" aria-hidden="true" />
          <span class="swatch__meta">
            <code class="swatch__code">{{ hex[item.token] }} · {{ item.token }}</code>
            <span class="swatch__usage">{{ item.usage }}（仅 Ave Mujica 那套有）</span>
          </span>
        </div>

        <div v-for="item in SEMANTIC_SWATCHES" :key="item.token" class="swatch">
          <span class="swatch__chip" :style="{ background: `var(${item.token})` }" aria-hidden="true" />
          <span class="swatch__meta">
            <code class="swatch__code">{{ hex[item.token] }} · {{ item.token }}</code>
            <span class="swatch__usage">{{ item.usage }}（两套主题共用）</span>
          </span>
        </div>
      </div>

      <p class="theme__note">
        上面这些色值全部来自主人 2026-10-09 给的三个基色（暖粉 / 天蓝 / 雾蓝紫）加两边 logo 配色，
        按"允许自由混合"定的稿；程序里一个自己发明的颜色都没有。
      </p>
      <p class="theme__note">
        主题配色（P2-T04）、全局快捷键与重启保持（P2-T05）、背景图管理（P2-T06）都已经在这页里了。
        还差的是**背景音乐播放器**（P2-T07）与**三合一联动**（P2-T08，切主题时配色/背景图/音乐一起换），
        以及自定义主题（P2-T09）—— 所以现在点主题按钮会换配色，但不会放音乐。
      </p>
      <p class="theme__note">
        两套内置背景图位现在是<b>空的</b>：按主人的指示（2026-10-13「需要插画的地方一律留空」），
        正式图出来之前不放任何替代画，界面上如实写明"正式图还没到位"。
        主人出图后把文件按 <code>bg-mygo.png</code> / <code>bg-mujica.png</code> 放进
        <code>apps/desktop/assets/theme/</code> 就会自动生效，不用改代码。
      </p>
      <p class="theme__note">
        字体已按主人的圈定（2026-10-09：「方案 C · 柔和圆体」）落进令牌并随应用打包：
        正文中文 Noto Sans SC、标题与日文 M PLUS Rounded 1c、数字与时间轴 JetBrains Mono，
        三款都是常用字子集（共约 2MB，OFL 许可）。子集里没有的生僻字会自动落到系统字体上，不会变成方框。
      </p>

      <h2 class="theme__h2">自定义配色方案</h2>
      <p class="theme__lead">
        把你想改的几个颜色调好、起个名字存下来，下次点一下就能用。
        <b>只覆盖你动过的颜色</b>，没动的继续跟着内置主题走；内置的 MyGO / Ave Mujica 两套永远删不掉。
      </p>

      <div class="custom" data-custom>
        <p class="theme__now theme__readout">
          <strong data-custom-line>{{ customLine }}</strong>
        </p>

        <div class="custom__row">
          <label class="custom__name">
            <span class="custom__label">方案名</span>
            <input v-model="draftName" type="text" maxlength="24" placeholder="例如：黄昏 Live" data-custom-name />
          </label>
          <span class="custom__hint">动过的颜色：{{ touched.length }} 个</span>
        </div>

        <div class="custom__grid">
          <label v-for="token in CUSTOM_THEME_TOKENS" :key="token" class="custom__cell">
            <input
              type="color"
              :value="draft[token] ?? '#000000'"
              :data-custom-token="token"
              @input="onTokenInput(token, $event)"
            />
            <code class="custom__code">{{ token.replace('--myave-', '') }}</code>
          </label>
        </div>

        <div class="theme__buttons">
          <button type="button" class="theme__btn theme__btn--action" data-custom-save :disabled="custom.busy.value" @click="saveAsNew()">
            <span class="theme__btn-name">存为新方案</span>
            <span class="theme__btn-blurb">名字 + 动过的颜色，存完立刻生效</span>
          </button>
          <button
            type="button"
            class="theme__btn theme__btn--action"
            data-custom-save-over
            :disabled="custom.busy.value || !custom.active()"
            @click="saveOverActive()"
          >
            <span class="theme__btn-name">覆盖当前方案</span>
            <span class="theme__btn-blurb">把改动写回正在用的那一套</span>
          </button>
          <button type="button" class="theme__btn theme__btn--action" data-custom-reset :disabled="custom.busy.value" @click="seedDraft(custom.active())">
            <span class="theme__btn-name">放弃改动</span>
            <span class="theme__btn-blurb">把取色器还原成现在生效的那套</span>
          </button>
          <button type="button" class="theme__btn theme__btn--action" data-custom-none :disabled="custom.busy.value" @click="backToBuiltin()">
            <span class="theme__btn-name">回到内置主题</span>
            <span class="theme__btn-blurb">撤掉自定义颜色，用 MyGO / Ave Mujica 原来的令牌</span>
          </button>
        </div>

        <p v-if="custom.notice.value" class="theme__note theme__note--warn" data-custom-notice>{{ custom.notice.value }}</p>
        <p v-if="custom.error.value" class="theme__note theme__note--error" data-custom-error>{{ custom.error.value }}</p>

        <ul class="bg-list" data-custom-list>
          <li
            v-for="item in custom.list.value"
            :key="item.id"
            class="bg-item"
            :class="{ 'bg-item--on': item.id === custom.activeId.value }"
            data-custom-item
            :data-custom-id="item.id"
          >
            <span class="custom__swatches" aria-hidden="true">
              <span
                v-for="token in Object.keys(item.tokens)"
                :key="token"
                class="custom__swatch"
                :style="{ background: item.tokens[token as keyof typeof item.tokens] }"
              />
            </span>
            <span class="bg-item__meta">
              <span class="bg-item__label" data-custom-item-label>{{ item.name }}</span>
              <span class="bg-item__sub">自定义方案 · 覆盖 {{ Object.keys(item.tokens).length }} 个颜色</span>
            </span>
            <span class="bg-item__actions">
              <button
                type="button"
                class="bg-item__btn"
                data-custom-use
                :disabled="custom.busy.value || item.id === custom.activeId.value"
                @click="useScheme(item.id)"
              >
                {{ item.id === custom.activeId.value ? '正在用' : '用它' }}
              </button>
              <button type="button" class="bg-item__btn bg-item__btn--danger" data-custom-remove :disabled="custom.busy.value" @click="removeScheme(item.id)">
                删除
              </button>
            </span>
          </li>
        </ul>
        <p v-if="custom.list.value.length === 0" class="theme__note">还没有自定义方案 —— 调几个颜色、起个名字，点「存为新方案」。</p>
      </div>
    </section>
  </ModulePage>
</template>

<style scoped>
/* 颜色全走 --myave-* 令牌（src/renderer/src/theme/tokens.css），本文件没有字面色值 */
.theme__h2 {
  margin: var(--myave-space-5) 0 var(--myave-space-2);
  font-size: var(--myave-text-lg);
  font-weight: var(--myave-font-weight-medium);
  color: var(--myave-text);
}

.theme__h2:first-child {
  margin-top: 0;
}

.theme__lead {
  margin: 0 0 var(--myave-space-4);
  font-size: var(--myave-text-sm);
  line-height: var(--myave-leading-body);
  color: var(--myave-text-soft);
}

.theme__buttons {
  display: flex;
  flex-wrap: wrap;
  gap: var(--myave-space-3);
}

.theme__btn {
  display: flex;
  flex-direction: column;
  gap: var(--myave-space-1);
  flex: 1 1 220px;
  padding: var(--myave-space-3);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius);
  background: var(--myave-surface);
  box-shadow: var(--myave-shadow-card);
  font-family: inherit;
  font-size: var(--myave-text-base);
  color: var(--myave-text);
  text-align: left;
  cursor: pointer;
}

.theme__btn:hover {
  border-color: var(--myave-primary);
}

.theme__btn:focus-visible {
  outline: 2px solid var(--myave-focus-ring);
  outline-offset: 2px;
}

/* 生效中的那一个：主色描边 + 强调色竖条（和左边导航选中态一个说法） */
.theme__btn--on {
  border-color: var(--myave-primary);
  box-shadow: inset 3px 0 0 var(--myave-accent), var(--myave-shadow-card);
}

.theme__btn-name {
  font-weight: var(--myave-font-weight-medium);
  color: var(--myave-primary);
}

.theme__btn-blurb {
  font-size: var(--myave-text-xs);
  line-height: var(--myave-leading-body);
  color: var(--myave-text-soft);
}

.theme__now {
  margin: var(--myave-space-3) 0 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-text-soft);
}

.theme__now strong {
  color: var(--myave-text);
  font-weight: var(--myave-font-weight-medium);
}

/*
 * 背景图区（P2-T06）。
 * 预览框的尺寸由脚本按**原图比例**算好写进 style，所以这里刻意不写 object-fit：
 * 那套"固定框 + 图去适配"的做法会留白或裁切，而任务书两条红线都不许。
 */
.bg-preview {
  margin-top: var(--myave-space-3);
  padding: var(--myave-space-3);
  border: 1px dashed var(--myave-line);
  border-radius: var(--myave-radius);
  background: var(--myave-surface-2);
}

.bg-preview__proxy {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: 120px;
}

.bg-preview__img {
  display: block;
  max-width: 100%;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
}

.bg-preview__empty {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: 120px;
  padding: var(--myave-space-3);
  border: 1px dashed var(--myave-line);
  border-radius: var(--myave-radius-sm);
  color: var(--myave-text-soft);
  font-size: var(--myave-text-xs);
  line-height: var(--myave-leading-body);
  text-align: center;
}

.bg-list {
  display: flex;
  flex-direction: column;
  gap: var(--myave-space-2);
  margin: var(--myave-space-3) 0 0;
  padding: 0;
  list-style: none;
}

.bg-item {
  display: flex;
  align-items: center;
  gap: var(--myave-space-3);
  padding: var(--myave-space-2) var(--myave-space-3);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface);
}

/* 正在用的那一条：主色描边 + 强调色竖条（和主题按钮、导航选中态一个说法） */
.bg-item--on {
  border-color: var(--myave-primary);
  box-shadow: inset 3px 0 0 var(--myave-accent);
}

.bg-item__thumb {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 72px;
  height: 40px;
  overflow: hidden;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
}

/* 缩略图允许 contain：它只是"认得出是哪张"的小格子，不是全尺寸展示 */
.bg-item__img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.bg-item__thumb-empty {
  color: var(--myave-text-soft);
  font-size: var(--myave-text-xs);
}

.bg-item__meta {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.bg-item__label {
  color: var(--myave-text);
  font-size: var(--myave-text-sm);
  overflow-wrap: anywhere;
}

.bg-item__sub {
  color: var(--myave-text-soft);
  font-size: var(--myave-text-xs);
}

.bg-item__actions {
  flex: none;
  display: flex;
  gap: var(--myave-space-2);
}

.bg-item__btn {
  padding: 4px 10px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
  color: var(--myave-text);
  font-family: inherit;
  font-size: var(--myave-text-xs);
  cursor: pointer;
}

.bg-item__btn:hover:not(:disabled) {
  border-color: var(--myave-primary);
}

.bg-item__btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.bg-item__btn--danger:hover:not(:disabled) {
  border-color: var(--myave-danger);
  color: var(--myave-danger);
}

.bg-item__btn:focus-visible {
  outline: 2px solid var(--myave-focus-ring);
  outline-offset: 2px;
}

.theme__note--error {
  color: var(--myave-danger);
}

/* 提醒（如"上次选的那首不在了"）：用警告色，但不当成错误 */
.theme__note--warn {
  color: var(--myave-warning);
}

/* 三合一联动开关（P2-T08） */
.linkage {
  margin-top: var(--myave-space-3);
  padding: var(--myave-space-3);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius);
  background: var(--myave-surface-2);
}

.linkage__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--myave-space-2);
  margin-top: var(--myave-space-2);
}

.linkage__name {
  flex: none;
  min-width: 72px;
  color: var(--myave-text);
  font-size: var(--myave-text-sm);
}

.linkage__hint {
  color: var(--myave-text-soft);
  font-size: var(--myave-text-xs);
}

/*
 * 背景音乐播放器（P2-T07）。
 * 只画控制面板 —— 真正的 <audio> 元素在壳层（components/BackgroundMusic.vue）。
 */
.player {
  margin-top: var(--myave-space-3);
  padding: var(--myave-space-3);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius);
  background: var(--myave-surface-2);
}

.player__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--myave-space-2);
}

.player__btn {
  padding: 6px 14px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface);
  color: var(--myave-text);
  font-family: inherit;
  font-size: var(--myave-text-sm);
  cursor: pointer;
}

/* 播放/暂停是主操作：主色实底 */
.player__btn--main {
  border-color: var(--myave-primary);
  background: var(--myave-primary);
  color: var(--myave-primary-fg);
  min-width: 84px;
}

.player__btn:hover:not(:disabled) {
  border-color: var(--myave-primary);
}

.player__btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.player__btn:focus-visible {
  outline: 2px solid var(--myave-focus-ring);
  outline-offset: 2px;
}

/* 循环/静音按下时：强调色竖条，和别处的"已开启"一个说法 */
.player__btn[aria-pressed='true'] {
  border-color: var(--myave-accent);
  box-shadow: inset 3px 0 0 var(--myave-accent);
}

.player__clock {
  margin-left: auto;
  color: var(--myave-text-soft);
  font-family: var(--myave-font-mono);
  font-size: var(--myave-text-sm);
}

.player__volume {
  display: flex;
  align-items: center;
  gap: var(--myave-space-2);
  margin-top: var(--myave-space-3);
}

.player__volume-label {
  flex: none;
  min-width: 88px;
  color: var(--myave-text-soft);
  font-size: var(--myave-text-xs);
}

.player__volume input[type='range'] {
  flex: 1;
  accent-color: var(--myave-primary);
}

/* 音频条目的"缩略图"位：放的是格式标签（MP3 / WAV / FLAC / 空） */
.bg-item__thumb--audio {
  font-family: var(--myave-font-mono);
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
  letter-spacing: 0.5px;
}

/* 自定义配色方案（P2-T09） */
.custom {
  margin-top: var(--myave-space-3);
  padding: var(--myave-space-3);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius);
  background: var(--myave-surface-2);
}

.custom__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--myave-space-3);
  margin-top: var(--myave-space-2);
}

.custom__name {
  display: flex;
  align-items: center;
  gap: var(--myave-space-2);
}

.custom__label {
  color: var(--myave-text-soft);
  font-size: var(--myave-text-xs);
}

.custom__name input {
  min-width: 200px;
  padding: 6px 10px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface);
  color: var(--myave-text);
  font-family: inherit;
  font-size: var(--myave-text-sm);
}

.custom__hint {
  color: var(--myave-text-soft);
  font-size: var(--myave-text-xs);
}

.custom__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
  gap: var(--myave-space-2);
  margin-top: var(--myave-space-3);
}

.custom__cell {
  display: flex;
  align-items: center;
  gap: var(--myave-space-2);
  padding: 4px 6px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface);
}

.custom__cell input[type='color'] {
  width: 32px;
  height: 24px;
  padding: 0;
  border: none;
  background: none;
  cursor: pointer;
}

.custom__code {
  font-family: var(--myave-font-mono);
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
  overflow-wrap: anywhere;
}

.custom__swatches {
  flex: none;
  display: flex;
  gap: 2px;
  width: 72px;
  height: 24px;
  overflow: hidden;
}

.custom__swatch {
  flex: 1;
  border-radius: 2px;
}

.theme__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: var(--myave-space-3);
}

.swatch {
  display: flex;
  align-items: flex-start;
  gap: var(--myave-space-3);
  padding: var(--myave-space-3);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface);
}

.swatch__chip {
  flex: none;
  width: 44px;
  height: 44px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
}

.swatch__meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.swatch__code {
  font-family: var(--myave-font-mono);
  font-size: var(--myave-text-xs);
  color: var(--myave-text);
  word-break: break-all;
}

.swatch__usage {
  font-size: var(--myave-text-xs);
  line-height: var(--myave-leading-body);
  color: var(--myave-text-soft);
}

.theme__note {
  margin: var(--myave-space-3) 0 0;
  font-size: var(--myave-text-xs);
  line-height: var(--myave-leading-body);
  color: var(--myave-text-soft);
}
</style>
