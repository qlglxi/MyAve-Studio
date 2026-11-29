<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useCharacters } from '@renderer/composables/useCharacters'
import CharacterWizard from './CharacterWizard.vue'
import { LIMITS } from '@shared/characters'
import type { CharacterRecord } from '@shared/characters'
import { characterAvatar } from '@renderer/assets/characters'

/**
 * 角色管理面板（P4-T04 自建表单 + P4-T06 导入导出）
 *
 * 七项字段：名称、头像、人设、语气（温度）、开场白、示例对话、（附）罗马音 / 乐队 / 主题色。
 * **头像按主人的指示留空** —— 这里只显示一行占位说明，不给上传入口，也不放任何图。
 *
 * 校验在主进程做（数据层是唯一真相），这里只负责把错误**贴到对应字段下面**。
 */

const state = useCharacters()
const showList = ref(false)

/** 角色制造站（P4-T05）：向导是一个覆盖层，不挤占本来的表单 */
const showWizard = ref(false)

function onWizardDone(): void {
  showWizard.value = false
  void state.load()
}

onMounted(() => {
  if (state.list.value.length === 0) void state.load()
})

/** 表单草稿：编辑时从 state.editing 拷一份，输入不直接改源对象 */
const form = ref<CharacterRecord | null>(null)

function syncForm(): void {
  const source = state.editing.value
  form.value = source === null ? null : { ...source }
}

/** 编辑 / 新建时把表单拉起来 */
function startNew(): void {
  state.startNew()
  syncForm()
}

async function startEdit(id: number): Promise<void> {
  await state.edit(id)
  syncForm()
}

function cancel(): void {
  state.cancelEdit()
  form.value = null
}

/** 一个字段的报错（没有就是空串） */
function fieldError(name: string): string {
  return state.fieldErrors.value[name] ?? ''
}

const isNew = computed(() => form.value !== null && (form.value.id === 0 || form.value.id === undefined))

/** 素材库里这个 slug 有没有头像图（有就显示出来，没有才留占位说明） */
const avatarUrl = computed<string | null>(() => characterAvatar(form.value?.slug ?? null))

async function save(): Promise<void> {
  const draft = form.value
  if (!draft) return
  const payload = {
    id: isNew.value ? undefined : draft.id,
    slug: draft.slug,
    name: draft.name,
    nameEn: draft.nameEn,
    band: draft.band,
    color: draft.color,
    persona: draft.persona,
    greeting: draft.greeting,
    exampleDialogue: draft.exampleDialogue,
    temperature: draft.temperature
  }
  const ok = await state.save(payload)
  if (ok) form.value = null
}

/** 删除二次确认 */
const pendingDelete = ref<number | null>(null)

async function confirmDelete(id: number): Promise<void> {
  pendingDelete.value = null
  await state.remove(id)
}

/** 温度：滑条 + 数字（0~2，两位小数） */
function onTemperature(event: Event): void {
  if (!form.value) return
  const value = Number((event.target as HTMLInputElement).value)
  form.value = { ...form.value, temperature: Math.round(value * 100) / 100 }
}
</script>

<template>
  <section class="ce" data-testid="character-editor" data-characters>
    <header class="ce__head">
      <h2 class="ce__title">角色管理</h2>
      <div class="ce__tools">
        <button type="button" class="ce__btn ce__btn--primary" data-testid="character-new" @click="startNew">
          新建角色
        </button>
        <button type="button" class="ce__btn" data-testid="character-wizard-open" @click="showWizard = true">
          角色制造站（向导）
        </button>
        <button type="button" class="ce__btn" :disabled="state.busy.value" data-testid="character-import" @click="state.importCards()">
          导入角色卡…
        </button>
        <button type="button" class="ce__btn" :disabled="state.busy.value" data-testid="character-export" @click="state.exportCards()">
          导出全部…
        </button>
        <button type="button" class="ce__btn" @click="showList = !showList">
          {{ showList ? '收起列表' : `角色列表（${state.list.value.length}）` }}
        </button>
      </div>
    </header>

    <!-- 角色制造站（P4-T05）：覆盖层，七步向导；AI 结果只进表单，保存才落库 -->
    <div v-if="showWizard" class="ce__modal">
      <CharacterWizard @done="onWizardDone" @cancel="showWizard = false" />
    </div>

    <p v-if="state.error.value" class="ce__error" role="alert" data-testid="character-error">{{ state.error.value }}</p>
    <p v-if="state.notice.value" class="ce__notice" data-testid="character-notice">{{ state.notice.value }}</p>

    <!-- 导入报告：每张卡的失败原因都带字段名 -->
    <div v-if="state.importReport.value" class="ce__report" data-testid="character-import-report">
      <p class="ce__report-line">
        新增 {{ state.importReport.value.inserted }} 张，更新 {{ state.importReport.value.updated }} 张，
        没通过 {{ state.importReport.value.failed.length }} 张；保留了 {{ state.importReport.value.extraFieldCount }} 个不认识的字段（导出时会带回去）。
      </p>
      <ul v-if="state.importReport.value.failed.length > 0" class="ce__failed">
        <li v-for="(item, index) in state.importReport.value.failed" :key="index">
          「{{ item.name }}」· 字段 {{ item.field }}：{{ item.error }}
        </li>
      </ul>
    </div>

    <!-- 列表 -->
    <ul v-if="showList" class="ce__list" data-testid="character-list">
      <li v-for="row in state.list.value" :key="row.id" class="ce__row">
        <span class="ce__row-name">
          {{ row.name }}
          <span v-if="row.isDefault" class="ce__tag">内置</span>
        </span>
        <span class="ce__row-meta">{{ row.slug }} · 温度 {{ row.temperature }}</span>
        <button type="button" class="ce__mini" @click="startEdit(row.id)">改</button>
        <button type="button" class="ce__mini" :disabled="row.isDefault" @click="state.exportCards([row.id])">
          导出这张
        </button>
        <button
          v-if="!row.isDefault && pendingDelete !== row.id"
          type="button"
          class="ce__mini ce__mini--danger"
          @click="pendingDelete = row.id"
        >
          删
        </button>
        <button
          v-else-if="!row.isDefault"
          type="button"
          class="ce__mini ce__mini--danger"
          @click="confirmDelete(row.id)"
        >
          真删？
        </button>
      </li>
    </ul>

    <!-- 表单 -->
    <form v-if="form" class="ce__form" data-testid="character-form" @submit.prevent="save">
      <p class="ce__form-title">{{ isNew ? '新建角色' : `编辑「${form.name}」` }}</p>

      <label class="ce__field">
        <span class="ce__label">角色名（必填）</span>
        <input v-model="form.name" class="ce__input" :maxlength="LIMITS.name" data-testid="character-name" />
        <span v-if="fieldError('name')" class="ce__field-error" data-testid="character-error-name">{{ fieldError('name') }}</span>
      </label>

      <label class="ce__field">
        <span class="ce__label">slug（英文 id，新建时填；只能小写字母/数字/连字符）</span>
        <input v-model="form.slug" class="ce__input" :maxlength="LIMITS.slug" :disabled="!isNew" data-testid="character-slug" />
        <span v-if="fieldError('slug')" class="ce__field-error" data-testid="character-error-slug">{{ fieldError('slug') }}</span>
      </label>

      <label class="ce__field">
        <span class="ce__label">罗马音（可选）</span>
        <input v-model="form.nameEn" class="ce__input" :maxlength="LIMITS.nameEn" />
      </label>

      <div class="ce__field">
        <span class="ce__label">头像</span>
        <div v-if="avatarUrl" class="ce__avatar" data-testid="character-avatar-image">
          <img class="ce__avatar-img" :src="avatarUrl" :alt="form?.name ?? ''" />
          <span class="ce__hint">素材库里的 <code>assets/characters/{{ form?.slug }}.png</code>（512×512）</span>
        </div>
        <p v-else class="ce__placeholder" data-testid="character-avatar-empty">
          头像位先留空（这个人还没有出图）。这里不放占位图，也不给上传入口。
        </p>
      </div>

      <label class="ce__field">
        <span class="ce__label">人设（必填，会作为聊天的系统提示词）</span>
        <textarea v-model="form.persona" class="ce__textarea" rows="6" :maxlength="LIMITS.persona" data-testid="character-persona" />
        <span class="ce__hint">已写 {{ form.persona.length }} / {{ LIMITS.persona }} 字</span>
        <span v-if="fieldError('persona')" class="ce__field-error" data-testid="character-error-persona">{{ fieldError('persona') }}</span>
      </label>

      <label class="ce__field">
        <span class="ce__label">开场白（可选）</span>
        <textarea v-model="form.greeting" class="ce__textarea" rows="2" :maxlength="LIMITS.greeting" />
        <span v-if="fieldError('greeting')" class="ce__field-error">{{ fieldError('greeting') }}</span>
      </label>

      <label class="ce__field">
        <span class="ce__label">示例对话（可选，存成文本即可）</span>
        <textarea v-model="form.exampleDialogue" class="ce__textarea" rows="3" :maxlength="LIMITS.exampleDialogue" />
        <span v-if="fieldError('exampleDialogue')" class="ce__field-error">{{ fieldError('exampleDialogue') }}</span>
      </label>

      <label class="ce__field">
        <span class="ce__label">语气（温度 {{ form.temperature }}；越低越稳，越高越放）</span>
        <input
          class="ce__range"
          type="range"
          min="0"
          max="2"
          step="0.05"
          :value="form.temperature"
          data-testid="character-temperature"
          @input="onTemperature"
        />
        <span v-if="fieldError('temperature')" class="ce__field-error">{{ fieldError('temperature') }}</span>
      </label>

      <div class="ce__field ce__field--row">
        <label class="ce__field">
          <span class="ce__label">所属乐队（可选）</span>
          <select v-model="form.band" class="ce__input">
            <option :value="null">不分季</option>
            <option value="mygo">MyGO!!!!!</option>
            <option value="avemujica">Ave Mujica</option>
          </select>
          <span v-if="fieldError('band')" class="ce__field-error">{{ fieldError('band') }}</span>
        </label>
        <label class="ce__field">
          <span class="ce__label">主题色（可选，#RRGGBB）</span>
          <input v-model="form.color" class="ce__input" placeholder="#FF8899" />
          <span v-if="fieldError('color')" class="ce__field-error">{{ fieldError('color') }}</span>
        </label>
      </div>

      <div class="ce__actions">
        <button type="submit" class="ce__btn ce__btn--primary" :disabled="state.busy.value" data-testid="character-save">
          保存
        </button>
        <button type="button" class="ce__btn" @click="cancel">取消</button>
      </div>
    </form>
  </section>
</template>

<style scoped>
/* 向导覆盖层：盖住整页但不是弹窗 —— 主人在上面慢慢写，下面那套表单原样留着 */
.ce__modal {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: flex;
  justify-content: center;
  padding: var(--myave-space-6);
  overflow: auto;
  background: color-mix(in srgb, var(--myave-bg) 82%, transparent);
}

.ce__modal > * {
  width: min(760px, 100%);
  align-self: flex-start;
}

.ce {
  margin-bottom: var(--myave-space-3);
  padding: var(--myave-space-3);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius);
  background: var(--myave-surface);
  box-shadow: var(--myave-shadow-card);
}

.ce__head {
  display: flex;
  flex-wrap: wrap;
  gap: var(--myave-space-2);
  align-items: center;
  justify-content: space-between;
}

.ce__title {
  margin: 0;
  font-family: var(--myave-font-display);
  font-size: var(--myave-text-base);
  color: var(--myave-text);
}

.ce__tools {
  display: flex;
  flex-wrap: wrap;
  gap: var(--myave-space-1);
}

.ce__btn {
  padding: 4px 10px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
  color: var(--myave-text);
  font-size: var(--myave-text-xs);
  cursor: pointer;
}

.ce__btn--primary {
  border-color: var(--myave-primary);
  background: var(--myave-primary);
  color: var(--myave-primary-fg);
}

.ce__error {
  margin: var(--myave-space-2) 0 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-danger);
}

.ce__notice {
  margin: var(--myave-space-2) 0 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-success);
}

.ce__report {
  margin-top: var(--myave-space-2);
  padding: var(--myave-space-2);
  border-left: 3px solid var(--myave-primary);
  background: var(--myave-surface-2);
  font-size: var(--myave-text-xs);
  color: var(--myave-text);
}

.ce__report-line {
  margin: 0;
}

.ce__failed {
  margin: var(--myave-space-1) 0 0;
  padding-left: 18px;
  color: var(--myave-danger);
}

.ce__list {
  margin: var(--myave-space-2) 0 0;
  padding: 0;
  list-style: none;
}

.ce__row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--myave-space-1);
  align-items: baseline;
  padding: 3px 0;
  border-bottom: 1px solid var(--myave-line);
  font-size: var(--myave-text-sm);
}

.ce__row-name {
  flex: 1;
  color: var(--myave-text);
}

.ce__tag {
  margin-left: var(--myave-space-1);
  padding: 0 5px;
  border: 1px solid var(--myave-line);
  border-radius: 999px;
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.ce__row-meta {
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.ce__mini {
  padding: 1px 7px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: transparent;
  color: var(--myave-primary);
  font-size: var(--myave-text-xs);
  cursor: pointer;
}

.ce__mini--danger {
  color: var(--myave-danger);
  border-color: var(--myave-danger);
}

.ce__mini:disabled {
  opacity: 0.45;
  cursor: default;
}

.ce__form {
  display: grid;
  gap: var(--myave-space-2);
  margin-top: var(--myave-space-3);
  padding-top: var(--myave-space-2);
  border-top: 1px solid var(--myave-line);
}

.ce__form-title {
  margin: 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-text-soft);
}

.ce__field {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ce__field--row {
  flex-direction: row;
  gap: var(--myave-space-3);
}

.ce__label {
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.ce__input,
.ce__textarea {
  padding: 5px 8px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-bg);
  color: var(--myave-text);
  font-family: var(--myave-font-body);
  font-size: var(--myave-text-sm);
}

.ce__range {
  width: 220px;
}

.ce__hint {
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.ce__field-error {
  font-size: var(--myave-text-xs);
  color: var(--myave-danger);
}

.ce__placeholder {
  margin: 0;
  padding: 6px 8px;
  border: 1px dashed var(--myave-line);
  border-radius: var(--myave-radius-sm);
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

/* 有素材图时显示真头像（正方形，圆角），旁边留一行来源说明 */
.ce__avatar {
  display: flex;
  align-items: center;
  gap: var(--myave-space-2);
}

.ce__avatar-img {
  width: 64px;
  height: 64px;
  border-radius: var(--myave-radius-sm);
  object-fit: cover;
  object-position: center 22%;
  border: 1px solid var(--myave-line);
}

.ce__actions {
  display: flex;
  gap: var(--myave-space-2);
}</style>
