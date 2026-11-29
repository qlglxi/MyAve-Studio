<script setup lang="ts">
import { computed } from 'vue'

import {
  SAMPLER_WHITELIST,
  SCHEDULER_WHITELIST,
  randomSeed,
  sizeChoicesFor,
  validateDesign
} from '@shared/workflow-design'
import type { WorkflowDesignParams } from '@shared/workflow-design'
import type { CheckpointListResult } from '@shared/workbench'

/**
 * 工作流设计（`docs/workflow-spec.md` 第 3、4 节的表单化）。
 *
 * 这一块存在的理由：出图任务原来只接受"用户在 ComfyUI 里导出的 API 格式 JSON"。
 * 没碰过 ComfyUI 前端的人过不去这一步 —— 他不知道 API 格式、不知道 Save (API Format) 在哪、
 * 也不知道七个节点该怎么连。这里让他在软件里直接把要什么说清楚，软件自己搭图。
 *
 * 三条克制，跟整个工作台一致：
 *   · **不替他选模型**：清单是问内核要的，问不到就退到扫目录，都没有就让他手填 ——
 *     绝不内置一个"默认模型名"，因为那个名字在他机器上大概率不存在；
 *   · **不静默纠正**：尺寸不是 8 的倍数就明说会怎样，不偷偷帮你改成最近的倍数；
 *   · **拦住 ≠ 禁用**：能跑但大概率不好看的组合（步数 60、CFG 15）只提醒不拦，
 *     真正会失败的（越界、不在白名单）才拦。
 */

const props = defineProps<{
  params: WorkflowDesignParams
  /** checkpoint 清单（含来源与说明） */
  models: CheckpointListResult | null
  modelsBusy: boolean
  /** 显存档位，决定给哪三档建议尺寸 */
  tier: 'none' | 'low' | 'mid' | 'high'
}>()

const emit = defineEmits<{
  /** 只上报**改动的字段**，由父组件基于它当前的最新值合并 —— 见下面 patch() 的说明 */
  (event: 'patch', value: Partial<WorkflowDesignParams>): void
  (event: 'refresh-models'): void
}>()

const check = computed(() => validateDesign(props.params))

const sizeChoices = computed(() => sizeChoicesFor(props.tier))

/**
 * 上报补丁。
 *
 * **这里不能自己展开 props 拼成完整对象再传出去。** 原来的写法是
 * `emit('update:params', { ...props.params, ...fields })`，看着没问题，实际有竞态：
 * 同一个 tick 内连改两个字段时，第二次拿到的 `props.params` 还是**上一次渲染时**的旧值，
 * 于是第一次的改动被原值覆盖回去 —— 表现是"填了模型名，一碰别的输入框就没了"。
 *
 * 所以只报"这个字段改成这样"，合并交给父组件用它**当前**的值做，天然没有竞态。
 */
function patch(fields: Partial<WorkflowDesignParams>): void {
  emit('patch', fields)
}

function onText(key: 'checkpoint' | 'positive' | 'negative', event: Event): void {
  patch({ [key]: (event.target as HTMLInputElement | HTMLTextAreaElement).value } as Partial<WorkflowDesignParams>)
}

/** 下拉框（采样器 / 调度器）—— 值都来自白名单，不是自由文本 */
function onSelect(key: 'sampler' | 'scheduler', event: Event): void {
  patch({ [key]: (event.target as HTMLSelectElement).value } as Partial<WorkflowDesignParams>)
}

/**
 * 数字输入。
 * 清空输入框时 `value === ''`，这里给 `NaN` —— 校验会报"必须是整数"，
 * 而不是偷偷当成 0 跑一次废图。
 */
function onNumber(key: keyof WorkflowDesignParams, event: Event): void {
  const raw = (event.target as HTMLInputElement).value
  patch({ [key]: raw === '' ? Number.NaN : Number(raw) } as Partial<WorkflowDesignParams>)
}

function pickSize(preset: 'square' | 'portrait' | 'landscape', width: number, height: number): void {
  patch({ preset, width, height })
}

function useCustomSize(): void {
  patch({ preset: 'custom' })
}

function rollSeed(): void {
  patch({ seed: randomSeed() })
}

/** 清单来源那句话（三种来源要说清是哪一种） */
const modelNote = computed(() => {
  const models = props.models
  if (models === null) return '还没读过模型清单。'
  return models.note ?? ''
})

const modelSourceLabel = computed(() => {
  const source = props.models?.source
  if (source === 'kernel') return `ComfyUI 报的 ${props.models?.files.length ?? 0} 个模型`
  if (source === 'directory') return `从模型目录读到 ${props.models?.files.length ?? 0} 个`
  return '没有可用清单'
})
</script>

<template>
  <div class="wd" data-testid="workflow-design">
    <div class="wd__head">
      <div>
        <h2 class="wd__title">工作流设计</h2>
        <p class="wd__lead">
          不用去 ComfyUI 里导出 JSON：在这儿选模型、定尺寸、调采样，软件自己搭一份最小文生图工作流。
          如果上面已经选了一份文件，这里的参数会覆盖那份图里对应的节点（别的节点一个都不动）。
        </p>
      </div>
      <span class="wd__seal" :class="check.ok ? 'wd__seal--ok' : 'wd__seal--bad'" data-testid="design-seal">
        {{ check.ok ? '参数可用' : `${check.errors.length} 处要改` }}
      </span>
    </div>

    <div class="wd__grid">
      <!-- 模型 -->
      <div class="wd__field wd__field--wide">
        <label class="wd__label" for="wd-checkpoint">模型（checkpoint）</label>
        <div class="wd__row">
          <input
            id="wd-checkpoint"
            class="wd__input wd__input--mono"
            list="wd-model-list"
            :value="params.checkpoint"
            placeholder="例如 sd_xl_base_1.0.safetensors（要和 ComfyUI 里显示的一模一样）"
            data-testid="design-checkpoint"
            @input="onText('checkpoint', $event)"
          />
          <datalist id="wd-model-list">
            <option v-for="name in models?.files ?? []" :key="name" :value="name" />
          </datalist>
          <button type="button" class="wd__btn" :disabled="modelsBusy" data-testid="design-refresh-models" @click="emit('refresh-models')">
            {{ modelsBusy ? '读取中…' : '刷新清单' }}
          </button>
        </div>
        <p class="wd__hint">
          来源：{{ modelSourceLabel }}<span v-if="modelNote"> · {{ modelNote }}</span>
        </p>
      </div>

      <!-- 尺寸 -->
      <div class="wd__field wd__field--wide">
        <span class="wd__label">画布</span>
        <div class="wd__row wd__row--wrap">
          <button
            v-for="choice in sizeChoices"
            :key="choice.preset"
            type="button"
            class="wd__chip"
            :class="{ 'wd__chip--on': params.preset === choice.preset }"
            :data-testid="`design-size-${choice.preset}`"
            @click="pickSize(choice.preset, choice.width, choice.height)"
          >
            {{ choice.label }}
            <span class="wd__chip-num">{{ choice.width }}×{{ choice.height }}</span>
          </button>
          <button
            type="button"
            class="wd__chip"
            :class="{ 'wd__chip--on': params.preset === 'custom' }"
            data-testid="design-size-custom"
            @click="useCustomSize"
          >
            自定义
          </button>
        </div>
        <div v-if="params.preset === 'custom'" class="wd__row wd__row--tight">
          <label class="wd__mini">
            宽
            <input class="wd__input wd__input--num" type="number" step="8" min="64" max="2048" :value="params.width" data-testid="design-width" @input="onNumber('width', $event)" />
          </label>
          <label class="wd__mini">
            高
            <input class="wd__input wd__input--num" type="number" step="8" min="64" max="2048" :value="params.height" data-testid="design-height" @input="onNumber('height', $event)" />
          </label>
          <span class="wd__hint wd__hint--inline">必须是 8 的倍数</span>
        </div>
        <p class="wd__hint">这三档是按你显卡的显存给的；档位读不到时按最保守的来。</p>
      </div>

      <!-- 采样 -->
      <div class="wd__field">
        <label class="wd__label" for="wd-steps">步数</label>
        <input id="wd-steps" class="wd__input wd__input--num" type="number" min="1" max="150" :value="params.steps" data-testid="design-steps" @input="onNumber('steps', $event)" />
        <p class="wd__hint">常规 8–40。</p>
      </div>

      <div class="wd__field">
        <label class="wd__label" for="wd-cfg">引导强度（CFG）</label>
        <input id="wd-cfg" class="wd__input wd__input--num" type="number" min="0.5" max="30" step="0.5" :value="params.cfg" data-testid="design-cfg" @input="onNumber('cfg', $event)" />
        <p class="wd__hint">常规 4–8。</p>
      </div>

      <div class="wd__field">
        <label class="wd__label" for="wd-batch">一次出几张</label>
        <input id="wd-batch" class="wd__input wd__input--num" type="number" min="1" max="4" :value="params.batch" data-testid="design-batch" @input="onNumber('batch', $event)" />
        <p class="wd__hint">1–4。多张显存翻倍。</p>
      </div>

      <div class="wd__field">
        <label class="wd__label" for="wd-sampler">采样器</label>
        <select id="wd-sampler" class="wd__input" :value="params.sampler" data-testid="design-sampler" @change="onSelect('sampler', $event)">
          <option v-for="name in SAMPLER_WHITELIST" :key="name" :value="name">{{ name }}</option>
        </select>
        <p class="wd__hint">只用白名单，名单外内核直接拒收。</p>
      </div>

      <div class="wd__field">
        <label class="wd__label" for="wd-scheduler">调度器</label>
        <select id="wd-scheduler" class="wd__input" :value="params.scheduler" data-testid="design-scheduler" @change="onSelect('scheduler', $event)">
          <option v-for="name in SCHEDULER_WHITELIST" :key="name" :value="name">{{ name }}</option>
        </select>
        <p class="wd__hint">拿不准就用 normal。</p>
      </div>

      <div class="wd__field">
        <label class="wd__label" for="wd-seed">随机种子</label>
        <div class="wd__row wd__row--tight">
          <input id="wd-seed" class="wd__input wd__input--num wd__input--mono" type="number" min="0" :value="params.seed" data-testid="design-seed" @input="onNumber('seed', $event)" />
          <button type="button" class="wd__btn" data-testid="design-roll-seed" @click="rollSeed">换一个</button>
        </div>
        <label class="wd__switch">
          <input type="checkbox" :checked="params.seedFixed" data-testid="design-seed-fixed" @change="patch({ seedFixed: ($event.target as HTMLInputElement).checked })" />
          <span>固定这个种子（同参数能复现同一张）</span>
        </label>
      </div>

      <!-- 提示词 -->
      <div class="wd__field wd__field--wide">
        <label class="wd__label" for="wd-positive">提示词（正向）</label>
        <textarea
          id="wd-positive"
          class="wd__input wd__input--area"
          rows="2"
          :value="params.positive"
          placeholder="留空也行，下面提示词工坊送过来的会覆盖这里"
          data-testid="design-positive"
          @input="onText('positive', $event)"
        />
      </div>

      <div class="wd__field wd__field--wide">
        <label class="wd__label" for="wd-negative">提示词（负向）</label>
        <textarea
          id="wd-negative"
          class="wd__input wd__input--area"
          rows="2"
          :value="params.negative"
          placeholder="可留空"
          data-testid="design-negative"
          @input="onText('negative', $event)"
        />
        <p class="wd__hint">提示词工坊送出的内容优先级更高：它会覆盖这两栏。</p>
      </div>
    </div>

    <!-- 校验 -->
    <ul v-if="check.errors.length > 0" class="wd__list wd__list--bad" data-testid="design-errors">
      <li v-for="(line, index) in check.errors" :key="`e${index}`">{{ line }}</li>
    </ul>
    <ul v-if="check.warnings.length > 0" class="wd__list wd__list--warn" data-testid="design-warnings">
      <li v-for="(line, index) in check.warnings" :key="`w${index}`">{{ line }}</li>
    </ul>
    <p v-if="check.ok && check.warnings.length === 0" class="wd__fine" data-testid="design-fine">
      参数没问题。提交时会按这套值搭一份 7 节点的文生图工作流。
    </p>
  </div>
</template>

<style scoped>
/* 颜色全走令牌，本文件没有字面色值 */
.wd {
  margin-bottom: var(--myave-space-4);
  padding: var(--myave-space-4);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius);
  background: var(--myave-surface);
  box-shadow: var(--myave-shadow-card);
}

.wd__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--myave-space-3);
  margin-bottom: var(--myave-space-3);
}

.wd__title {
  margin: 0 0 4px;
  font-family: var(--myave-font-display);
  font-size: var(--myave-text-lg);
  color: var(--myave-text);
}

.wd__lead {
  margin: 0;
  max-width: 62ch;
  font-size: var(--myave-text-xs);
  line-height: var(--myave-leading-body);
  color: var(--myave-text-soft);
}

.wd__seal {
  flex: none;
  padding: 2px 10px;
  border-radius: 999px;
  font-size: var(--myave-text-xs);
  white-space: nowrap;
}

.wd__seal--ok {
  background: color-mix(in srgb, var(--myave-success) 16%, transparent);
  color: var(--myave-success);
}

.wd__seal--bad {
  background: color-mix(in srgb, var(--myave-danger) 16%, transparent);
  color: var(--myave-danger);
}

.wd__grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--myave-space-3);
}

.wd__field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.wd__field--wide {
  grid-column: span 4;
}

.wd__label {
  font-size: var(--myave-text-xs);
  font-weight: var(--myave-font-weight-medium);
  color: var(--myave-text);
}

.wd__row {
  display: flex;
  align-items: center;
  gap: var(--myave-space-2);
}

.wd__row--wrap {
  flex-wrap: wrap;
}

.wd__row--tight {
  gap: 6px;
}

.wd__input {
  min-width: 0;
  padding: 5px 8px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
  color: var(--myave-text);
  font-family: var(--myave-font-body);
  font-size: var(--myave-text-sm);
}

.wd__input:focus-visible {
  outline: 2px solid var(--myave-focus-ring);
  outline-offset: 1px;
}

.wd__input--mono {
  font-family: var(--myave-font-mono);
  font-size: var(--myave-text-xs);
}

.wd__input--num {
  width: 100%;
  max-width: 120px;
}

.wd__input--area {
  width: 100%;
  resize: vertical;
  line-height: var(--myave-leading-body);
}

.wd__btn {
  flex: none;
  padding: 5px 12px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface);
  color: var(--myave-text);
  font-family: var(--myave-font-body);
  font-size: var(--myave-text-xs);
  cursor: pointer;
}

.wd__btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.wd__chip {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  padding: 4px 10px;
  border: 1px solid var(--myave-line);
  border-radius: 999px;
  background: var(--myave-surface);
  color: var(--myave-text);
  font-family: var(--myave-font-body);
  font-size: var(--myave-text-xs);
  cursor: pointer;
}

.wd__chip--on {
  border-color: var(--myave-primary);
  background: color-mix(in srgb, var(--myave-primary) 12%, transparent);
  color: var(--myave-primary);
}

.wd__chip-num {
  font-family: var(--myave-font-mono);
  font-size: 11px;
  opacity: 0.7;
}

.wd__mini {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.wd__switch {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
  cursor: pointer;
}

.wd__hint {
  margin: 0;
  font-size: 11px;
  line-height: var(--myave-leading-tight);
  color: var(--myave-text-soft);
}

.wd__hint--inline {
  margin-left: auto;
}

.wd__list {
  margin: var(--myave-space-3) 0 0;
  padding-left: 18px;
  font-size: var(--myave-text-xs);
  line-height: var(--myave-leading-body);
}

.wd__list--bad {
  color: var(--myave-danger);
}

.wd__list--warn {
  color: var(--myave-warning);
}

.wd__fine {
  margin: var(--myave-space-3) 0 0;
  font-size: var(--myave-text-xs);
  color: var(--myave-success);
}

@media (max-width: 900px) {
  .wd__grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .wd__field--wide {
    grid-column: span 2;
  }
}
</style>
