<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useChat } from '@renderer/composables/useChat'
import { useCharacters } from '@renderer/composables/useCharacters'
import { useRoleplay } from '@renderer/composables/useRoleplay'
import { useSpeech } from '@renderer/composables/useSpeech'
import CharacterEditor from '@renderer/components/CharacterEditor.vue'
import { effectiveSlot, useBackgrounds } from '@renderer/composables/useBackgrounds'
import { characterAvatar } from '@renderer/assets/characters'
import RoleplayPanel from '@renderer/components/chat/RoleplayPanel.vue'
import StickerBubble from '@renderer/components/chat/StickerBubble.vue'
import StickerPicker from '@renderer/components/chat/StickerPicker.vue'
import { MAX_CHAT_TEXT } from '@shared/chat'
import {
  MAX_STICKERS_PER_MESSAGE,
  extractStickerIds,
  isStickerOnly,
  parseStickerMessage,
  resolveSticker,
  type StickerItem
} from '@shared/stickers'

/**
 * AI 聊天（功能四）—— P4-T01/T02/T03 的界面半，P4-T09 改成聊天软件的样子。
 *
 * 布局照聊天软件来，不照后台管理来：
 *   左栏 = 会话列表（头像 + 名字 + 最后一句 + 时间），点一条就切过去；
 *   右栏 = 聊天页（顶部条、灰底消息流、左右气泡、底部输入条）。
 *
 * 五条规矩：
 *   1. 提示词由主进程拼（人设 + 世界书 + 对面这个人 + 台词样本 + 表情包 + 聊天规矩），
 *      这一页**没有也不能改**人设；要改设定走「设定」面板，那是写给主进程的数据，不是拼提示词；
 *   2. 发送失败时用户那句话仍在（主进程先落库再请求），错误原因摊在消息上方；
 *   3. 删会话要二次确认（消息会一起没），删完回到"没选会话"；
 *   4. 颜色只用 --myave-* 令牌，本文件不写字面色值（角色头像的底色来自库里的角色卡）；
 *   5. 消息里的 `[sticker:id]` 是表情包，渲染成贴图；认不出来的贴图退化成文字，不吞掉整条消息。
 */

const chat = useChat()
const roleplay = useRoleplay()
const draft = ref('')

/*
 * 聊天页背景图（2026-11-19）：主题页里选的那张背景，要真的铺在对话框里。
 *
 * 取的是「当前生效那张」的协议地址（`myave-bg://image/...`）——渲染层拿不到路径，
 * 也不自己判断文件在不在。`available: false` 时地址为 null，这里就整层不画，
 * 退回主题底色（不画破图、不留白，P2-T06 的 forbidden 原文）。
 */
const backgrounds = useBackgrounds()
const chatBackgroundUrl = computed(() => {
  const slot = effectiveSlot(backgrounds)
  if (!slot || !slot.available || !slot.url) return null
  return slot.url
})

/** 语音朗读：默认关，开了才念；念不出来只提示、不影响对话 */
const speech = useSpeech()

/** 角色管理：建 / 改 / 删角色、导入导出角色卡 */
const characters = useCharacters()

/** 面板开关：设定 / 表情包 / 新聊天（同一时刻只开一个，省得挤） */
const panelOpen = ref(false)
const stickersOpen = ref(false)
const newChatOpen = ref(false)

/** 表情包选过头的提示（不是错误，就一句话） */
const stickerNotice = ref<string | null>(null)

const streamRef = ref<HTMLElement | null>(null)

/** 桌宠点了本体 → 主进程让聊天页切到某个会话（DP-06） */
let unsubscribeFocus: (() => void) | null = null

onMounted(() => {
  void chat.load()
  void roleplay.load()
  unsubscribeFocus =
    window.myave?.onChatFocus?.((payload) => {
      void chat.load().then(() => chat.open(payload.sessionId))
    }) ?? null
})

onBeforeUnmount(() => {
  unsubscribeFocus?.()
  unsubscribeFocus = null
  // 离开聊天页就把嘴闭上（否则念到一半还在后台响）
  speech.stop()
})

/** 左边按季分组列角色（mygo / avemujica），别把 10 个人堆成一坨 */
const characterGroups = computed(() => {
  const groups: Array<{ label: string; items: typeof chat.characters.value }> = []
  const mygo = chat.characters.value.filter((item) => item.band === 'mygo')
  const mujica = chat.characters.value.filter((item) => item.band === 'avemujica')
  const other = chat.characters.value.filter((item) => item.band !== 'mygo' && item.band !== 'avemujica')
  if (mygo.length > 0) groups.push({ label: 'MyGO!!!!!', items: mygo })
  if (mujica.length > 0) groups.push({ label: 'Ave Mujica', items: mujica })
  if (other.length > 0) groups.push({ label: '其它', items: other })
  return groups
})

/** 当前会话属于哪个角色（顶部条要画头像、名字） */
const currentCharacter = computed(() => {
  const session = chat.current.value
  if (!session) return null
  return chat.characters.value.find((item) => item.id === session.characterId) ?? null
})

/** 会话 → 角色（列表里要给每行画头像） */
function characterOf(characterId: number): (typeof chat.characters.value)[number] | null {
  return chat.characters.value.find((item) => item.id === characterId) ?? null
}

/** 头像上是名字的第一个字（没有头像图时的占位） */
function initialOf(name: string): string {
  return name.trim().slice(0, 1) || '？'
}

/** 头像底色：库里的角色卡颜色；没有就走令牌 */
function avatarStyle(color: string | null): Record<string, string> {
  return { background: color ?? 'var(--myave-chat-avatar)' }
}

/** 有出好的头像图就用图，没有返回 null（模板里退回首字母） */
function avatarOf(slug: string | null | undefined): string | null {
  return characterAvatar(slug)
}

/** 删除二次确认：先点一次进"确认态" */
const pendingDelete = ref<number | null>(null)

function askDelete(sessionId: number): void {
  pendingDelete.value = sessionId
}

async function confirmDelete(sessionId: number): Promise<void> {
  pendingDelete.value = null
  await chat.removeSession(sessionId)
}

async function startChat(characterId: number): Promise<void> {
  newChatOpen.value = false
  await chat.createSession(characterId)
}

function togglePanel(): void {
  panelOpen.value = !panelOpen.value
  if (panelOpen.value) {
    stickersOpen.value = false
    newChatOpen.value = false
  }
}

function toggleStickers(): void {
  stickersOpen.value = !stickersOpen.value
  stickerNotice.value = null
  if (stickersOpen.value) {
    panelOpen.value = false
    newChatOpen.value = false
  }
}

function toggleNewChat(): void {
  newChatOpen.value = !newChatOpen.value
  if (newChatOpen.value) {
    panelOpen.value = false
    stickersOpen.value = false
  }
}

/** 点一张表情包 = 把那句 `[sticker:id]` 塞进输入框（不直接发，让人还能补半句话） */
function pickSticker(id: string): void {
  const used = extractStickerIds(draft.value)
  if (used.length >= MAX_STICKERS_PER_MESSAGE) {
    stickerNotice.value = `一条消息最多贴 ${MAX_STICKERS_PER_MESSAGE} 张表情`
    return
  }
  const token = `[sticker:${id}]`
  draft.value = draft.value.trim() === '' ? token : `${draft.value.trimEnd()} ${token}`
  stickerNotice.value = null
  stickersOpen.value = false
}

async function submit(): Promise<void> {
  const sessionId = chat.currentId.value
  const text = draft.value
  if (text.trim() === '' || chat.sending.value) return
  draft.value = ''
  stickerNotice.value = null
  // 记下发送前最后一条角色消息的 id：回来之后只念**新的**那一条，不重复念旧的
  const lastAssistantId = [...chat.messages.value].reverse().find((row) => row.role === 'assistant')?.id ?? 0
  await chat.send(text)

  if (!speech.enabled.value || chat.currentId.value !== sessionId) return
  const fresh = [...chat.messages.value].reverse().find((row) => row.role === 'assistant' && row.id > lastAssistantId)
  if (fresh) {
    const outcome = speech.speak(fresh.content.replace(/\[sticker:[a-z0-9-]+\]/g, '，表情包，'))
    // 念不出来不算错误：对话已经成功了，只在旁边写一句原因
    if (!outcome.ok) speech.lastError.value = outcome.reason ?? '朗读失败（对话不受影响）'
  }
}

/** 语音开关（默认关；没有语音能力时禁用并说明） */
function toggleSpeech(event: Event): void {
  speech.setEnabled((event.target as HTMLInputElement).checked)
}

/** 回车发送、Shift+回车换行（聊天框的通用习惯） */
function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault()
    void submit()
  }
}

/** 时间显示：只到分钟，别把 ISO 串摊给主人 */
function timeText(iso: string): string {
  const date = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z')
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

/** 列表里的时间更短：今天只有时刻，别的日子只有日期 */
function shortTime(iso: string): string {
  const date = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z')
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()
  if (sameDay) return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  return date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })
}

type RenderSegment =
  | { kind: 'text'; text: string }
  | { kind: 'sticker'; id: string; sticker: StickerItem | null }

/** 把消息正文拆成能画的东西：文字段 + 贴图（认不出的贴图给 null，渲染成文字） */
function segmentsOf(content: string): RenderSegment[] {
  const packs = roleplay.packs.value
  return parseStickerMessage(content).map((segment) =>
    segment.kind === 'text'
      ? { kind: 'text' as const, text: segment.text }
      : { kind: 'sticker' as const, id: segment.id, sticker: resolveSticker(packs, segment.id) }
  )
}

function onlyStickers(content: string): boolean {
  return isStickerOnly(content)
}

/** 新消息进来就贴到底部（聊天软件的默认行为） */
watch(
  () => [chat.messages.value.length, chat.currentId.value, chat.sending.value],
  async () => {
    await nextTick()
    // 贴图/换行落地后高度还会变一次，等一帧再贴，免得停在半截
    requestAnimationFrame(() => {
      const element = streamRef.value
      if (element) element.scrollTop = element.scrollHeight
    })
  }
)

/** 消息流自己变高（贴图加载、窗口缩放）时继续贴住底部 */
let streamObserver: ResizeObserver | null = null
onMounted(() => {
  // 背景图状态是全局单例，主题页不先开也得拉一次 —— 否则进来聊天页是空底
  void backgrounds.load()
  const element = streamRef.value
  if (!element || typeof ResizeObserver === 'undefined') return
  streamObserver = new ResizeObserver(() => {
    const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 80
    if (nearBottom) element.scrollTop = element.scrollHeight
  })
  streamObserver.observe(element)
})
onBeforeUnmount(() => {
  streamObserver?.disconnect()
  streamObserver = null
})

/** 发送键能不能点 */
const canSend = computed(() => chat.configured.value && chat.currentId.value !== null && !chat.sending.value)

/** 当前在跟谁聊（表情包面板要按角色取包） */
const currentSlug = computed(() => currentCharacter.value?.slug ?? '')
const currentName = computed(() => currentCharacter.value?.name ?? '角色')
</script>

<template>
  <article class="chat">
    <p class="module__badge" data-status="已实现：角色会话 / 消息持久化（收发需要先在设置中心配好接口）">
      已实现：角色会话 / 消息持久化（收发需要先在设置中心配好接口）
    </p>
    <h1 class="chat__title">AI 聊天</h1>

    <CharacterEditor />

    <p v-if="!chat.configured.value" class="chat__banner" data-testid="chat-unconfigured">
      现在还不能收发消息：{{ chat.unconfiguredReason.value ?? 'AI 接口还没配好' }}
      配好之后回到这一页就能直接聊；已经存下的会话与消息不受影响，随时能翻。
    </p>

    <p v-if="chat.error.value" class="chat__error" role="alert" data-testid="chat-error">{{ chat.error.value }}</p>
    <p v-if="chat.notice.value" class="chat__notice" data-testid="chat-notice">{{ chat.notice.value }}</p>

    <div class="app">
      <!-- 左栏：会话列表 -->
      <aside class="list" data-testid="chat-session-list">
        <header class="list__head">
          <span class="list__caption">聊天</span>
          <button
            type="button"
            class="list__new"
            data-testid="chat-new-toggle"
            :title="newChatOpen ? '收起' : '新开一个聊天'"
            @click="toggleNewChat"
          >
            ＋
          </button>
        </header>

        <div v-if="newChatOpen" class="newchat">
          <p v-if="chat.loading.value" class="empty">正在读角色……</p>
          <div v-for="group in characterGroups" :key="group.label" class="newchat__group">
            <p class="newchat__label">{{ group.label }}</p>
            <button
              v-for="person in group.items"
              :key="person.id"
              type="button"
              class="newchat__person"
              :data-testid="`chat-character-${person.slug}`"
              @click="startChat(person.id)"
            >
              <span class="avatar avatar--sm" :style="avatarStyle(person.color)">
                <img
                  v-if="avatarOf(person.slug)"
                  class="avatar__img"
                  :src="avatarOf(person.slug) ?? undefined"
                  :alt="person.name"
                />
                <template v-else>{{ initialOf(person.name) }}</template>
              </span>
              <span class="newchat__name">{{ person.name }}</span>
              <span v-if="!person.hasPersona" class="newchat__warn">没人设</span>
            </button>
          </div>
        </div>

        <p v-if="chat.sessions.value.length === 0" class="empty list__empty">
          还没有聊天。点右上角「＋」挑一个人开始。
        </p>

        <ul v-else class="list__rows">
          <li
            v-for="session in chat.sessions.value"
            :key="session.id"
            class="row"
            :class="{ 'row--on': session.id === chat.currentId.value }"
            data-testid="chat-session"
          >
            <button type="button" class="row__open" @click="chat.open(session.id)">
              <span
                class="avatar"
                :style="avatarStyle(characterOf(session.characterId)?.color ?? null)"
              >
                <img
                  v-if="avatarOf(characterOf(session.characterId)?.slug)"
                  class="avatar__img"
                  :src="avatarOf(characterOf(session.characterId)?.slug) ?? undefined"
                  :alt="session.characterName"
                />
                <template v-else>{{ initialOf(session.characterName) }}</template>
              </span>
              <span class="row__body">
                <span class="row__top">
                  <span class="row__name">{{ session.characterName }}</span>
                  <span class="row__time">{{ shortTime(session.updatedAt) }}</span>
                </span>
                <span class="row__last">{{ session.lastMessage ?? '还没有消息' }}</span>
              </span>
            </button>
            <button v-if="pendingDelete !== session.id" type="button" class="row__del" @click="askDelete(session.id)">
              删
            </button>
            <button v-else type="button" class="row__del row__del--on" @click="confirmDelete(session.id)">真删？</button>
          </li>
        </ul>
      </aside>

      <!-- 右栏：聊天页 -->
      <section class="room">
        <div
          v-if="chatBackgroundUrl"
          class="room__bg"
          data-testid="chat-room-bg"
          :style="{ backgroundImage: `url(${chatBackgroundUrl})` }"
          aria-hidden="true"
        ></div>
        <header class="room__head">
          <div class="room__who">
            <span
              v-if="currentCharacter"
              class="avatar avatar--sm"
              :style="avatarStyle(currentCharacter.color)"
            >
              <img
                v-if="avatarOf(currentCharacter.slug)"
                class="avatar__img"
                :src="avatarOf(currentCharacter.slug) ?? undefined"
                :alt="currentCharacter.name"
              />
              <template v-else>{{ initialOf(currentCharacter.name) }}</template>
            </span>
            <span class="room__names">
              <span class="room__name">{{ currentCharacter?.name ?? '还没选会话' }}</span>
              <span v-if="currentCharacter?.band" class="room__band">{{
                currentCharacter.band === 'mygo' ? 'MyGO!!!!!' : 'Ave Mujica'
              }}</span>
            </span>
          </div>
          <div class="room__tools">
            <label
              class="room__tts"
              :title="speech.supported.value ? '用系统语音念角色回复（默认关）' : '这台机器的系统语音不可用'"
            >
              <input
                type="checkbox"
                :checked="speech.enabled.value"
                :disabled="!speech.supported.value"
                data-testid="chat-tts-toggle"
                @change="toggleSpeech"
              />
              朗读
            </label>
            <button
              type="button"
              class="room__tool"
              :class="{ 'room__tool--on': panelOpen }"
              data-testid="chat-roleplay-toggle"
              @click="togglePanel"
            >
              设定
            </button>
          </div>
        </header>

        <p v-if="speech.lastError.value" class="chat__notice room__tts-error" data-testid="chat-tts-error">
          {{ speech.lastError.value }}
        </p>

        <!-- 设定面板：盖在消息区上方，收起就还原来聊天 -->
        <div v-if="panelOpen" class="room__panel">
          <RoleplayPanel :slug="currentSlug" :character-name="currentName" @close="panelOpen = false" />
        </div>

        <div v-show="!panelOpen" ref="streamRef" class="stream" data-testid="chat-messages">
          <p v-if="chat.currentId.value === null" class="empty stream__empty">
            左边挑一条聊天，或者点「＋」新开一个。
          </p>
          <p v-else-if="chat.loading.value" class="empty stream__empty">正在读消息……</p>
          <p v-else-if="chat.messages.value.length === 0" class="empty stream__empty">
            这里还空着。说句话，或者贴张表情包吧{{ chat.configured.value ? '' : '（配好接口之后）' }}。
          </p>
          <div v-else class="stream__rows">
            <div
              v-for="message in chat.messages.value"
              :key="message.id"
              class="msg"
              :class="message.role === 'user' ? 'msg--me' : 'msg--them'"
              data-testid="chat-message"
            >
              <div v-if="onlyStickers(message.content)" class="msg__sticker-only">
                <template v-for="(segment, index) in segmentsOf(message.content)" :key="index">
                  <StickerBubble v-if="segment.kind === 'sticker' && segment.sticker" :sticker="segment.sticker" />
                  <span v-else-if="segment.kind === 'sticker'" class="msg__unknown">[表情]</span>
                </template>
              </div>
              <div v-else class="msg__bubble">
                <template v-for="(segment, index) in segmentsOf(message.content)" :key="index">
                  <p v-if="segment.kind === 'text'" class="msg__text">{{ segment.text }}</p>
                  <StickerBubble
                    v-else-if="segment.sticker"
                    class="msg__sticker"
                    :sticker="segment.sticker"
                    size="sm"
                  />
                  <span v-else class="msg__unknown">[表情]</span>
                </template>
              </div>
              <span class="msg__time">{{ timeText(message.createdAt) }}</span>
            </div>
            <p v-if="chat.sending.value" class="msg__typing" data-testid="chat-sending">对方正在输入…</p>
          </div>
        </div>

        <!-- 输入区 -->
        <form class="composer" @submit.prevent="submit">
          <p v-if="stickerNotice" class="composer__hint">{{ stickerNotice }}</p>
          <div v-if="stickersOpen" class="composer__picker">
            <StickerPicker :packs="roleplay.packs.value" :slug="currentSlug" :character-name="currentName" @pick="pickSticker" />
          </div>
          <div class="composer__bar">
            <button
              type="button"
              class="composer__sticker"
              :class="{ 'composer__sticker--on': stickersOpen }"
              :disabled="chat.currentId.value === null"
              :title="stickersOpen ? '收起表情' : '发表情包'"
              data-testid="chat-sticker-toggle"
              @click="toggleStickers"
            >
              ☺
            </button>
            <textarea
              v-model="draft"
              class="composer__input"
              rows="1"
              :maxlength="MAX_CHAT_TEXT"
              :disabled="!chat.configured.value || chat.currentId.value === null || chat.sending.value"
              :placeholder="
                !chat.configured.value
                  ? '先在设置中心配好 AI 接口，这里才能发消息'
                  : chat.currentId.value === null
                    ? '先选一条聊天'
                    : '说点什么（回车发送，Shift+回车换行）'
              "
              data-testid="chat-input"
              @keydown="onKeydown"
            />
            <button type="submit" class="composer__send" :disabled="!canSend" data-testid="chat-send">
              {{ chat.sending.value ? '发送中…' : '发送' }}
            </button>
          </div>
        </form>
      </section>
    </div>
  </article>
</template>

<style scoped>
.chat {
  padding: var(--myave-space-6);
  max-width: 1180px;
}

.module__badge {
  display: inline-block;
  margin: 0 0 var(--myave-space-3);
  padding: 2px var(--myave-space-2);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.chat__title {
  margin: 0 0 var(--myave-space-3);
  font-family: var(--myave-font-display);
  font-size: var(--myave-text-xl);
  color: var(--myave-text);
}

.chat__banner {
  margin: 0 0 var(--myave-space-3);
  padding: var(--myave-space-2) var(--myave-space-3);
  border-left: 3px solid var(--myave-warning);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
  font-size: var(--myave-text-sm);
  line-height: var(--myave-leading-body);
  color: var(--myave-text);
}

.chat__error {
  margin: 0 0 var(--myave-space-2);
  font-size: var(--myave-text-sm);
  color: var(--myave-danger);
}

.chat__notice {
  margin: 0 0 var(--myave-space-2);
  font-size: var(--myave-text-sm);
  color: var(--myave-success);
}

/* 整个聊天窗口：左列表 + 右对话，圆角一块，阴影一层
   高度跟着视口走：上面的标题/横幅吃掉多少，这里就收多少，输入条永远留在窗内 */
.app {
  display: grid;
  grid-template-columns: 300px 1fr;
  height: clamp(420px, calc(100vh - 320px), 760px);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius);
  background: var(--myave-chat-list);
  box-shadow: var(--myave-shadow-card);
  overflow: hidden;
}

/* ---------- 左栏 ---------- */
.list {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-right: 1px solid var(--myave-line);
  background: var(--myave-chat-list);
}

.list__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--myave-space-3);
  border-bottom: 1px solid var(--myave-line);
}

.list__caption {
  font-family: var(--myave-font-display);
  font-size: var(--myave-text-base);
  color: var(--myave-text);
}

.list__new {
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid var(--myave-line);
  border-radius: 999px;
  background: transparent;
  color: var(--myave-text-soft);
  font-size: var(--myave-text-base);
  line-height: 1;
  cursor: pointer;
}

.list__new:hover {
  border-color: var(--myave-primary);
  color: var(--myave-primary);
}

.list__empty {
  padding: var(--myave-space-3);
}

.newchat {
  max-height: 260px;
  overflow-y: auto;
  padding: var(--myave-space-2) var(--myave-space-3);
  border-bottom: 1px solid var(--myave-line);
  background: var(--myave-surface);
}

.newchat__group + .newchat__group {
  margin-top: var(--myave-space-2);
}

.newchat__label {
  margin: 0 0 2px;
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.newchat__person {
  display: flex;
  align-items: center;
  gap: var(--myave-space-1);
  width: 100%;
  padding: 3px 4px;
  border: 0;
  border-radius: var(--myave-radius-sm);
  background: transparent;
  color: var(--myave-text);
  font-size: var(--myave-text-sm);
  text-align: left;
  cursor: pointer;
}

.newchat__person:hover {
  background: var(--myave-surface-2);
}

.newchat__name {
  flex: 1;
}

.newchat__warn {
  font-size: var(--myave-text-xs);
  color: var(--myave-warning);
}

.list__rows {
  flex: 1;
  min-height: 0;
  margin: 0;
  padding: 0;
  list-style: none;
  overflow-y: auto;
}

.row {
  display: flex;
  align-items: center;
  border-bottom: 1px solid var(--myave-line);
}

.row--on {
  background: var(--myave-surface-2);
}

.row:hover {
  background: var(--myave-surface-2);
}

.row__open {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--myave-space-2);
  padding: var(--myave-space-2) var(--myave-space-3);
  border: 0;
  background: transparent;
  color: var(--myave-text);
  text-align: left;
  cursor: pointer;
}

.row__body {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
}

.row__top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--myave-space-1);
}

.row__name {
  font-size: var(--myave-text-sm);
  color: var(--myave-text);
}

.row__time {
  flex: none;
  font-family: var(--myave-font-mono);
  font-size: var(--myave-text-xs);
  color: var(--myave-chat-time);
}

.row__last {
  overflow: hidden;
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
  white-space: nowrap;
  text-overflow: ellipsis;
}

.row__del {
  flex: none;
  margin-right: var(--myave-space-2);
  padding: 1px 6px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: transparent;
  color: var(--myave-text-soft);
  font-size: var(--myave-text-xs);
  cursor: pointer;
}

.row__del--on {
  border-color: var(--myave-danger);
  color: var(--myave-danger);
}

/* 圆形头像：底色来自库里的角色卡，占位是令牌 */
.avatar {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 999px;
  color: var(--myave-primary-fg);
  font-family: var(--myave-font-display);
  font-size: var(--myave-text-sm);
  overflow: hidden;
}

.avatar--sm {
  width: 26px;
  height: 26px;
  font-size: var(--myave-text-xs);
}

/* 主人出好的头像图：铺满圆，不再露底色（没图时退回上面的首字母） */
.avatar__img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center 22%;
}

/* ---------- 右栏 ---------- */
.room {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--myave-chat-canvas);
}

/*
 * 背景图层（主题页选的那张图）。
 *   · 压暗一层：图是照片，气泡和文字必须仍然读得清 —— 用 chat-canvas 的 62% 蒙一层；
 *   · z-index:0 垫底，头部/消息流/输入条都在它上面（下面各块给了 position:relative + z-index:1）；
 *   · 没图时整个节点不渲染（v-if），底色退回 --myave-chat-canvas。
 */
.room__bg {
  position: absolute;
  inset: 0;
  z-index: 0;
  background-position: center;
  background-size: cover;
  background-repeat: no-repeat;
  opacity: 1;
  pointer-events: none;
}

.room__bg::after {
  content: '';
  position: absolute;
  inset: 0;
  background: color-mix(in srgb, var(--myave-chat-canvas) 62%, transparent);
}

.room__head,
.stream,
.composer {
  position: relative;
  z-index: 1;
}

.room__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--myave-space-2);
  padding: var(--myave-space-2) var(--myave-space-3);
  background: var(--myave-chat-header);
  color: var(--myave-chat-header-fg);
}

.room__who {
  display: flex;
  align-items: center;
  gap: var(--myave-space-2);
  min-width: 0;
}

.room__names {
  display: flex;
  flex-direction: column;
  line-height: var(--myave-leading-tight);
  min-width: 0;
}

.room__name {
  font-family: var(--myave-font-display);
  font-size: var(--myave-text-base);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.room__band {
  font-size: var(--myave-text-xs);
  opacity: 0.75;
}

.room__tools {
  display: flex;
  align-items: center;
  gap: var(--myave-space-2);
}

.room__tts {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--myave-text-xs);
  color: var(--myave-chat-header-fg);
  white-space: nowrap;
  cursor: pointer;
}

.room__tool {
  padding: 2px 10px;
  border: 1px solid var(--myave-chat-header-fg);
  border-radius: 999px;
  background: transparent;
  color: var(--myave-chat-header-fg);
  font-size: var(--myave-text-xs);
  cursor: pointer;
}

.room__tool--on {
  background: var(--myave-chat-header-fg);
  color: var(--myave-chat-header);
}

.room__tts-error {
  margin: var(--myave-space-1) var(--myave-space-3) 0;
}

.room__panel {
  flex: 1;
  min-height: 0;
  padding: var(--myave-space-2);
  overflow: hidden;
}

.stream {
  flex: 1;
  min-height: 0;
  padding: var(--myave-space-3);
  overflow-y: auto;
}

.stream__empty {
  padding: var(--myave-space-3) 0;
}

.stream__rows {
  display: flex;
  flex-direction: column;
  gap: var(--myave-space-2);
}

.msg {
  display: flex;
  flex-direction: column;
  max-width: 74%;
}

.msg--them {
  align-self: flex-start;
  align-items: flex-start;
}

.msg--me {
  align-self: flex-end;
  align-items: flex-end;
}

.msg__bubble {
  padding: var(--myave-space-2) var(--myave-space-3);
  border-radius: calc(var(--myave-radius) + 4px);
  box-shadow: var(--myave-shadow-card);
}

.msg--them .msg__bubble {
  border: 1px solid var(--myave-line);
  border-top-left-radius: var(--myave-radius-sm);
  background: var(--myave-chat-bubble-them);
  color: var(--myave-chat-bubble-them-fg);
}

.msg--me .msg__bubble {
  border-top-right-radius: var(--myave-radius-sm);
  background: var(--myave-chat-bubble-me);
  color: var(--myave-chat-bubble-me-fg);
}

.msg__text {
  margin: 0;
  font-size: var(--myave-text-sm);
  line-height: var(--myave-leading-body);
  white-space: pre-wrap;
  word-break: break-word;
}

.msg__text + .msg__text {
  margin-top: var(--myave-space-1);
}

.msg__sticker {
  display: inline-flex;
  margin-top: var(--myave-space-1);
}

.msg__sticker-only {
  display: flex;
  flex-wrap: wrap;
  gap: var(--myave-space-1);
  justify-content: inherit;
}

.msg__unknown {
  font-size: var(--myave-text-xs);
  opacity: 0.7;
}

.msg__time {
  margin-top: 2px;
  font-family: var(--myave-font-mono);
  font-size: var(--myave-text-xs);
  color: var(--myave-chat-time);
}

.msg__typing {
  align-self: flex-start;
  margin: 0;
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

/* ---------- 输入区 ---------- */
.composer {
  position: relative;
  padding: var(--myave-space-2) var(--myave-space-3);
  border-top: 1px solid var(--myave-line);
  background: var(--myave-chat-list);
}

.composer__hint {
  margin: 0 0 var(--myave-space-1);
  font-size: var(--myave-text-xs);
  color: var(--myave-warning);
}

.composer__picker {
  position: absolute;
  right: var(--myave-space-3);
  bottom: calc(100% - 4px);
  z-index: 2;
  width: 268px;
}

.composer__bar {
  display: flex;
  align-items: flex-end;
  gap: var(--myave-space-1);
}

.composer__sticker {
  flex: none;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid var(--myave-line);
  border-radius: 999px;
  background: var(--myave-surface);
  color: var(--myave-text-soft);
  font-size: var(--myave-text-base);
  line-height: 1;
  cursor: pointer;
}

.composer__sticker--on {
  border-color: var(--myave-primary);
  color: var(--myave-primary);
}

.composer__sticker:disabled {
  opacity: 0.5;
  cursor: default;
}

.composer__input {
  flex: 1;
  min-height: 32px;
  max-height: 96px;
  padding: 7px 10px;
  border: 1px solid var(--myave-line);
  border-radius: 999px;
  background: var(--myave-surface);
  color: var(--myave-text);
  font-family: var(--myave-font-body);
  font-size: var(--myave-text-sm);
  resize: none;
}

.composer__send {
  flex: none;
  padding: 7px 16px;
  border: 1px solid var(--myave-primary);
  border-radius: 999px;
  background: var(--myave-primary);
  color: var(--myave-primary-fg);
  font-size: var(--myave-text-sm);
  cursor: pointer;
}

.composer__send:disabled {
  opacity: 0.5;
  cursor: default;
}

.empty {
  margin: 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-text-soft);
}
</style>
