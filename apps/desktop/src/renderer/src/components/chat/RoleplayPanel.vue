<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoleplay } from '@renderer/composables/useRoleplay'
import { RELATION_LABELS, type RelationKind, type UserProfile } from '@shared/user-profile'
import { WORLDBOOK_LIMITS, type WorldbookEntry } from '@shared/worldbook'
import StickerBubble from './StickerBubble.vue'

/**
 * 角色扮演设定面板（P4-T08）。
 *
 * 三张页签对应三份配置：
 *   世界书 —— 背景设定。常驻的每次都带上，触发的按关键词上；都算 token 预算（主进程裁）。
 *   我的设定 —— 对面这个人是谁。关系选「网友」时**动作描写直接关死**，不给改。
 *   表情包 —— 现在是纯色块占位，等真图；按角色 slug 分，不串台。
 *
 * 改动都先落在本地的 draft 上，点「保存」才回主进程 —— 主进程会再校验一遍，
 * 它回来的才算数（所以字段错误的红字由它给）。
 */
const props = defineProps<{ slug: string; characterName: string }>()
const emit = defineEmits<{ close: [] }>()

const state = useRoleplay()

const tab = ref<'worldbook' | 'me' | 'stickers'>('worldbook')

const draftEntries = ref<WorldbookEntry[]>([])
const draftProfile = ref<UserProfile>({ ...state.profile.value })

const loaded = ref(false)

watch(
  () => state.entries.value,
  (value) => {
    draftEntries.value = value.map((entry) => ({ ...entry, keys: [...entry.keys] }))
  },
  { immediate: true }
)

watch(
  () => state.profile.value,
  (value) => {
    draftProfile.value = { ...value, topics: [...value.topics], avoid: [...value.avoid] }
  },
  { immediate: true }
)

onMounted(() => {
  if (loaded.value) return
  loaded.value = true
  void state.load()
})

/** 常驻/触发的可选项：值 → 人话 */
const modeOptions: { value: WorldbookEntry['mode']; label: string }[] = [
  { value: 'constant', label: '常驻（每次都带）' },
  { value: 'selective', label: '触发（提到关键词才带）' }
]

const relationOptions = computed(() =>
  (Object.keys(RELATION_LABELS) as RelationKind[]).map((value) => ({ value, label: RELATION_LABELS[value] }))
)

/** 列表类字段在界面上就是一行顿号分隔的文字 */
function splitList(text: string): string[] {
  return text
    .split(/[,，、\s]+/)
    .map((item) => item.trim())
    .filter((item) => item !== '')
}

const topicsText = computed({
  get: () => draftProfile.value.topics.join('、'),
  set: (value: string) => {
    draftProfile.value = { ...draftProfile.value, topics: splitList(value) }
  }
})

const avoidText = computed({
  get: () => draftProfile.value.avoid.join('、'),
  set: (value: string) => {
    draftProfile.value = { ...draftProfile.value, avoid: splitList(value) }
  }
})

/** 网友关系下动作描写是死的，切关系时同步锁上 */
function setRelation(value: RelationKind): void {
  draftProfile.value = {
    ...draftProfile.value,
    relation: value,
    noAction: value === 'online-friend' ? true : draftProfile.value.noAction
  }
}

const actionLocked = computed(() => draftProfile.value.relation === 'online-friend')

function patchEntry(index: number, patch: Partial<WorldbookEntry>): void {
  draftEntries.value = draftEntries.value.map((entry, i) => (i === index ? { ...entry, ...patch } : entry))
}

function keysText(index: number): string {
  return draftEntries.value[index]?.keys.join('、') ?? ''
}

function setKeys(index: number, text: string): void {
  patchEntry(index, { keys: splitList(text).slice(0, WORLDBOOK_LIMITS.keys) })
}

function addEntry(): void {
  const used = new Set(draftEntries.value.map((entry) => entry.id))
  let n = draftEntries.value.length + 1
  let id = `custom-${n}`
  while (used.has(id)) {
    n += 1
    id = `custom-${n}`
  }
  draftEntries.value = [
    ...draftEntries.value,
    {
      id,
      name: '新设定',
      keys: [],
      content: '',
      mode: 'selective',
      order: 100 + n,
      enabled: true
    }
  ]
}

function removeEntry(index: number): void {
  draftEntries.value = draftEntries.value.filter((_, i) => i !== index)
}

/** 字段错误是 `entries[2].content` 这种路径，据此把红字贴到那一行 */
function entryError(index: number): string | null {
  const field = state.fieldError.value
  if (!field || !field.startsWith(`entries[${index}]`)) return null
  return state.error.value
}

/** 非 entries 开头的错误（昵称之类） */
const profileError = computed(() => {
  const field = state.fieldError.value
  if (!field || field.startsWith('entries[')) return null
  return state.error.value
})

const generalError = computed(() => (!state.fieldError.value ? state.error.value : null))
</script>

<template>
  <section class="panel" data-testid="roleplay-panel">
    <header class="panel__head">
      <div class="panel__tabs">
        <button
          type="button"
          class="panel__tab"
          :class="{ 'panel__tab--on': tab === 'worldbook' }"
          data-testid="roleplay-tab-worldbook"
          @click="tab = 'worldbook'"
        >
          世界书
        </button>
        <button
          type="button"
          class="panel__tab"
          :class="{ 'panel__tab--on': tab === 'me' }"
          data-testid="roleplay-tab-me"
          @click="tab = 'me'"
        >
          我的设定
        </button>
        <button
          type="button"
          class="panel__tab"
          :class="{ 'panel__tab--on': tab === 'stickers' }"
          data-testid="roleplay-tab-stickers"
          @click="tab = 'stickers'"
        >
          表情包
        </button>
      </div>
      <button type="button" class="panel__close" data-testid="roleplay-close" @click="emit('close')">收起</button>
    </header>

    <p v-if="state.error.value" class="panel__error" data-testid="roleplay-error">{{ state.error.value }}</p>
    <p v-else-if="generalError" class="panel__error">{{ generalError }}</p>
    <p v-if="state.notice.value" class="panel__notice" data-testid="roleplay-notice">{{ state.notice.value }}</p>

    <!-- 一、世界书 -->
    <div v-if="tab === 'worldbook'" class="tab">
      <p class="tab__hint">
        常驻的每次都带；触发的要这句话里出现关键词才带。总共 900 token 的预算，超了整条丢，不截半句。
      </p>
      <div v-for="(entry, index) in draftEntries" :key="entry.id" class="entry" :data-testid="`roleplay-entry-${entry.id}`">
        <div class="entry__row">
          <label class="entry__on">
            <input
              type="checkbox"
              :checked="entry.enabled"
              @change="patchEntry(index, { enabled: ($event.target as HTMLInputElement).checked })"
            />
            启用
          </label>
          <input
            class="entry__name"
            :value="entry.name"
            :maxlength="WORLDBOOK_LIMITS.name"
            placeholder="条目名"
            @input="patchEntry(index, { name: ($event.target as HTMLInputElement).value })"
          />
          <select
            class="entry__mode"
            :value="entry.mode"
            @change="patchEntry(index, { mode: ($event.target as HTMLSelectElement).value as WorldbookEntry['mode'] })"
          >
            <option v-for="option in modeOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
          </select>
          <button type="button" class="entry__del" @click="removeEntry(index)">删</button>
        </div>
        <div class="entry__row">
          <input
            v-if="entry.mode === 'selective'"
            class="entry__keys"
            :value="keysText(index)"
            placeholder="关键词，顿号分隔：里希、立希、鼓"
            @input="setKeys(index, ($event.target as HTMLInputElement).value)"
          />
          <span v-else class="entry__keys entry__keys--off">常驻条目不需要关键词</span>
          <input
            class="entry__order"
            type="number"
            :value="entry.order"
            title="越小越靠前"
            @input="patchEntry(index, { order: Number(($event.target as HTMLInputElement).value) })"
          />
        </div>
        <textarea
          class="entry__content"
          :value="entry.content"
          :maxlength="WORLDBOOK_LIMITS.content"
          rows="3"
          placeholder="写这个条目里的事实，别写「要如何扮演」——那是角色卡的事"
          @input="patchEntry(index, { content: ($event.target as HTMLTextAreaElement).value })"
        />
        <p v-if="entryError(index)" class="entry__error">{{ entryError(index) }}</p>
      </div>

      <div class="tab__actions">
        <button type="button" class="btn" data-testid="roleplay-add-entry" @click="addEntry">加一条</button>
        <button
          type="button"
          class="btn btn--main"
          data-testid="roleplay-save-worldbook"
          :disabled="state.saving.value"
          @click="state.saveWorldbook(draftEntries)"
        >
          保存世界书
        </button>
        <button
          type="button"
          class="btn"
          data-testid="roleplay-reset-worldbook"
          :disabled="state.saving.value"
          @click="state.resetWorldbook()"
        >
          恢复默认背景
        </button>
      </div>
    </div>

    <!-- 二、我的设定 -->
    <div v-else-if="tab === 'me'" class="tab">
      <p class="tab__hint">
        这些是「对面这个人」的设定，会被写进提示词。关系选网友＝你们只隔着屏幕认识，所以她不会描写你的动作和表情。
      </p>
      <div class="field">
        <span class="field__label">她怎么称呼你</span>
        <input
          class="field__input"
          :value="draftProfile.callMe"
          :maxlength="60"
          placeholder="曦"
          @input="draftProfile = { ...draftProfile, callMe: ($event.target as HTMLInputElement).value }"
        />
      </div>
      <div class="field">
        <span class="field__label">你的昵称</span>
        <input
          class="field__input"
          :value="draftProfile.nickname"
          :maxlength="60"
          placeholder="曦曦"
          @input="draftProfile = { ...draftProfile, nickname: ($event.target as HTMLInputElement).value }"
        />
      </div>
      <div class="field">
        <span class="field__label">关系</span>
        <select
          class="field__input"
          :value="draftProfile.relation"
          @change="setRelation(($event.target as HTMLSelectElement).value as RelationKind)"
        >
          <option v-for="option in relationOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
        </select>
      </div>
      <div class="field">
        <span class="field__label">关系补充</span>
        <input
          class="field__input"
          :value="draftProfile.relationNote"
          :maxlength="200"
          placeholder="在聊天软件上认识的网友，聊得来就一直聊着"
          @input="draftProfile = { ...draftProfile, relationNote: ($event.target as HTMLInputElement).value }"
        />
      </div>
      <div class="field">
        <span class="field__label">你是谁</span>
        <textarea
          class="field__input"
          :value="draftProfile.identity"
          :maxlength="600"
          rows="4"
          placeholder="一句话讲清楚自己：在念书、爱听邦、偶尔写代码……"
          @input="draftProfile = { ...draftProfile, identity: ($event.target as HTMLTextAreaElement).value }"
        />
      </div>
      <div class="field">
        <span class="field__label">能聊的话题</span>
        <input
          class="field__input"
          :value="topicsText"
          placeholder="音乐、动画、写代码"
          @input="topicsText = ($event.target as HTMLInputElement).value"
        />
      </div>
      <div class="field">
        <span class="field__label">别主动提</span>
        <input
          class="field__input"
          :value="avoidText"
          placeholder="留学、家里的事"
          @input="avoidText = ($event.target as HTMLInputElement).value"
        />
      </div>
      <div class="field">
        <span class="field__label">你打字的样子</span>
        <input
          class="field__input"
          :value="draftProfile.textStyle"
          :maxlength="200"
          placeholder="短句，基本不打标点"
          @input="draftProfile = { ...draftProfile, textStyle: ($event.target as HTMLInputElement).value }"
        />
      </div>
      <label class="field__check">
        <input
          type="checkbox"
          :checked="draftProfile.noAction"
          :disabled="actionLocked"
          @change="draftProfile = { ...draftProfile, noAction: ($event.target as HTMLInputElement).checked }"
        />
        不写动作描写（只发文字消息）
        <span v-if="actionLocked" class="field__lock">网友关系固定开启</span>
      </label>
      <p v-if="profileError" class="entry__error">{{ profileError }}</p>

      <div class="tab__actions">
        <button
          type="button"
          class="btn btn--main"
          data-testid="roleplay-save-profile"
          :disabled="state.saving.value"
          @click="state.saveProfile(draftProfile)"
        >
          保存设定
        </button>
      </div>
    </div>

    <!-- 三、表情包 -->
    <div v-else class="tab">
      <p class="tab__hint">
        {{ characterName }}能用的是 common 包加上她自己的那一包（她不会发别人的）。现在是纯色块占位，真图有了填 src 就能换。
      </p>
      <div v-for="pack in state.packs.value" :key="pack.slug" class="pack">
        <p class="pack__name">
          {{ pack.name }}
          <span class="pack__slug">{{ pack.slug }}</span>
        </p>
        <div class="pack__grid">
          <div v-for="item in pack.items" :key="item.id" class="pack__item" :data-testid="`roleplay-sticker-${item.id}`">
            <StickerBubble :sticker="item" size="sm" />
            <span class="pack__label">{{ item.label }}</span>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.panel {
  display: flex;
  flex-direction: column;
  gap: var(--myave-space-2);
  padding: var(--myave-space-3);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius);
  background: var(--myave-surface);
  box-shadow: var(--myave-shadow-card);
  max-height: 100%;
  overflow-y: auto;
}

.panel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--myave-space-2);
}

.panel__tabs {
  display: flex;
  gap: var(--myave-space-1);
}

.panel__tab {
  padding: 4px 10px;
  border: 1px solid var(--myave-line);
  border-radius: 999px;
  background: transparent;
  color: var(--myave-text-soft);
  font-size: var(--myave-text-xs);
  cursor: pointer;
}

.panel__tab--on {
  border-color: var(--myave-primary);
  background: var(--myave-surface-2);
  color: var(--myave-text);
}

.panel__close {
  padding: 2px 8px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: transparent;
  color: var(--myave-text-soft);
  font-size: var(--myave-text-xs);
  cursor: pointer;
}

.panel__error {
  margin: 0;
  padding: var(--myave-space-1) var(--myave-space-2);
  border-left: 3px solid var(--myave-danger);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
  font-size: var(--myave-text-xs);
  color: var(--myave-danger);
}

.panel__notice {
  margin: 0;
  font-size: var(--myave-text-xs);
  color: var(--myave-success);
}

.tab {
  display: flex;
  flex-direction: column;
  gap: var(--myave-space-2);
}

.tab__hint {
  margin: 0;
  font-size: var(--myave-text-xs);
  line-height: var(--myave-leading-body);
  color: var(--myave-text-soft);
}

.tab__actions {
  display: flex;
  gap: var(--myave-space-1);
  padding-top: var(--myave-space-1);
}

.entry {
  display: flex;
  flex-direction: column;
  gap: var(--myave-space-1);
  padding: var(--myave-space-2);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
}

.entry__row {
  display: flex;
  align-items: center;
  gap: var(--myave-space-1);
}

.entry__on {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
  white-space: nowrap;
}

.entry__name,
.entry__keys,
.entry__mode,
.entry__order,
.entry__content,
.field__input {
  padding: 4px 8px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-bg);
  color: var(--myave-text);
  font-family: var(--myave-font-body);
  font-size: var(--myave-text-xs);
}

.entry__name {
  flex: 1;
  min-width: 0;
}

.entry__keys {
  flex: 1;
  min-width: 0;
}

.entry__keys--off {
  border-color: transparent;
  color: var(--myave-text-soft);
}

.entry__order {
  width: 64px;
  font-family: var(--myave-font-mono);
}

.entry__content {
  resize: vertical;
  line-height: var(--myave-leading-body);
}

.entry__del {
  padding: 2px 8px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: transparent;
  color: var(--myave-text-soft);
  font-size: var(--myave-text-xs);
  cursor: pointer;
}

.entry__error {
  margin: 0;
  font-size: var(--myave-text-xs);
  color: var(--myave-danger);
}

.field {
  display: flex;
  align-items: flex-start;
  gap: var(--myave-space-2);
}

.field__label {
  width: 84px;
  flex: none;
  padding-top: 4px;
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.field__input {
  flex: 1;
  min-width: 0;
}

textarea.field__input {
  resize: vertical;
  line-height: var(--myave-leading-body);
}

.field__check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--myave-text-xs);
  color: var(--myave-text);
  cursor: pointer;
}

.field__lock {
  color: var(--myave-text-soft);
}

.btn {
  padding: 5px 12px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: transparent;
  color: var(--myave-text);
  font-size: var(--myave-text-xs);
  cursor: pointer;
}

.btn--main {
  border-color: var(--myave-primary);
  background: var(--myave-primary);
  color: var(--myave-primary-fg);
}

.btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.pack__name {
  margin: 0 0 var(--myave-space-1);
  font-family: var(--myave-font-display);
  font-size: var(--myave-text-sm);
  color: var(--myave-text);
}

.pack__slug {
  margin-left: var(--myave-space-1);
  font-family: var(--myave-font-mono);
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.pack__grid {
  display: flex;
  flex-wrap: wrap;
  gap: var(--myave-space-1);
}

.pack__item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
}

.pack__label {
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}
</style>
