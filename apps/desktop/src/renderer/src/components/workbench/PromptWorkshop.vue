<script setup lang="ts">
/**
 * 提示词工坊（内嵌在「AI 工作台」里，P5-T04）
 *
 * 规格来源：`comfy-workbench/docs/prompt-workshop-spec.md` §5 的三栏界面。
 * 三栏：轴 tab / chip 流 / 已选与预览。中间一栏点选，右边一栏**实时**跟着变。
 *
 * 本组件只做界面与状态，算的部分全在 `@shared/prompt-workshop` 的 `compose()` 里 ——
 * 那个是纯函数、有快照测试；这里如果也掺一份拼词逻辑，两边迟早会不一致。
 *
 * 几个刻意的决定：
 *   · 选中态**不只靠颜色**：加 ✓ 和加粗描边，色觉障碍也能分辨；
 *   · 权重默认 1.0 时界面上不出现数字（新手看见 `(term:1.1)` 会慌）；
 *   · 互斥 / 超长只提醒，不替用户删 —— 删哪个是人的决定；
 *   · 所有提示词框都是只读 textarea：能选中、能滚、不会被误改。
 */
import { computed, ref } from 'vue'
import {
  COMPOSE_DEFAULTS,
  PROMPT_AXES,
  PROMPT_AXIS_TEXT,
  SOFT_TOKEN_HINT_CHARS,
  RECIPE_SCHEMA,
  compose,
  describeWarning,
  exportRecipe,
  importRecipe,
  searchTerms
} from '@shared/prompt-workshop'
import type { PromptAxis, PromptRecipe, PromptTerm, SelectionItem } from '@shared/prompt-workshop'
import { PROMPT_LIBRARY, axisCounts } from '@shared/prompt-library'

const props = defineProps<{
  /** ComfyUI 就绪才能"送进出图"；没就绪时按钮禁用并说明原因 */
  canApply: boolean
  /** 已选工作流的文件名（没有就提示先选） */
  workflowName: string | null
}>()

const emit = defineEmits<{
  (event: 'apply', payload: { positive: string; negative: string }): void
}>()

type Mode = 'positive' | 'negative'

const mode = ref<Mode>('positive')
const axis = ref<PromptAxis>('subject')
const query = ref('')

/** 正向 / 负向各存一份点选；两边词条可以不同 */
const positives = ref<SelectionItem[]>([])
const negatives = ref<SelectionItem[]>([])
const freeText = ref('')
const negativeFreeText = ref('')

const recipeName = ref('')
const notice = ref<string | null>(null)
const noticeTone = ref<'ok' | 'warn'>('ok')

const counts = computed(() => axisCounts(PROMPT_LIBRARY, mode.value === 'positive' ? 'positive' : 'negative'))

const activeList = computed(() => (mode.value === 'positive' ? positives.value : negatives.value))

/** 当前轴下要显示的词条：负向模式放开 negativeOnly，正向模式隐藏它们 */
const visibleTerms = computed<PromptTerm[]>(() => {
  const pool = PROMPT_LIBRARY.terms.filter((term) => (mode.value === 'positive' ? !term.negativeOnly : true))
  const inAxis = pool.filter((term) => term.axis === axis.value)
  return searchTerms(inAxis, query.value)
})

/** 搜索时跨轴命中多少（让人知道"在别的轴里有"，不然会以为词库没有） */
const crossAxisHits = computed<number>(() => {
  const keyword = query.value.trim()
  if (keyword === '') return 0
  const pool = PROMPT_LIBRARY.terms.filter((term) => (mode.value === 'positive' ? !term.negativeOnly : true))
  return searchTerms(pool, keyword).filter((term) => term.axis !== axis.value).length
})

const composed = computed(() =>
  compose(
    {
      selection: positives.value,
      negative: negatives.value,
      freeText: freeText.value,
      negativeFreeText: negativeFreeText.value
    },
    PROMPT_LIBRARY
  )
)

const warningLines = computed(() => composed.value.warnings.map((warning) => describeWarning(warning, PROMPT_LIBRARY)))

const positiveLength = computed(() => composed.value.positive.length)
const tooLongHint = computed(() => positiveLength.value > SOFT_TOKEN_HINT_CHARS)

/** 已选按轴分组（界面上要看得见"我现在选了哪几轴"） */
const selectedGroups = computed(() => {
  const list = activeList.value
  return PROMPT_AXES.map((item) => ({
    axis: item,
    title: PROMPT_AXIS_TEXT[item].title,
    terms: list
      .filter((row) => row.axis === item)
      .map((row) => PROMPT_LIBRARY.terms.find((term) => term.id === row.termId))
      .filter((term): term is PromptTerm => Boolean(term))
  })).filter((group) => group.terms.length > 0)
})

function isSelected(termId: string): boolean {
  return activeList.value.some((row) => row.termId === termId)
}

function toggle(term: PromptTerm): void {
  const list = mode.value === 'positive' ? positives : negatives
  const index = list.value.findIndex((row) => row.termId === term.id)
  if (index >= 0) {
    list.value.splice(index, 1)
    return
  }
  list.value.push({ termId: term.id, axis: term.axis })
}

function remove(termId: string): void {
  const list = mode.value === 'positive' ? positives : negatives
  const index = list.value.findIndex((row) => row.termId === termId)
  if (index >= 0) list.value.splice(index, 1)
}

function clearMode(): void {
  if (mode.value === 'positive') {
    positives.value = []
    freeText.value = ''
  } else {
    negatives.value = []
    negativeFreeText.value = ''
  }
}

function switchMode(next: Mode): void {
  mode.value = next
  notice.value = null
}

/** Esc 清搜索（规格书 §5.2 的键盘要求之一） */
function onSearchKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    query.value = ''
    event.stopPropagation()
  }
}

function say(text: string, tone: 'ok' | 'warn' = 'ok'): void {
  notice.value = text
  noticeTone.value = tone
}

async function copy(text: string, label: string): Promise<void> {
  if (text.trim() === '') {
    say(`${label}是空的，没什么可复制`, 'warn')
    return
  }
  try {
    await navigator.clipboard.writeText(text)
    say(`已复制${label}`, 'ok')
  } catch {
    say('复制没成功（系统可能不允许），可以手动选中文本框复制', 'warn')
  }
}

/** 导出一张配方卡（单文件 JSON，能发给别人） */
function exportCard(): void {
  const recipe: PromptRecipe = {
    schema: RECIPE_SCHEMA,
    id: `r_${Date.now().toString(36)}`,
    name: recipeName.value.trim() || '未命名配方',
    selection: positives.value,
    freeText: freeText.value,
    negative: negatives.value,
    negativeFreeText: negativeFreeText.value,
    createdAt: new Date().toISOString(),
    stats: { uses: 0, liked: false }
  }
  const blob = new Blob([exportRecipe(recipe)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${recipe.name}.recipe.json`
  document.body.appendChild(link)
  link.click()
  link.remove()
  // 释放要在点击之后：立刻 revoke 会让部分浏览器拿到空文件
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  say('配方卡已导出', 'ok')
}

/** 读一张配方卡 */
async function onPickRecipe(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    const text = await file.text()
    const recipe = importRecipe(text)
    positives.value = recipe.selection
    negatives.value = recipe.negative
    freeText.value = recipe.freeText
    negativeFreeText.value = recipe.negativeFreeText
    recipeName.value = recipe.name
    say(`已读入「${recipe.name}」`, 'ok')
  } catch (err: unknown) {
    say(err instanceof Error ? err.message : '这张配方卡读不了', 'warn')
  }
}

function applyToGraph(): void {
  if (!props.canApply) {
    say('ComfyUI 还没就绪，等它跑起来再送', 'warn')
    return
  }
  if (composed.value.positive.trim() === '') {
    say('正向提示词还是空的，先点几个词', 'warn')
    return
  }
  emit('apply', {
    positive: composed.value.positive,
    negative: composed.value.negative
  })
  say(
    props.workflowName
      ? `已准备好，下次提交「${props.workflowName}」时会写进提示词节点`
      : '已准备好；不过还没选工作流，选好后再提交',
    'ok'
  )
}

/** 显示用的英文对照（"黄金时刻 → golden hour"） */
function enOf(termId: string): string {
  return PROMPT_LIBRARY.terms.find((term) => term.id === termId)?.en ?? ''
}
</script>

<template>
  <div class="pw">
    <header class="pw__head">
      <div>
        <h3 class="pw__title">提示词工作台</h3>
        <p class="pw__lead">
          点选拼词，右边实时出正面 / 负面提示词。拼好的可以直接送进「出图任务」——
          提交时会被写进工作流里的文本节点。
        </p>
      </div>
      <div class="pw__modes" role="tablist" aria-label="正面或负面">
        <button
          type="button"
          role="tab"
          class="pw__mode"
          :class="{ 'pw__mode--on': mode === 'positive' }"
          :aria-selected="mode === 'positive'"
          @click="switchMode('positive')"
        >
          正面 {{ positives.length }}
        </button>
        <button
          type="button"
          role="tab"
          class="pw__mode"
          :class="{ 'pw__mode--on': mode === 'negative' }"
          :aria-selected="mode === 'negative'"
          @click="switchMode('negative')"
        >
          负面 {{ negatives.length }}
        </button>
      </div>
    </header>

    <div class="pw__body">
      <!-- 第一栏：六个轴 -->
      <nav class="pw__axes" aria-label="词条分类">
        <button
          v-for="item in PROMPT_AXES"
          :key="item"
          type="button"
          class="pw__axis"
          :class="{ 'pw__axis--on': axis === item }"
          @click="axis = item"
        >
          <span class="pw__axis-name">{{ PROMPT_AXIS_TEXT[item].title }}</span>
          <span class="pw__axis-count">{{ counts[item] ?? 0 }}</span>
        </button>
        <p class="pw__axis-hint">{{ PROMPT_AXIS_TEXT[axis].hint }}</p>
      </nav>

      <!-- 第二栏：搜索 + chip 流 -->
      <div class="pw__chips">
        <div class="pw__search">
          <input
            v-model="query"
            class="pw__search-input"
            type="search"
            placeholder="搜中文、英文或别称（比如 逆光 / backlight / 背光）"
            autocomplete="off"
            @keydown="onSearchKeydown"
          />
          <button v-if="query" type="button" class="pw__search-clear" @click="query = ''">清空</button>
        </div>

        <div v-if="visibleTerms.length > 0" class="pw__chipwrap">
          <button
            v-for="term in visibleTerms"
            :key="term.id"
            type="button"
            class="pw__chip"
            :class="{ 'pw__chip--on': isSelected(term.id) }"
            :aria-pressed="isSelected(term.id)"
            :title="term.note ?? term.en"
            @click="toggle(term)"
          >
            <span class="pw__chip-mark" aria-hidden="true">{{ isSelected(term.id) ? '✓' : '+' }}</span>
            <span class="pw__chip-zh">{{ term.zh }}</span>
            <span class="pw__chip-en">{{ term.en || '—' }}</span>
          </button>
        </div>

        <p v-else class="pw__empty">
          这个分类里没有匹配「{{ query }}」的词。
          <button type="button" class="pw__link" @click="query = ''">清空搜索</button>
          <span v-if="crossAxisHits > 0">（别的分类里还有 {{ crossAxisHits }} 条命中，切一下左边的分类）</span>
        </p>
      </div>

      <!-- 第三栏：已选 + 预览 -->
      <aside class="pw__side">
        <div class="pw__side-head">
          <h4 class="pw__side-title">{{ mode === 'positive' ? '已选（正面）' : '已选（负面）' }}</h4>
          <button
            v-if="activeList.length > 0"
            type="button"
            class="pw__link"
            @click="clearMode()"
          >
            清空
          </button>
        </div>

        <div v-if="selectedGroups.length === 0" class="pw__side-empty">还没选。左边点一个词试试。</div>
        <div v-for="group in selectedGroups" :key="group.axis" class="pw__group">
          <p class="pw__group-name">{{ group.title }}</p>
          <ul class="pw__group-list">
            <li v-for="term in group.terms" :key="term.id" class="pw__picked">
              <span class="pw__picked-zh">{{ term.zh }}</span>
              <span class="pw__picked-en">{{ term.en }}</span>
              <button type="button" class="pw__picked-x" :aria-label="`去掉${term.zh}`" @click="remove(term.id)">
                ×
              </button>
            </li>
          </ul>
        </div>

        <label class="pw__field">
          <span class="pw__field-label">自己补一句（原样拼在最前面）</span>
          <textarea
            v-if="mode === 'positive'"
            v-model="freeText"
            class="pw__free"
            rows="2"
            placeholder="比如：校服，微微侧头"
          ></textarea>
          <textarea
            v-else
            v-model="negativeFreeText"
            class="pw__free"
            rows="2"
            placeholder="比如：多余的肢体"
          ></textarea>
        </label>

        <div class="pw__preview">
          <div class="pw__preview-head">
            <span class="pw__field-label">正面提示词</span>
            <span class="pw__count" :class="{ 'pw__count--warn': tooLongHint }">{{ positiveLength }} 字</span>
          </div>
          <textarea class="pw__out" rows="4" readonly :value="composed.positive"></textarea>
          <p v-if="tooLongHint" class="pw__tip">
            超过 {{ SOFT_TOKEN_HINT_CHARS }} 字了，多数模型的上限在 75 token 左右，再长会开始丢词。
          </p>
        </div>

        <div class="pw__preview">
          <div class="pw__preview-head">
            <span class="pw__field-label">负面提示词</span>
            <span class="pw__count">{{ composed.negative.length }} 字</span>
          </div>
          <textarea class="pw__out" rows="3" readonly :value="composed.negative"></textarea>
        </div>

        <p v-if="notice" class="pw__notice" :class="{ 'pw__notice--warn': noticeTone === 'warn' }">{{ notice }}</p>

        <div class="pw__actions">
          <button type="button" class="pw__btn pw__btn--primary" @click="applyToGraph">送进出图</button>
          <button type="button" class="pw__btn" @click="copy(composed.positive, '正面提示词')">复制正面</button>
          <button type="button" class="pw__btn" @click="copy(composed.negative, '负面提示词')">复制负面</button>
        </div>

        <div class="pw__recipe">
          <input v-model="recipeName" class="pw__recipe-name" type="text" placeholder="配方卡名字（可留空）" />
          <div class="pw__actions">
            <button type="button" class="pw__btn" @click="exportCard">导出配方卡</button>
            <label class="pw__btn pw__btn--file">
              读入配方卡
              <input type="file" accept=".json,application/json" @change="onPickRecipe" />
            </label>
          </div>
        </div>
      </aside>
    </div>

    <!-- 警告条：给出可执行的动作，不只报错 -->
    <ul v-if="warningLines.length > 0" class="pw__warnings">
      <li v-for="(line, index) in warningLines" :key="index">{{ line }}</li>
    </ul>
  </div>
</template>

<style scoped>
/* 颜色全走令牌，本文件没有字面色值 */
.pw {
  margin-bottom: var(--myave-space-4);
  padding: var(--myave-space-4);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius);
  background: var(--myave-surface);
  box-shadow: var(--myave-shadow-card);
}

.pw__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--myave-space-3);
  margin-bottom: var(--myave-space-3);
}

.pw__title {
  margin: 0 0 4px;
  font-family: var(--myave-font-display);
  font-size: var(--myave-text-lg);
  color: var(--myave-text);
}

.pw__lead {
  margin: 0;
  max-width: 52ch;
  font-size: var(--myave-text-xs);
  line-height: var(--myave-leading-body);
  color: var(--myave-text-soft);
}

.pw__modes {
  display: flex;
  gap: 4px;
  padding: 3px;
  border: 1px solid var(--myave-line);
  border-radius: 999px;
  background: var(--myave-surface-2);
}

.pw__mode {
  padding: 3px 12px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--myave-text-soft);
  font-family: var(--myave-font-body);
  font-size: var(--myave-text-xs);
  cursor: pointer;
}

.pw__mode--on {
  background: var(--myave-primary);
  color: var(--myave-surface);
}

.pw__body {
  display: grid;
  grid-template-columns: 84px minmax(0, 1fr) 268px;
  gap: var(--myave-space-3);
  align-items: start;
}

/* 第一栏 */
.pw__axes {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.pw__axis {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
  color: var(--myave-text);
  font-family: var(--myave-font-body);
  font-size: var(--myave-text-sm);
  cursor: pointer;
}

.pw__axis--on {
  border-color: var(--myave-primary);
  background: var(--myave-surface);
  color: var(--myave-primary);
  font-weight: 600;
}

.pw__axis-count {
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.pw__axis-hint {
  margin: 4px 2px 0;
  font-size: var(--myave-text-xs);
  line-height: var(--myave-leading-tight);
  color: var(--myave-text-soft);
}

/* 第二栏 */
.pw__chips {
  min-width: 0;
}

.pw__search {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: var(--myave-space-2);
}

.pw__search-input {
  flex: 1 1 auto;
  min-width: 0;
  padding: 6px 10px;
  border: 1px solid var(--myave-line);
  border-radius: 999px;
  background: var(--myave-surface);
  color: var(--myave-text);
  font-family: var(--myave-font-body);
  font-size: var(--myave-text-sm);
  outline: none;
}

.pw__search-input:focus {
  border-color: var(--myave-primary);
}

.pw__search-clear {
  border: 0;
  background: transparent;
  color: var(--myave-text-soft);
  font-size: var(--myave-text-xs);
  cursor: pointer;
}

.pw__chipwrap {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  max-height: 250px;
  overflow-y: auto;
  padding-right: 2px;
}

.pw__chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 9px;
  border: 1px solid var(--myave-line);
  border-radius: 999px;
  background: var(--myave-surface);
  color: var(--myave-text);
  font-family: var(--myave-font-body);
  font-size: var(--myave-text-sm);
  cursor: pointer;
}

.pw__chip:hover {
  border-color: var(--myave-primary);
}

/* 选中不只靠颜色：加粗描边 + ✓ + 反色底 */
.pw__chip--on {
  border-color: var(--myave-primary);
  border-width: 2px;
  background: var(--myave-primary);
  color: var(--myave-surface);
  font-weight: 600;
}

.pw__chip-mark {
  font-size: var(--myave-text-xs);
  opacity: 0.75;
}

.pw__chip-zh {
  white-space: nowrap;
}

.pw__chip-en {
  font-size: var(--myave-text-xs);
  opacity: 0.65;
  white-space: nowrap;
}

.pw__empty {
  margin: 0;
  padding: var(--myave-space-3);
  border: 1px dashed var(--myave-line);
  border-radius: var(--myave-radius-sm);
  font-size: var(--myave-text-xs);
  line-height: var(--myave-leading-body);
  color: var(--myave-text-soft);
}

.pw__link {
  border: 0;
  background: transparent;
  padding: 0 2px;
  color: var(--myave-primary);
  font-family: var(--myave-font-body);
  font-size: var(--myave-text-xs);
  cursor: pointer;
  text-decoration: underline;
}

/* 第三栏 */
.pw__side {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.pw__side-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}

.pw__side-title {
  margin: 0;
  font-family: var(--myave-font-display);
  font-size: var(--myave-text-sm);
  color: var(--myave-text);
}

.pw__side-empty {
  padding: 8px;
  border: 1px dashed var(--myave-line);
  border-radius: var(--myave-radius-sm);
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.pw__group-name {
  margin: 0 0 2px;
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.pw__group-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.pw__picked {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 2px 4px;
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
  font-size: var(--myave-text-xs);
}

.pw__picked-zh {
  color: var(--myave-text);
}

.pw__picked-en {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--myave-text-soft);
}

.pw__picked-x {
  border: 0;
  background: transparent;
  color: var(--myave-text-soft);
  font-size: var(--myave-text-sm);
  line-height: 1;
  cursor: pointer;
}

.pw__picked-x:hover {
  color: var(--myave-danger);
}

.pw__field {
  display: block;
}

.pw__field-label {
  display: block;
  margin-bottom: 3px;
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.pw__free,
.pw__out,
.pw__recipe-name {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 8px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface);
  color: var(--myave-text);
  font-family: var(--myave-font-body);
  font-size: var(--myave-text-xs);
  line-height: var(--myave-leading-body);
  resize: vertical;
}

.pw__free:focus {
  border-color: var(--myave-primary);
  outline: none;
}

/* 只读输出框：能选能滚，但视觉上不是"输入框"，免得人以为要在这儿改 */
.pw__out {
  background: var(--myave-surface-2);
  border-style: dashed;
}

.pw__preview-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}

.pw__count {
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.pw__count--warn {
  color: var(--myave-warning);
}

.pw__tip {
  margin: 3px 0 0;
  font-size: var(--myave-text-xs);
  line-height: var(--myave-leading-tight);
  color: var(--myave-warning);
}

.pw__notice {
  margin: 0;
  font-size: var(--myave-text-xs);
  line-height: var(--myave-leading-tight);
  color: var(--myave-success);
}

.pw__notice--warn {
  color: var(--myave-warning);
}

.pw__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.pw__btn {
  padding: 5px 10px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface);
  color: var(--myave-text);
  font-family: var(--myave-font-body);
  font-size: var(--myave-text-xs);
  cursor: pointer;
}

.pw__btn:hover {
  border-color: var(--myave-primary);
}

.pw__btn--primary {
  border-color: var(--myave-primary);
  background: var(--myave-primary);
  color: var(--myave-surface);
}

.pw__btn--file {
  position: relative;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
}

.pw__btn--file input {
  position: absolute;
  inset: 0;
  opacity: 0;
  cursor: pointer;
}

.pw__recipe {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--myave-line);
}

/* 警告条 */
.pw__warnings {
  margin: var(--myave-space-3) 0 0;
  padding: 8px 10px 8px 26px;
  border: 1px solid var(--myave-warning);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
  font-size: var(--myave-text-xs);
  line-height: var(--myave-leading-body);
  color: var(--myave-text);
}

/* 窄窗口（默认窗口 1180 左右，但用户可以拉窄）时退回两栏 / 单栏 */
@media (max-width: 980px) {
  .pw__body {
    grid-template-columns: 84px minmax(0, 1fr);
  }

  .pw__side {
    grid-column: 1 / -1;
  }
}

@media (max-width: 640px) {
  .pw__body {
    grid-template-columns: minmax(0, 1fr);
  }

  .pw__axes {
    flex-direction: row;
    flex-wrap: wrap;
  }

  .pw__axis-hint {
    display: none;
  }
}
</style>
