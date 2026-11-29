<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useAiConfig, type AiDraft } from '@renderer/composables/useAiConfig'
import PetSection from './settings/PetSection.vue'
import type { AiConfig } from '@shared/ai-config'

/**
 * 设置中心（功能二）—— P2-T10 ~ T14 的界面半。
 *
 * 四块内容，按主进程已有的能力如实呈现：
 *   1. 接口配置（P2-T10 / T13）：新增、修改、删除、启用；可以存多份
 *   2. 密钥（P2-T11）：只进不出 —— 界面能看到的只有「已存 / 未存」
 *   3. 连通性测试（P2-T12）：拉模型列表 + 一次最小对话，失败按类别给不同文案
 *   4. 用量统计（P2-T14）：总次数 / token，按配置与按日；掺过估算值必须注明
 *
 * 配色全走 --myave-* 令牌，本文件没有字面色值；文案是大白话。
 */

const ai = useAiConfig()
const installDirectory = ref<string | null>(null)
const directoryError = ref('')
const directoryBusy = ref(false)

async function updateDirectory(action: 'read' | 'pick' | 'reset'): Promise<void> {
  directoryBusy.value = true
  directoryError.value = ''
  try {
    if (!window.myave) throw new Error('桌面接口未就绪')
    const result = await window.myave.workbenchInstallDirectory(action)
    if (result.ok) installDirectory.value = result.directory
    else directoryError.value = result.error
  } catch (err) {
    directoryError.value = err instanceof Error ? err.message : String(err)
  } finally {
    directoryBusy.value = false
  }
}

onMounted(() => { void updateDirectory('read') })

/** 删除是二次确认：先点一次进「确认态」，再点才真删 */
const pendingDelete = ref<string | null>(null)
/** 测试结果的颜色档：ok 绿、提醒类黄、失败类红 */
const kindTone = computed(() => {
  const kind = ai.testResult.value?.kind
  if (kind === 'ok') return 'ok'
  if (kind === 'auth' || kind === 'rate-limit' || kind === 'timeout') return 'warn'
  return 'bad'
})

onMounted(async () => {
  await ai.load()
  // 用量第一次进页面就拉一次；失败会显示原因（不会显示成 0）
  await ai.loadUsage()
})

/** 表单字段（写进草稿，草稿是唯一的输入真相源） */
function bind(field: keyof AiDraft) {
  return computed({
    get: () => ai.draft.value[field] ?? '',
    set: (value: string) => {
      ai.draft.value = { ...ai.draft.value, [field]: value }
    }
  })
}

const nameField = bind('name')
const urlField = bind('baseUrl')
const modelField = bind('model')
const keyField = bind('key')

/** 保存后的一句话反馈（成功也说话，别让主人猜是不是没点上） */
const saveHint = ref<string | null>(null)

async function submit(): Promise<void> {
  saveHint.value = null
  const creating = !ai.editing.value
  const ok = await ai.submit()
  if (!ok) return
  saveHint.value = creating ? '已存下这份配置。' : '已保存改动。'
  // 存完顺手测一次，省得主人再点（测试失败只是提示，不影响保存结果）
  await ai.runTest(ai.draft.value.id ?? undefined)
  await ai.loadUsage()
}

async function activate(id: string): Promise<void> {
  await ai.activate(id)
  await ai.runTest(id)
}

function askDelete(id: string): void {
  pendingDelete.value = id
}

async function confirmDelete(id: string): Promise<void> {
  pendingDelete.value = null
  await ai.remove(id)
  await ai.loadUsage()
}

/** 时间轴：把 ISO 时间变成「多久以前」（够用即可，不引依赖） */
function since(iso: string): string {
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return '时间未知'
  const diff = Date.now() - at
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  return `${Math.floor(diff / 86_400_000)} 天前`
}

/** 用量里的数字：千分位，别让主人数零 */
function num(value: number): string {
  return value.toLocaleString('zh-CN')
}

/** 一条配置的「已存密钥」文字 */
function keyText(config: AiConfig): string {
  return ai.hasKey.value[config.id] ? '已存密钥' : '还没填密钥'
}
</script>

<template>
  <article class="settings">
    <p class="module__badge" data-status="接口配置 / 密钥 / 连通性 / 用量已可用；桌宠设置在本页下方">
      接口配置 / 密钥 / 连通性 / 用量已可用；桌宠设置在本页下方
    </p>
    <h1 class="settings__title">设置中心</h1>
    <p class="settings__lead">
      在这里填自己的 AI 接口（地址、模型、密钥）。密钥只在主进程里加密保存，
      <strong>界面上永远看不到它</strong>；界面能看到的只有「已存 / 未存」。
    </p>

    <!-- 1 接口配置 -->
    <section class="card" data-testid="ai-section-config">
      <header class="card__head">
        <h2 class="card__title">接口配置</h2>
        <p class="card__sub">一个地址 + 一个模型 = 一份配置；可以存多份，随时切换用哪一份。</p>
      </header>

      <div class="form">
        <label class="field">
          <span class="field__label">配置名（自己认得就行）</span>
          <input v-model="nameField" class="field__input" data-testid="ai-name" placeholder="例如：主力" />
        </label>
        <label class="field">
          <span class="field__label">接口地址（Base URL，不含 /chat/completions）</span>
          <input v-model="urlField" class="field__input" data-testid="ai-url" placeholder="https://api.example.com/v1" />
        </label>
        <label class="field">
          <span class="field__label">默认模型</span>
          <input v-model="modelField" class="field__input" data-testid="ai-model" placeholder="例如：deepseek-chat" />
        </label>
        <label class="field">
          <span class="field__label">密钥（{{ ai.draft.value.id ? '留空表示不改' : '只进不出，保存后不再显示' }}）</span>
          <input
            v-model="keyField"
            class="field__input"
            type="password"
            autocomplete="off"
            data-testid="ai-key"
            placeholder="sk-…"
          />
        </label>
      </div>

      <div class="actions">
        <button class="btn btn--primary" :disabled="ai.busy.value" data-testid="ai-save" @click="submit">
          {{ ai.draft.value.id ? '保存改动' : '存下这份配置' }}
        </button>
        <button class="btn" :disabled="ai.busy.value" data-testid="ai-new" @click="ai.startNew()">新建一份</button>
        <button
          v-if="ai.activeId.value"
          class="btn"
          :disabled="ai.testing.value"
          data-testid="ai-test"
          @click="ai.runTest()"
        >
          {{ ai.testing.value ? '正在测…' : '测一下当前配置' }}
        </button>
      </div>

      <p v-if="saveHint" class="hint hint--ok" data-testid="ai-save-hint">{{ saveHint }}</p>
      <p v-if="ai.error.value" class="hint hint--bad" data-testid="ai-error">{{ ai.error.value }}</p>
      <p v-if="!ai.encryptionAvailable.value" class="hint hint--bad">
        这台机器上的加密通道不可用，密钥存不进去 —— 其它功能不受影响，但接口会一直是「未配置」。
      </p>
      <p v-if="ai.notice.value" class="hint">{{ ai.notice.value }}</p>
    </section>

    <!-- 2 已存配置（增删改） -->
    <section class="card" data-testid="ai-section-list">
      <header class="card__head">
        <h2 class="card__title">已存的配置</h2>
        <p class="card__sub">
          共 {{ ai.list.value.length }} 份。<strong>正在用</strong>的那一份决定聊天和工作台走哪个接口。
        </p>
      </header>

      <p v-if="ai.list.value.length === 0" class="empty" data-testid="ai-empty">
        还没有任何配置。上面填好一份，点「存下这份配置」就有了。
      </p>

      <ul v-else class="list">
        <li v-for="config in ai.list.value" :key="config.id" class="row" data-testid="ai-row">
          <div class="row__main">
            <p class="row__name">
              {{ config.name }}
              <span v-if="config.id === ai.activeId.value" class="pill pill--active">正在用</span>
              <span class="pill" :class="ai.hasKey.value[config.id] ? 'pill--ok' : 'pill--off'">
                {{ keyText(config) }}
              </span>
            </p>
            <p class="row__meta">{{ config.baseUrl }} · {{ config.model }}</p>
            <p class="row__meta">最后改过：{{ since(config.updatedAt) }}</p>
          </div>
          <div class="row__actions">
            <button class="btn btn--sm" :disabled="ai.busy.value" @click="ai.edit(config)">改</button>
            <button
              class="btn btn--sm"
              :disabled="ai.busy.value || config.id === ai.activeId.value"
              @click="activate(config.id)"
            >
              用它
            </button>
            <button class="btn btn--sm" :disabled="ai.busy.value || !ai.hasKey.value[config.id]" @click="ai.forgetKey(config.id)">
              忘记密钥
            </button>
            <button
              v-if="pendingDelete !== config.id"
              class="btn btn--sm btn--danger"
              :disabled="ai.busy.value"
              @click="askDelete(config.id)"
            >
              删除
            </button>
            <button v-else class="btn btn--sm btn--danger" :disabled="ai.busy.value" @click="confirmDelete(config.id)">
              真删？（再点一次）
            </button>
          </div>
        </li>
      </ul>
    </section>

    <!-- 3 连通性测试 -->
    <section class="card" data-testid="ai-section-test">
      <header class="card__head">
        <h2 class="card__title">连通性测试</h2>
        <p class="card__sub">会真的发两个请求：先拉模型列表，再发一句最小的对话。</p>
      </header>

      <p v-if="!ai.testResult.value && !ai.testError.value && !ai.testing.value" class="empty">
        还没测过。上面存完会自动测一次，也可以随时点「测一下当前配置」。
      </p>
      <p v-if="ai.testing.value" class="hint">正在测……</p>
      <p v-if="ai.testError.value" class="result result--bad" data-testid="ai-test-error">
        没测成：{{ ai.testError.value }}
      </p>
      <div v-if="ai.testResult.value" class="result" :class="`result--${kindTone}`" data-testid="ai-test-result">
        <p class="result__line">{{ ai.testResult.value.message }}</p>
        <p class="result__meta">
          延迟约 {{ ai.testResult.value.latencyMs }} ms · 最小对话{{
            ai.testResult.value.chatOk ? '通过' : '没通过'
          }}
          · 模型列表 {{ ai.testResult.value.models.length }} 个
        </p>
        <p v-if="ai.testResult.value.models.length > 0" class="result__models">
          看到的模型：{{ ai.testResult.value.models.slice(0, 8).join('、') }}
          <span v-if="ai.testResult.value.models.length > 8">…（只显示前 8 个）</span>
        </p>
      </div>
    </section>

    <!-- 桌宠设置（DP-08）：行为开关，改完即时生效 -->
    <section class="card" data-testid="comfy-install-directory">
      <h2 class="card__title">ComfyUI 安装目录</h2>
      <p>{{ installDirectory ?? '自动检测常见安装位置' }}</p>
      <button type="button" :disabled="directoryBusy" @click="updateDirectory('pick')">选择目录…</button>
      <button v-if="installDirectory" type="button" :disabled="directoryBusy" @click="updateDirectory('reset')">恢复自动检测</button>
      <p v-if="directoryError" role="alert">{{ directoryError }}</p>
    </section>
    <PetSection />

    <!-- 4 用量统计 -->
    <section class="card" data-testid="ai-section-usage">
      <header class="card__head">
        <h2 class="card__title">用量统计</h2>
        <p class="card__sub">只统计本机发出的请求；服务商那边的账单以服务商为准。</p>
      </header>

      <p v-if="ai.loadingUsage.value" class="hint">正在读……</p>
      <p v-if="ai.usageError.value" class="result result--bad" data-testid="ai-usage-error">
        用量读不出来：{{ ai.usageError.value }}
      </p>

      <template v-if="ai.usage.value">
        <div class="stats" data-testid="ai-usage-total">
          <div class="stat">
            <p class="stat__num">{{ num(ai.usage.value.overall.requests) }}</p>
            <p class="stat__label">请求次数</p>
          </div>
          <div class="stat">
            <p class="stat__num">{{ num(ai.usage.value.overall.promptTokens) }}</p>
            <p class="stat__label">输入 token</p>
          </div>
          <div class="stat">
            <p class="stat__num">{{ num(ai.usage.value.overall.completionTokens) }}</p>
            <p class="stat__label">输出 token</p>
          </div>
          <div class="stat">
            <p class="stat__num">{{ num(ai.usage.value.overall.totalTokens) }}</p>
            <p class="stat__label">合计 token</p>
          </div>
        </div>

        <p class="hint">
          {{
            ai.usage.value.overall.estimated
              ? '注意：这批数字里有服务端没报 token 的请求，已按字数估算，不是精确值。'
              : '这批数字都来自服务端回报，不是估算值。'
          }}
        </p>

        <h3 class="sub">按配置</h3>
        <p v-if="ai.usage.value.byConfig.length === 0" class="empty">还没有配置，自然也没有用量。</p>
        <table v-else class="table" data-testid="ai-usage-by-config">
          <thead>
            <tr>
              <th>配置</th>
              <th class="num-col">请求</th>
              <th class="num-col">输入 token</th>
              <th class="num-col">输出 token</th>
              <th class="num-col">合计</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in ai.usage.value.byConfig" :key="row.configId">
              <td>{{ row.label }}</td>
              <td class="num-col">{{ num(row.snapshot.requests) }}</td>
              <td class="num-col">{{ num(row.snapshot.promptTokens) }}</td>
              <td class="num-col">{{ num(row.snapshot.completionTokens) }}</td>
              <td class="num-col">{{ num(row.snapshot.totalTokens) }}</td>
            </tr>
          </tbody>
        </table>

        <h3 class="sub">按天（最近 14 天）</h3>
        <p v-if="ai.usage.value.daily.length === 0" class="empty">这几天还没有请求。</p>
        <table v-else class="table" data-testid="ai-usage-daily">
          <thead>
            <tr>
              <th>日期</th>
              <th class="num-col">请求</th>
              <th class="num-col">合计 token</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in ai.usage.value.daily" :key="row.day">
              <td>{{ row.day }}</td>
              <td class="num-col">{{ num(row.snapshot.requests) }}</td>
              <td class="num-col">{{ num(row.snapshot.totalTokens) }}</td>
            </tr>
          </tbody>
        </table>
      </template>
    </section>
  </article>
</template>

<style scoped>
.settings {
  padding: var(--myave-space-6);
  max-width: 900px;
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

.settings__title {
  margin: 0 0 var(--myave-space-2);
  font-family: var(--myave-font-display);
  font-size: var(--myave-text-xl);
  font-weight: var(--myave-font-weight-medium);
  color: var(--myave-text);
}

.settings__lead {
  margin: 0 0 var(--myave-space-5);
  font-size: var(--myave-text-base);
  line-height: var(--myave-leading-body);
  color: var(--myave-text);
}

.card {
  margin-bottom: var(--myave-space-5);
  padding: var(--myave-space-4);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius);
  background: var(--myave-surface);
  box-shadow: var(--myave-shadow-card);
}

.card__head {
  margin-bottom: var(--myave-space-3);
}

.card__title {
  margin: 0 0 var(--myave-space-1);
  font-family: var(--myave-font-display);
  font-size: var(--myave-text-lg);
  color: var(--myave-text);
}

.card__sub {
  margin: 0;
  font-size: var(--myave-text-sm);
  line-height: var(--myave-leading-body);
  color: var(--myave-text-soft);
}

.form {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--myave-space-3);
}

.field {
  display: flex;
  flex-direction: column;
  gap: var(--myave-space-1);
}

.field__label {
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.field__input {
  padding: 8px 10px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-bg);
  color: var(--myave-text);
  font-family: var(--myave-font-body);
  font-size: var(--myave-text-base);
}

.field__input:focus-visible {
  outline: 2px solid var(--myave-focus-ring);
  outline-offset: 1px;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--myave-space-2);
  margin-top: var(--myave-space-3);
}

.btn {
  padding: 7px 14px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
  color: var(--myave-text);
  font-size: var(--myave-text-sm);
  cursor: pointer;
}

.btn:hover:not(:disabled) {
  border-color: var(--myave-primary);
}

.btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.btn--primary {
  background: var(--myave-primary);
  border-color: var(--myave-primary);
  color: var(--myave-primary-fg);
}

.btn--sm {
  padding: 4px 10px;
  font-size: var(--myave-text-xs);
}

.btn--danger {
  color: var(--myave-danger);
  border-color: var(--myave-danger);
}

.hint {
  margin: var(--myave-space-2) 0 0;
  font-size: var(--myave-text-sm);
  line-height: var(--myave-leading-body);
  color: var(--myave-text-soft);
}

.hint--ok {
  color: var(--myave-success);
}

.hint--bad {
  color: var(--myave-danger);
}

.empty {
  margin: 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-text-soft);
}

.list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.row {
  display: flex;
  justify-content: space-between;
  gap: var(--myave-space-3);
  padding: var(--myave-space-2) 0;
  border-top: 1px solid var(--myave-line);
}

.row__main {
  min-width: 0;
}

.row__name {
  margin: 0 0 2px;
  display: flex;
  align-items: center;
  gap: var(--myave-space-2);
  font-size: var(--myave-text-base);
  color: var(--myave-text);
}

.row__meta {
  margin: 0;
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
  word-break: break-all;
}

.row__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--myave-space-1);
  align-items: flex-start;
}

.pill {
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--myave-line);
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.pill--active {
  border-color: var(--myave-primary);
  color: var(--myave-primary);
}

.pill--ok {
  border-color: var(--myave-success);
  color: var(--myave-success);
}

.pill--off {
  border-color: var(--myave-warning);
  color: var(--myave-warning);
}

.result {
  margin: var(--myave-space-2) 0 0;
  padding: var(--myave-space-2) var(--myave-space-3);
  border-left: 3px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
  font-size: var(--myave-text-sm);
  line-height: var(--myave-leading-body);
}

.result--ok {
  border-left-color: var(--myave-success);
}

.result--warn {
  border-left-color: var(--myave-warning);
}

.result--bad {
  border-left-color: var(--myave-danger);
  color: var(--myave-danger);
}

.result__line {
  margin: 0;
  color: var(--myave-text);
}

.result--bad .result__line {
  color: var(--myave-danger);
}

.result__meta,
.result__models {
  margin: var(--myave-space-1) 0 0;
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
  word-break: break-all;
}

.stats {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: var(--myave-space-3);
}

.stat {
  padding: var(--myave-space-3);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
  text-align: center;
}

.stat__num {
  margin: 0;
  font-family: var(--myave-font-mono);
  font-size: var(--myave-text-lg);
  color: var(--myave-text);
}

.stat__label {
  margin: var(--myave-space-1) 0 0;
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.sub {
  margin: var(--myave-space-4) 0 var(--myave-space-1);
  font-size: var(--myave-text-sm);
  font-weight: var(--myave-font-weight-medium);
  color: var(--myave-text-soft);
}

.table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--myave-text-sm);
}

.table th,
.table td {
  padding: 6px 8px;
  border-bottom: 1px solid var(--myave-line);
  text-align: left;
}

.table th {
  font-weight: var(--myave-font-weight-medium);
  color: var(--myave-text-soft);
}

.num-col {
  text-align: right;
  font-family: var(--myave-font-mono);
}
</style>
