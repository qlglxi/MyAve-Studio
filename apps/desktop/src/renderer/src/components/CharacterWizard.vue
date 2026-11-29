<script setup lang="ts">
import { computed, ref } from 'vue'
import { useCharacters } from '@renderer/composables/useCharacters'
import { LIMITS, clampTemperature, suggestSlug } from '@shared/characters'
import {
  INSPIRATIONS,
  WIZARD_STEPS,
  canLeaveStep,
  draftToPersona,
  emptyDraft,
  nextStepIndex,
  prevStepIndex
} from '@shared/character-wizard'
import type { AiDraftField, WizardDraft, WizardStepKey } from '@shared/character-wizard'

/**
 * 角色制造站（P4-T05）—— 七步向导
 *
 * 三条明确的行为：
 *   1. AI 辅助的结果**只进表单**，改完点「保存角色」才落库（任务书禁止直接入库）；
 *   2. 没配接口时 AI 按钮置灰并给引导，**向导其余六步照常可用**（禁止整页不可用）；
 *   3. 头像这一步不提供上传入口 —— 立绘/头像由主人统一出图（2026-10-13 指示）。
 */

const emit = defineEmits<{ (e: 'done'): void; (e: 'cancel'): void }>()

const state = useCharacters()
const step = ref(0)
const draft = ref<WizardDraft>(emptyDraft())
const stepError = ref<string | null>(null)
const aiBusy = ref<AiDraftField | null>(null)
const aiNotice = ref<string | null>(null)
/** 接口没配好时 AI 按钮置灰；一旦试过一次失败就按真实结论记下来 */
const aiConfigured = ref(true)

const current = computed(() => WIZARD_STEPS[step.value])
const isLast = computed(() => step.value >= WIZARD_STEPS.length - 1)

/** 哪些步骤能点「AI 帮我写」「随机灵感」 */
const AI_FIELDS: readonly AiDraftField[] = ['persona', 'tone', 'greeting', 'exampleDialogue']

function aiField(): AiDraftField | null {
  const key: WizardStepKey = current.value.key
  return (AI_FIELDS as readonly string[]).includes(key) ? (key as AiDraftField) : null
}

function goNext(): void {
  const check = canLeaveStep(step.value, draft.value)
  if (!check.ok) {
    stepError.value = check.reason
    return
  }
  stepError.value = null
  aiNotice.value = null
  step.value = nextStepIndex(step.value)
}

function goPrev(): void {
  stepError.value = null
  aiNotice.value = null
  step.value = prevStepIndex(step.value)
}

/** 随机灵感：填进当前字段（已有内容就接在后面，不覆盖） */
function randomInspiration(): void {
  const field = aiField()
  if (field === null) return
  const pool = INSPIRATIONS[field]
  const pick = pool[Math.floor(Math.random() * pool.length)]
  const existing = draft.value[field].trim()
  draft.value = { ...draft.value, [field]: existing === '' ? pick : `${existing}\n${pick}` }
  aiNotice.value = null
}

/** AI 辅助：结果进表单，主人可改 */
async function aiDraft(): Promise<void> {
  const field = aiField()
  if (field === null || aiBusy.value !== null) return
  if (!window.myave) {
    aiNotice.value = '应用接口没准备好（preload 未加载）'
    return
  }
  aiBusy.value = field
  aiNotice.value = null
  try {
    const result = await window.myave.characterAiDraft({
      field,
      name: draft.value.name,
      current: draft.value[field].trim()
    })
    if (result.ok) {
      const existing = draft.value[field].trim()
      draft.value = { ...draft.value, [field]: existing === '' ? result.text : `${existing}\n${result.text}` }
      aiNotice.value = '写好了，已经填进上面的文本框 —— 可以随便改，不喜欢就再点一次。'
    } else {
      aiConfigured.value = result.configured
      aiNotice.value = result.error
    }
  } catch (err: unknown) {
    aiNotice.value = err instanceof Error ? err.message : String(err)
  } finally {
    aiBusy.value = null
  }
}

/** 温度滑条 */
function onTemperature(event: Event): void {
  const value = Number((event.target as HTMLInputElement).value)
  draft.value = { ...draft.value, temperature: clampTemperature(value) }
}

/** 字段 → 步骤（保存失败时把红字贴回对应那一步） */
const FIELD_STEP: Record<string, WizardStepKey> = {
  name: 'name',
  persona: 'persona',
  greeting: 'greeting',
  exampleDialogue: 'exampleDialogue',
  temperature: 'temperature'
}

async function save(): Promise<void> {
  stepError.value = null
  // 必填的两步都过一遍（用户可能靠"上一步"跳回来了）
  for (let index = 0; index < WIZARD_STEPS.length; index += 1) {
    const check = canLeaveStep(index, draft.value)
    if (!check.ok) {
      step.value = index
      stepError.value = check.reason
      return
    }
  }

  const taken = state.list.value.map((item) => item.slug)
  const greeting = draft.value.greeting.trim()
  const example = draft.value.exampleDialogue.trim()
  const payload = {
    slug: suggestSlug(draft.value.name, taken),
    name: draft.value.name.trim(),
    nameEn: null,
    band: null,
    color: null,
    persona: draftToPersona(draft.value),
    greeting: greeting === '' ? null : greeting,
    exampleDialogue: example === '' ? null : example,
    temperature: clampTemperature(draft.value.temperature)
  }

  const ok = await state.save(payload)
  if (ok) {
    emit('done')
    return
  }
  const firstField = Object.keys(state.fieldErrors.value)[0]
  if (firstField) {
    const key = FIELD_STEP[firstField]
    if (key) step.value = WIZARD_STEPS.findIndex((item) => item.key === key)
    stepError.value = state.fieldErrors.value[firstField]
  } else {
    stepError.value = state.error.value ?? '没保存成，原因不明'
  }
}

function reset(): void {
  step.value = 0
  draft.value = emptyDraft()
  stepError.value = null
  aiNotice.value = null
}
</script>

<template>
  <section class="wz" data-testid="character-wizard">
    <header class="wz__head">
      <div>
        <h2 class="wz__title">角色制造站</h2>
        <p class="wz__progress" data-testid="wizard-progress">
          第 {{ step + 1 }} / {{ WIZARD_STEPS.length }} 步 · {{ current.title }}
        </p>
      </div>
      <div class="wz__steps">
        <span
          v-for="(item, index) in WIZARD_STEPS"
          :key="item.key"
          class="wz__dot"
          :class="{ 'wz__dot--on': index === step, 'wz__dot--done': index < step }"
          :title="item.title"
        >
          {{ index + 1 }}
        </span>
      </div>
    </header>

    <p class="wz__hint">{{ current.hint }}</p>
    <p v-if="stepError" class="wz__error" role="alert" data-testid="wizard-error">{{ stepError }}</p>
    <p v-if="aiNotice" class="wz__notice" data-testid="wizard-ai-notice">{{ aiNotice }}</p>

    <!-- 第 1 步：名字 -->
    <div v-if="current.key === 'name'" class="wz__field">
      <label class="wz__label" for="wizard-name">名字</label>
      <input
        id="wizard-name"
        v-model="draft.name"
        class="wz__input"
        type="text"
        :maxlength="LIMITS.name"
        placeholder="比如：小春 / 阿岚"
        data-testid="wizard-name"
      />
      <p class="wz__count">{{ draft.name.length }} / {{ LIMITS.name }}</p>
    </div>

    <!-- 第 2 步：头像（留空） -->
    <div v-else-if="current.key === 'avatar'" class="wz__field">
      <div class="wz__slot" data-testid="wizard-avatar">
        <p>头像位留空</p>
        <p class="wz__hint">立绘与头像由主人统一出图；出好后放进 <code>apps/desktop/assets/pet/</code> 即可，这里不需要填任何东西。</p>
      </div>
    </div>

    <!-- 第 3 步：人设 -->
    <div v-else-if="current.key === 'persona'" class="wz__field">
      <label class="wz__label" for="wizard-persona">人设</label>
      <textarea
        id="wizard-persona"
        v-model="draft.persona"
        class="wz__textarea"
        rows="8"
        :maxlength="LIMITS.persona"
        placeholder="她是谁、什么脾气、在意什么、说话有什么习惯……"
        data-testid="wizard-persona"
      />
      <p class="wz__count">{{ draft.persona.length }} / {{ LIMITS.persona }}</p>
    </div>

    <!-- 第 4 步：语气 -->
    <div v-else-if="current.key === 'tone'" class="wz__field">
      <label class="wz__label" for="wizard-tone">语气 / 说话风格</label>
      <textarea
        id="wizard-tone"
        v-model="draft.tone"
        class="wz__textarea"
        rows="4"
        placeholder="比如：句尾爱拖长音；紧张时结巴；对熟人会用昵称"
        data-testid="wizard-tone"
      />
      <p class="wz__hint">保存时会拼进人设末尾的「说话风格：…」，不单独占一个数据库字段。</p>
    </div>

    <!-- 第 5 步：开场白 -->
    <div v-else-if="current.key === 'greeting'" class="wz__field">
      <label class="wz__label" for="wizard-greeting">开场白</label>
      <textarea
        id="wizard-greeting"
        v-model="draft.greeting"
        class="wz__textarea"
        rows="3"
        :maxlength="LIMITS.greeting"
        placeholder="新建会话时她说的第一句话"
        data-testid="wizard-greeting"
      />
      <p class="wz__count">{{ draft.greeting.length }} / {{ LIMITS.greeting }}</p>
    </div>

    <!-- 第 6 步：示例对话 -->
    <div v-else-if="current.key === 'exampleDialogue'" class="wz__field">
      <label class="wz__label" for="wizard-example">示例对话</label>
      <textarea
        id="wizard-example"
        v-model="draft.exampleDialogue"
        class="wz__textarea"
        rows="7"
        :maxlength="LIMITS.exampleDialogue"
        placeholder="角色：……&#10;主人：……"
        data-testid="wizard-example"
      />
      <p class="wz__count">{{ draft.exampleDialogue.length }} / {{ LIMITS.exampleDialogue }}</p>
    </div>

    <!-- 第 7 步：温度 -->
    <div v-else class="wz__field">
      <label class="wz__label" for="wizard-temperature">温度：{{ draft.temperature.toFixed(2) }}</label>
      <input
        id="wizard-temperature"
        class="wz__range"
        type="range"
        min="0"
        max="2"
        step="0.05"
        :value="draft.temperature"
        data-testid="wizard-temperature"
        @input="onTemperature"
      />
      <p class="wz__hint">0 = 每次都一样；2 = 很飘。0.7~1.0 通常最舒服。</p>
    </div>

    <!-- 灵感 / AI 辅助（只在有内容可写的四步出现） -->
    <div v-if="aiField() !== null" class="wz__tools">
      <button type="button" class="wz__btn" data-testid="wizard-inspiration" @click="randomInspiration">
        随机灵感
      </button>
      <button
        type="button"
        class="wz__btn"
        :disabled="!aiConfigured || aiBusy !== null"
        data-testid="wizard-ai"
        @click="aiDraft"
      >
        {{ aiBusy === aiField() ? '正在写…' : 'AI 帮我写' }}
      </button>
      <span v-if="!aiConfigured" class="wz__hint" data-testid="wizard-ai-disabled">
        接口还没配好 —— 去「设置中心」配一份就能用；现在可以先用「随机灵感」。
      </span>
    </div>

    <div class="wz__actions">
      <button type="button" class="wz__btn" :disabled="step === 0" data-testid="wizard-prev" @click="goPrev">
        上一步
      </button>
      <button v-if="!isLast" type="button" class="wz__btn wz__btn--primary" data-testid="wizard-next" @click="goNext">
        下一步
      </button>
      <button
        v-else
        type="button"
        class="wz__btn wz__btn--primary"
        :disabled="state.busy.value"
        data-testid="wizard-save"
        @click="save"
      >
        {{ state.busy.value ? '保存中…' : '保存角色' }}
      </button>
      <button type="button" class="wz__btn" :disabled="state.busy.value" data-testid="wizard-reset" @click="reset">
        清空重来
      </button>
      <button type="button" class="wz__btn" data-testid="wizard-cancel" @click="emit('cancel')">退出向导</button>
    </div>

    <p v-if="state.error.value" class="wz__error">{{ state.error.value }}</p>
  </section>
</template>

<style scoped>
.wz {
  padding: var(--myave-space-4);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius);
  background: var(--myave-surface);
}

.wz__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--myave-space-3);
}

.wz__title {
  margin: 0;
  font-family: var(--myave-font-display);
  font-size: var(--myave-text-lg);
  color: var(--myave-text);
}

.wz__progress {
  margin: 2px 0 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-text-soft);
}

.wz__steps {
  display: flex;
  gap: 4px;
}

.wz__dot {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 1px solid var(--myave-line);
  border-radius: 999px;
  font-family: var(--myave-font-mono);
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.wz__dot--done {
  border-color: var(--myave-primary);
  color: var(--myave-primary);
}

.wz__dot--on {
  border-color: var(--myave-primary);
  background: var(--myave-primary);
  color: var(--myave-primary-fg);
}

.wz__hint {
  margin: var(--myave-space-2) 0 0;
  font-size: var(--myave-text-sm);
  line-height: var(--myave-leading-body);
  color: var(--myave-text-soft);
}

.wz__field {
  margin-top: var(--myave-space-3);
}

.wz__label {
  display: block;
  margin-bottom: var(--myave-space-1);
  font-size: var(--myave-text-sm);
  color: var(--myave-text);
}

.wz__input,
.wz__textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
  color: var(--myave-text);
  font-family: var(--myave-font-body);
  font-size: var(--myave-text-sm);
  line-height: var(--myave-leading-body);
}

.wz__count {
  margin: 4px 0 0;
  font-family: var(--myave-font-mono);
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
  text-align: right;
}

.wz__slot {
  padding: var(--myave-space-4);
  border: 1px dashed var(--myave-line);
  border-radius: var(--myave-radius-sm);
  text-align: center;
  color: var(--myave-text-soft);
  font-size: var(--myave-text-sm);
}

.wz__range {
  width: 100%;
  margin-top: var(--myave-space-2);
}

.wz__tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--myave-space-2);
  margin-top: var(--myave-space-3);
}

.wz__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--myave-space-2);
  margin-top: var(--myave-space-4);
  padding-top: var(--myave-space-3);
  border-top: 1px solid var(--myave-line);
}

.wz__btn {
  padding: 6px 14px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
  color: var(--myave-text);
  font-size: var(--myave-text-sm);
  cursor: pointer;
}

.wz__btn--primary {
  border-color: var(--myave-primary);
  background: var(--myave-primary);
  color: var(--myave-primary-fg);
}

.wz__btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.wz__error {
  margin: var(--myave-space-2) 0 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-danger);
}

.wz__notice {
  margin: var(--myave-space-2) 0 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-success);
}
</style>
