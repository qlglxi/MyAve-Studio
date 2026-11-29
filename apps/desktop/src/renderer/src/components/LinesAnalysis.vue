<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import type { AnalysisPreview, AnalysisProgress } from '@shared/lines-analysis'

/**
 * AI 剧情分析批处理（P3-T05）—— 界面半
 *
 * 流程刻意分成两步：**先预览，再开跑**。
 * 预览把"待分析多少条 / 跳过多少 / 大概多少 token / 接口配没配"全摊出来，
 * 主人点了「开始分析」才真的花钱。
 *
 * 三条边界：
 *   · 结果一律标「AI 生成」，不冒充事实；
 *   · 失败重试在跑批那头做（一次正式 + 两次重试），这里只如实显示失败清单；
 *   · 中途取消不会回滚已写回的 —— 断点续跑靠"还没分析"这个状态自然成立。
 */

type Scope = 'all' | 'mygo' | 'avemujica' | 'episode'

const scope = ref<Scope>('all')
const episodeNo = ref(1)
const preview = ref<AnalysisPreview | null>(null)
const progress = ref<AnalysisProgress | null>(null)
const busy = ref(false)
const error = ref<string | null>(null)
const notice = ref<string | null>(null)
let timer: number | null = null

const SCOPES: Array<{ key: Scope; label: string }> = [
  { key: 'all', label: '全部台词' },
  { key: 'mygo', label: 'S1 全部' },
  { key: 'avemujica', label: 'S2 全部' },
  { key: 'episode', label: '只跑某一集' }
]

function rangeInput(): { series: string | null; episodeNo: number | null } {
  if (scope.value === 'episode') return { series: null, episodeNo: Math.max(1, Math.floor(episodeNo.value)) }
  if (scope.value === 'all') return { series: null, episodeNo: null }
  return { series: scope.value, episodeNo: null }
}

function stopPolling(): void {
  if (timer !== null) {
    window.clearInterval(timer)
    timer = null
  }
}

function startPolling(): void {
  stopPolling()
  timer = window.setInterval(() => {
    void refreshStatus()
  }, 1000)
}

async function refreshStatus(): Promise<void> {
  if (!window.myave) return
  try {
    const result = await window.myave.linesAnalysisStatus()
    if (!result.ok) return
    progress.value = result.progress
    if (!result.progress.running) {
      stopPolling()
      if (result.progress.finished) notice.value = result.progress.summary
    }
  } catch {
    // 轮询失败不弹错，下一秒再试
  }
}

async function runPreview(): Promise<void> {
  busy.value = true
  error.value = null
  notice.value = null
  try {
    if (!window.myave) return
    const result = await window.myave.linesAnalysisPreview(rangeInput())
    if (result.ok) preview.value = result.preview
    else error.value = result.error
  } catch (err: unknown) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
  }
}

async function start(): Promise<void> {
  busy.value = true
  error.value = null
  notice.value = null
  try {
    if (!window.myave) return
    const result = await window.myave.linesAnalysisStart(rangeInput())
    if (result.ok) {
      progress.value = result.progress
      if (result.progress.running) startPolling()
      else notice.value = result.progress.summary
    } else {
      error.value = result.error
    }
  } catch (err: unknown) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
  }
}

async function cancel(): Promise<void> {
  if (!window.myave) return
  const result = await window.myave.linesAnalysisCancel()
  if (result.ok) progress.value = result.progress
}

const canStart = computed(() => {
  const value = preview.value
  return Boolean(value && value.configured && value.pending > 0 && !busy.value && !progress.value?.running)
})

const percent = computed(() => {
  const value = progress.value
  if (!value || value.total === 0) return 0
  return Math.round(((value.done + value.failed) / value.total) * 100)
})

onBeforeUnmount(stopPolling)

// 进页面就把当前进度读出来（可能上次还没跑完）
void refreshStatus()
</script>

<template>
  <section class="ana" data-testid="lines-analysis">
    <header class="ana__head">
      <h2 class="ana__title">AI 剧情分析</h2>
      <span class="ana__tag">结果标「AI 生成」</span>
    </header>
    <p class="ana__hint">
      逐条带上下文（前后各两句）请模型写一句剧情分析，写回这一条台词。
      已有的分析会被跳过，**不会重复花钱**；中途停了下次接着跑。
    </p>

    <div class="ana__scope">
      <label v-for="item in SCOPES" :key="item.key" class="ana__radio">
        <input v-model="scope" type="radio" :value="item.key" :data-lines-analysis-scope="item.key" />
        {{ item.label }}
      </label>
      <label v-if="scope === 'episode'" class="ana__ep">
        第
        <input v-model.number="episodeNo" class="ana__ep-input" type="number" min="1" max="99" data-testid="lines-analysis-episode" />
        集
      </label>
    </div>

    <div class="ana__actions">
      <button type="button" class="ana__btn" :disabled="busy" data-testid="lines-analysis-preview" @click="runPreview">
        {{ busy ? '读取中…' : '预览范围与消耗' }}
      </button>
      <button
        type="button"
        class="ana__btn ana__btn--primary"
        :disabled="!canStart"
        data-testid="lines-analysis-start"
        @click="start"
      >
        开始分析
      </button>
      <button
        v-if="progress?.running"
        type="button"
        class="ana__btn"
        data-testid="lines-analysis-cancel"
        @click="cancel"
      >
        取消
      </button>
    </div>

    <p v-if="error" class="ana__error" role="alert" data-testid="lines-analysis-error">{{ error }}</p>
    <p v-if="notice" class="ana__notice" data-testid="lines-analysis-notice">{{ notice }}</p>

    <ul v-if="preview" class="ana__preview" data-testid="lines-analysis-preview-box">
      <li v-for="(line, index) in preview.lines" :key="index">{{ line }}</li>
    </ul>

    <div v-if="progress && progress.total > 0" class="ana__progress" data-testid="lines-analysis-progress">
      <div class="ana__bar"><span class="ana__bar-fill" :style="{ width: `${percent}%` }" /></div>
      <p class="ana__stat">
        已完成 {{ progress.done }} 条 · 失败 {{ progress.failed }} 条 · 共 {{ progress.total }} 条（{{ percent }}%）
      </p>
      <p v-if="progress.current" class="ana__current">正在处理：{{ progress.current }}</p>
      <ul v-if="progress.failures.length > 0" class="ana__failures" data-testid="lines-analysis-failures">
        <li v-for="item in progress.failures" :key="item.lineId">
          「{{ item.text }}」· {{ item.reason }}
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.ana {
  margin-bottom: var(--myave-space-4);
  padding: var(--myave-space-4);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius);
  background: var(--myave-surface);
  box-shadow: var(--myave-shadow-card);
}

.ana__head {
  display: flex;
  align-items: center;
  gap: var(--myave-space-2);
}

.ana__title {
  margin: 0;
  font-family: var(--myave-font-display);
  font-size: var(--myave-text-lg);
  color: var(--myave-text);
}

.ana__tag {
  padding: 1px 8px;
  border: 1px solid var(--myave-warning);
  border-radius: 999px;
  font-size: var(--myave-text-xs);
  color: var(--myave-warning);
}

.ana__hint {
  margin: var(--myave-space-2) 0 0;
  font-size: var(--myave-text-sm);
  line-height: var(--myave-leading-body);
  color: var(--myave-text-soft);
}

.ana__scope {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--myave-space-3);
  margin-top: var(--myave-space-3);
  font-size: var(--myave-text-sm);
  color: var(--myave-text);
}

.ana__radio {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}

.ana__ep {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.ana__ep-input {
  width: 64px;
  padding: 2px 6px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
  color: var(--myave-text);
  font-family: var(--myave-font-mono);
}

.ana__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--myave-space-2);
  margin-top: var(--myave-space-3);
}

.ana__btn {
  padding: 6px 14px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
  color: var(--myave-text);
  font-size: var(--myave-text-sm);
  cursor: pointer;
}

.ana__btn--primary {
  border-color: var(--myave-primary);
  background: var(--myave-primary);
  color: var(--myave-primary-fg);
}

.ana__btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.ana__preview {
  margin: var(--myave-space-3) 0 0;
  padding-left: 18px;
  font-size: var(--myave-text-sm);
  line-height: var(--myave-leading-body);
  color: var(--myave-text);
}

.ana__progress {
  margin-top: var(--myave-space-3);
}

.ana__bar {
  height: 6px;
  border-radius: 999px;
  background: var(--myave-surface-2);
  overflow: hidden;
}

.ana__bar-fill {
  display: block;
  height: 100%;
  background: var(--myave-primary);
  transition: width 0.2s ease;
}

.ana__stat {
  margin: 6px 0 0;
  font-family: var(--myave-font-mono);
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.ana__current {
  margin: 2px 0 0;
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.ana__failures {
  margin: var(--myave-space-2) 0 0;
  padding-left: 18px;
  font-size: var(--myave-text-xs);
  color: var(--myave-danger);
}

.ana__error {
  margin: var(--myave-space-2) 0 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-danger);
}

.ana__notice {
  margin: var(--myave-space-2) 0 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-success);
}
</style>
