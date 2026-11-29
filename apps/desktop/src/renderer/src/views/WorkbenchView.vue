<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  COMFYUI_DEFAULT_ENDPOINT,
  COMFYUI_OFFICIAL_DOWNLOAD,
  GPU_TIER_TEXT,
  WORKBENCH_STATE_TEXT,
  describeDevice
} from '@shared/workbench'
import type {
  CheckpointListResult,
  GpuDevice,
  GpuTier,
  WorkbenchProbe,
  WorkbenchResources,
  WorkflowFileInfo
} from '@shared/workbench'
import { RUNNER_STATE_TEXT } from '@shared/workbench-runner'
import type { RunnerStatus } from '@shared/workbench-runner'
import { trackWorkbenchTask, type WorkbenchTask } from '@renderer/composables/trackWorkbenchTask'
import PromptWorkshop from '@renderer/components/workbench/PromptWorkshop.vue'
import WorkflowDesigner from '@renderer/components/workbench/WorkflowDesigner.vue'
import { defaultDesign, resolveSize, validateDesign } from '@shared/workflow-design'
import type { WorkflowDesignParams } from '@shared/workflow-design'

/**
 * AI 工作台（功能三）—— P5-T01 检测 + P5-T02 引导。
 *
 * 这一页只回答一个问题：「我现在能不能出图？不能的话卡在哪、下一步干什么？」
 * 四种状态各有对应界面（未安装 / 未启动 / 就绪 / 异常），**任何状态都不白屏**。
 *
 * 三条克制：
 *   · 软件**不替你安装、不静默下载**：只给官方入口 + 「重新检测」；
 *   · 探测不阻塞启动：页面挂载后才探，且探测在主进程里做；
 *   · 探测结论如实说：装了但没启动就说"没启动"，不笼统说"未就绪"。
 */

const probe = ref<WorkbenchProbe | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)
const notice = ref<string | null>(null)

onMounted(() => {
  void refresh()
  void refreshProcess()
  void loadResources()
  // 顺手读一次模型清单：读不到也只是表单里没得选，不影响别的
  void loadModels()
})

async function refresh(): Promise<void> {
  loading.value = true
  error.value = null
  notice.value = null
  try {
    if (!window.myave) {
      error.value = '应用接口没准备好（preload 未加载）'
      return
    }
    const result = await window.myave.workbenchProbe()
    if (result.ok) {
      probe.value = result.probe
      onProbeReady()
    } else {
      error.value = result.error
    }
  } catch (err: unknown) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

/** 打开官方下载页（地址由主进程白名单决定，界面传不了 URL） */
async function openDownload(): Promise<void> {
  if (!window.myave) return
  const result = await window.myave.workbenchOpenDownload()
  notice.value = result.ok ? '已在浏览器里打开官方下载页。装完回到这里点「重新检测」。' : result.error
}

/** 当前状态的文案（没有探测结果时给一句实话，不留白） */
/* ── P5-T06 资源与 GPU ──────────────────────────────────────
 * GPU 信息只在 ComfyUI 就绪时读得到（/system_stats）；读不到就说读不到，不猜档位。
 */
const gpuDevices = ref<GpuDevice[]>([])
const gpuTierValue = ref<GpuTier | null>(null)
const gpuDetail = ref<string | null>(null)
const gpuBusy = ref(false)

async function loadGpu(): Promise<void> {
  gpuBusy.value = true
  gpuDetail.value = null
  try {
    if (!window.myave) return
    const result = await window.myave.workbenchGpu()
    if (result.ok) {
      gpuDevices.value = result.devices
      gpuTierValue.value = result.tier
      gpuDetail.value = result.detail
    } else {
      gpuDevices.value = []
      gpuTierValue.value = null
      gpuDetail.value = result.error
    }
  } catch (err: unknown) {
    gpuDetail.value = err instanceof Error ? err.message : String(err)
  } finally {
    gpuBusy.value = false
  }
}

/** 探测到就绪时顺手读一次 GPU（读不到也不影响别的） */
function onProbeReady(): void {
  if (probe.value?.state === 'ready') void loadGpu()
}

const tierText = computed(() => (gpuTierValue.value ? GPU_TIER_TEXT[gpuTierValue.value] : null))

const stateText = computed(() => {
  const current = probe.value
  if (!current) return null
  return WORKBENCH_STATE_TEXT[current.state]
})

/** 状态徽章 */
const stateTone = computed(() => {
  switch (probe.value?.state) {
    case 'ready':
      return 'ok'
    case 'not-running':
    case 'not-installed':
      return 'warn'
    default:
      return 'bad'
  }
})

/** 一句话结论（含安装路径） */
const summary = computed(() => {
  const current = probe.value
  if (!current) return ''
  const text = WORKBENCH_STATE_TEXT[current.state]
  return `${text.title}。${current.detail}`
})

/* ── P5-T05 出图任务 ────────────────────────────────────────
 * 工作流用**你自己在 ComfyUI 里导出的 API 格式 JSON**（软件不自带模型与提示词）。
 * 流程：选文件（主进程读）→ 提交（token）→ 每 2 秒查一次状态 → 显示输出文件名。
 */
const workflow = ref<WorkflowFileInfo | null>(null)
const workflowToken = ref<string | null>(null)
const submitting = ref(false)
const promptId = ref<string | null>(null)
const tasks = ref<WorkbenchTask[]>([])
const activeTask = computed(() => tasks.value.find(task => task.promptId === promptId.value))
const history = computed(() => activeTask.value?.history)
const taskError = ref<string | null>(null)
const trackers: Array<() => void> = []
let disposed = false
onBeforeUnmount(() => {
  disposed = true
  for (const stop of trackers) stop()
})

/* ── 工作流设计（docs/workflow-spec.md 第 3、4 节） ─────────────
 *
 * 参数全在渲染层持有，提交时整包递给主进程再校验一遍（渲染层不是可信边界）。
 * 三条要点：
 *   · 尺寸跟随显存档位，但**只跟预设**：用户自己填的 custom 数字绝不覆盖；
 *   · 模型清单要不到时**不内置默认模型名** —— 那名字在他机器上大概率不存在；
 *   · `designUsable` 同时决定"能不能提交"和"要不要把设计当覆盖传下去"。
 */
const designParams = ref<WorkflowDesignParams>(defaultDesign())
const models = ref<CheckpointListResult | null>(null)
const modelsBusy = ref(false)

/** 显存档位；读不到就按最保守的一档（低显存优先"跑得动"） */
const tier = computed<'none' | 'low' | 'mid' | 'high'>(() => gpuTierValue.value ?? 'low')

watch(tier, (next) => {
  if (designParams.value.preset === 'custom') return
  const size = resolveSize(designParams.value, next)
  if (size.width === designParams.value.width && size.height === designParams.value.height) return
  designParams.value = { ...designParams.value, ...size }
})

/**
 * 设计器上报的是**补丁**，不是整份参数。
 * 合并基于这里当前的 `designParams` —— 这样同一 tick 内连改几个字段也不会互相覆盖。
 */
function onDesignPatch(fields: Partial<WorkflowDesignParams>): void {
  designParams.value = { ...designParams.value, ...fields }
  taskError.value = null
}

async function loadModels(): Promise<void> {
  modelsBusy.value = true
  try {
    if (!window.myave) return
    const list = await window.myave.workbenchModels()
    models.value = list
    // 只有一个模型、而且还没填过：顺手填进输入框（只是省一次输入，不是替他决定）
    if (designParams.value.checkpoint === '' && list.files.length === 1) {
      designParams.value = { ...designParams.value, checkpoint: list.files[0] }
    }
  } catch {
    models.value = null
  } finally {
    modelsBusy.value = false
  }
}

/** 设计参数够不够搭一张图（也决定提交时要不要把它当覆盖传下去） */
const designUsable = computed(() => validateDesign(designParams.value).ok)

async function pickWorkflow(): Promise<void> {
  taskError.value = null
  try {
    if (!window.myave) return
    const result = await window.myave.workbenchPickWorkflow()
    if (!result.ok) {
      if (!result.error.includes('已取消')) taskError.value = result.error
      return
    }
    workflow.value = result.info
    workflowToken.value = result.token
    promptId.value = null
    /*
     * 把他自己那份图里读得出的参数填进设计表单（读不到的字段保持原样）。
     * 这样"选文件 → 微调 → 提交"能连起来，不用手抄一遍模型名。
     */
    if (result.info.design && Object.keys(result.info.design).length > 0) {
      designParams.value = { ...designParams.value, ...result.info.design }
      const coverage = result.info.coverage
      notice.value =
        coverage === undefined
          ? '已读回这份工作流的参数。'
          : `已读回这份工作流的参数（认得出 ${coverage.found}/${coverage.total} 个环节：${coverage.labels.join('、')}）。`
    }
  } catch (err: unknown) {
    taskError.value = err instanceof Error ? err.message : String(err)
  }
}

/* ── 提示词工坊（P5-T04） ─────────────────────────────────────
 * 工坊只负责拼词；拼好的正/负提示词放在这里，提交时一路带到主进程，
 * 由 `applyPromptPatch()` 写进工作流的文本节点。
 * 不清空：同一条提示词往往要配不同工作流多试几次。
 */
const promptPatch = ref<{ positive: string; negative: string } | null>(null)

function onWorkshopApply(payload: { positive: string; negative: string }): void {
  promptPatch.value = payload
  taskError.value = null
  notice.value = `提示词已就绪（正面 ${payload.positive.length} 字、负面 ${payload.negative.length} 字），提交时会写进工作流的文本节点。`
}

/* ── 工作流设计的状态在 pickWorkflow 之前声明（下面会用到） ── */


async function submit(): Promise<void> {
  const token = workflowToken.value
  /*
   * 两路来源：选了文件，或者设计参数够用。
   * 都没准备就明说，别让用户点一个永远失败按钮还猜原因。
   */
  if (!token && !designUsable.value) {
    taskError.value = '先选一份工作流文件，或者把上面「工作流设计」填完整（至少要有模型）。'
    return
  }
  taskError.value = null
  submitting.value = true
  try {
    if (!window.myave) return
    /*
     * 一起递过去：
     *   · 有文件 → token 带上，设计参数作为覆盖（只改表单覆盖的字段）；
     *   · 没文件 → 只有 design，主进程会现搭一份最小图；
     *   · prompt（工坊）最后写，优先级最高。
     * 设计参数不完整时不传 —— 那种情况下"只提交文件"才是用户的本意。
     */
    const payload: {
      token?: string
      prompt?: { positive?: string; negative?: string }
      design?: WorkflowDesignParams
    } = {}
    if (token) payload.token = token
    if (designUsable.value) payload.design = designParams.value
    if (promptPatch.value) payload.prompt = promptPatch.value

    const result = await window.myave.workbenchSubmit(payload)
    if (!result.ok) {
      taskError.value = result.error
      return
    }
    if (disposed) return
    const task = reactive<WorkbenchTask>({
      promptId: result.result.promptId,
      workflowName: workflow.value?.name ?? '（工作流设计现搭）',
      submittedAt: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      history: null,
      images: [],
      loadingImages: false,
      notice: null,
      error: null
    })
    tasks.value.unshift(task)
    promptId.value = task.promptId
    trackers.push(trackWorkbenchTask(task, window.myave))
    if (workflowToken.value === token) {
      workflowToken.value = null
      workflow.value = null
    }
  } catch (err: unknown) {
    taskError.value = err instanceof Error ? err.message : String(err)
  } finally {
    submitting.value = false
  }
}

const canSubmit = computed(
  () =>
    probe.value?.state === 'ready' &&
    (workflowToken.value !== null || designUsable.value) &&
    !submitting.value
)

const taskLine = computed(() => {
  const current = history.value
  if (activeTask.value?.error) return activeTask.value.error
  if (!current) return promptId.value ? '已提交，等待排队……' : ''
  if (current.status === 'pending') return '队列里还没轮到（或者正在画）……'
  if (current.status === 'error') return `这次没画成：${current.errorDetail ?? '对方没给原因'}`
  return `画好了：${current.outputs.length} 个输出文件`
})

/* ── P5-T03 出图结果预览 ────────────────────────────────────
 * 图由主进程取回来落盘，界面只拿 `myave-output://image/<ref>`（CSP 已放行）。
 * 取不到的图**如实计数**，不静默丢、也不给一张破图占位。
 */
/* ── P5-T06 资源目录 ────────────────────────────────────────
 * 只回答"该放哪、现在有没有、有几个文件"；不扫全盘、不递归、不下载。
 */
const resources = ref<WorkbenchResources | null>(null)
const resourcesBusy = ref(false)

async function loadResources(): Promise<void> {
  resourcesBusy.value = true
  try {
    if (!window.myave) return
    const result = await window.myave.workbenchResources()
    if (result.ok) resources.value = result.resources
  } catch {
    // 读不到就保持原样（下面还有一段通用说明顶着）
  } finally {
    resourcesBusy.value = false
  }
}

/* ── P5-T07 进程管理 ────────────────────────────────────────
 * 只做壳侧启停：拉起的永远是本机装的那个 ComfyUI。
 * 状态里的 running 只代表「进程活着」，端口是否就绪仍以 P5-T01 的探测为准。
 */
const runnerStatus = ref<RunnerStatus | null>(null)
const runnerBusy = ref(false)
const runnerNotice = ref<string | null>(null)

async function refreshProcess(): Promise<void> {
  runnerBusy.value = true
  try {
    if (!window.myave) return
    const result = await window.myave.workbenchProcessStatus()
    if (result.ok) runnerStatus.value = result.status
    else runnerNotice.value = result.error
  } catch (err: unknown) {
    runnerNotice.value = err instanceof Error ? err.message : String(err)
  } finally {
    runnerBusy.value = false
  }
}

async function startProcess(): Promise<void> {
  runnerBusy.value = true
  runnerNotice.value = null
  try {
    if (!window.myave) return
    const result = await window.myave.workbenchProcessStart()
    if (result.ok) {
      runnerStatus.value = result.status
      runnerNotice.value = '已经拉起来了。等十几秒，再点「重新检测」看端口通没通。'
      // 800ms 后主进程会把状态改成 running，这里再读一次
      window.setTimeout(() => void refreshProcess(), 1200)
    } else {
      runnerNotice.value = result.error
      void refreshProcess()
    }
  } catch (err: unknown) {
    runnerNotice.value = err instanceof Error ? err.message : String(err)
  } finally {
    runnerBusy.value = false
  }
}

async function stopProcess(): Promise<void> {
  runnerBusy.value = true
  runnerNotice.value = null
  try {
    if (!window.myave) return
    const result = await window.myave.workbenchProcessStop()
    if (result.ok) {
      runnerStatus.value = result.status
      runnerNotice.value = '已发停止信号。'
    } else {
      runnerNotice.value = result.error
    }
  } catch (err: unknown) {
    runnerNotice.value = err instanceof Error ? err.message : String(err)
  } finally {
    runnerBusy.value = false
  }
}

async function openLog(): Promise<void> {
  if (!window.myave) return
  const result = await window.myave.workbenchOpenLog()
  if (!result.ok) runnerNotice.value = result.error
}

const runnerText = computed(() => (runnerStatus.value ? RUNNER_STATE_TEXT[runnerStatus.value.state] : null))
const canStartProcess = computed(() => {
  const state = runnerStatus.value?.state
  return !runnerBusy.value && (state === 'idle' || state === 'stopped' || state === 'crashed')
})
const canStopProcess = computed(() => {
  const state = runnerStatus.value?.state
  return !runnerBusy.value && (state === 'running' || state === 'starting')
})
const runnerTone = computed(() => {
  switch (runnerStatus.value?.state) {
    case 'running':
      return 'ok'
    case 'crashed':
    case 'unsupported':
      return 'bad'
    default:
      return 'warn'
  }
})
</script>

<template>
  <article class="wb">
    <p class="module__badge" data-status="已实现：ComfyUI 检测 / 安装引导 / 工作流设计 / 提示词工坊 / 出图任务与预览 / GPU 档位 / 进程管理 / 资源目录 / 模型清单">
      已实现：ComfyUI 检测 / 安装引导 / 工作流设计 / 提示词工坊 / 出图任务与预览 / GPU 档位 / 进程管理 / 资源目录 / 模型清单
    </p>
    <h1 class="wb__title">AI 工作台</h1>
    <p class="wb__lead">
      工作台是把你接到「本机 ComfyUI」上的入口。软件不会替你安装，也不会静默下载任何东西 ——
      这里只负责「探一探装没装、跑没跑」，以及告诉你怎么装。
    </p>

    <p v-if="error" class="wb__error" role="alert" data-testid="workbench-error">{{ error }}</p>
    <p v-if="notice" class="wb__notice" data-testid="workbench-notice">{{ notice }}</p>

    <section class="card" data-testid="workbench-status">
      <header class="card__head">
        <h2 class="card__title">检测结果</h2>
        <span v-if="stateText" class="card__badge" :class="`card__badge--${stateTone}`" data-testid="workbench-state">
          {{ stateText.title }}
        </span>
      </header>

      <p v-if="loading && probe === null" class="wb__hint">正在探测 ComfyUI……</p>
      <p v-else-if="probe === null" class="wb__hint">还没探测过。点下面的「重新检测」试一次。</p>

      <template v-else>
        <p class="wb__summary" data-testid="workbench-summary">{{ summary }}</p>
        <p class="wb__hint" data-testid="workbench-next">{{ stateText.hint }}</p>

        <dl class="facts">
          <div class="facts__row">
            <dt>探测地址</dt>
            <dd>{{ probe.endpoint }}</dd>
          </div>
          <div class="facts__row">
            <dt>本机安装</dt>
            <dd>{{ probe.installed ? (probe.installPath ?? '找到了（路径未记录）') : '没找到（也可能是装在别处）' }}</dd>
          </div>
          <div class="facts__row">
            <dt>耗时</dt>
            <dd>{{ probe.latencyMs }} 毫秒</dd>
          </div>
          <div v-if="probe.state === 'ready'" class="facts__row">
            <dt>版本 / 设备</dt>
            <dd>{{ probe.version ?? '未知版本' }} · {{ probe.devices ?? 0 }} 个设备</dd>
          </div>
        </dl>

        <p v-if="probe.state === 'ready'" class="wb__ready" data-testid="workbench-ready">
          现在可以出图了：在下面的「出图任务」里选一份工作流文件，就能提交、看状态、看输出文件名。
        </p>
      </template>

      <div class="actions">
        <button type="button" class="wb__btn wb__btn--primary" :disabled="loading" data-testid="workbench-refresh" @click="refresh">
          {{ loading ? '正在探测…' : '重新检测' }}
        </button>
        <button v-if="probe?.state !== 'ready'" type="button" class="wb__btn" data-testid="workbench-download" @click="openDownload">
          打开官方下载页
        </button>
      </div>
    </section>

    <!-- P5-T07：进程管理 -->
    <section class="card" data-testid="workbench-process">
      <header class="card__head">
        <h2 class="card__title">进程管理</h2>
        <span v-if="runnerText" class="card__badge" :class="`card__badge--${runnerTone}`" data-testid="workbench-process-state">
          {{ runnerText.title }}
        </span>
      </header>

      <p v-if="runnerText" class="wb__summary" data-testid="workbench-process-detail">{{ runnerStatus?.detail }}</p>
      <p v-else class="wb__hint">还没读到进程状态。点「刷新状态」试一次。</p>
      <p v-if="runnerNotice" class="wb__notice" data-testid="workbench-process-notice">{{ runnerNotice }}</p>

      <dl v-if="runnerStatus" class="facts">
        <div v-if="runnerStatus.commandName" class="facts__row">
          <dt>拉起的程序</dt>
          <dd>{{ runnerStatus.commandName }}</dd>
        </div>
        <div class="facts__row">
          <dt>日志</dt>
          <dd>{{ runnerStatus.logName ?? '还没生成' }}</dd>
        </div>
        <div class="facts__row">
          <dt>自动重试</dt>
          <dd>{{ runnerStatus.restartsLeft > 0 ? '还剩 1 次（崩溃后只试一次）' : '已经用掉了' }}</dd>
        </div>
      </dl>

      <div class="actions">
        <button type="button" class="wb__btn wb__btn--primary" :disabled="!canStartProcess" data-testid="workbench-process-start" @click="startProcess">
          启动 ComfyUI
        </button>
        <button type="button" class="wb__btn" :disabled="!canStopProcess" data-testid="workbench-process-stop" @click="stopProcess">
          停止
        </button>
        <button type="button" class="wb__btn" data-testid="workbench-process-log" @click="openLog">打开日志</button>
        <button type="button" class="wb__btn" :disabled="runnerBusy" data-testid="workbench-process-refresh" @click="refreshProcess">
          {{ runnerBusy ? '读取中…' : '刷新状态' }}
        </button>
      </div>

      <p class="wb__hint">
        说明：这里拉起的永远是**你自己装的那个** ComfyUI（本软件不带内核、不下载东西）。
        装了但没在跑时，应用启动会顺手拉起它；退出应用会一并收掉。它要是自己崩了，只自动重试一次 ——
        再不成就停下来等你手点，绝不无限重启。
      </p>
    </section>

    <section class="card">
      <h2 class="card__title">装在哪</h2>
      <p class="wb__hint">
        软件会在几个常见位置找 ComfyUI 桌面版（比如 <code>%LOCALAPPDATA%\Programs</code> 下面）。
        装在其他位置时，请在 <RouterLink to="/settings">设置中心</RouterLink> 选择 ComfyUI 安装目录。
      </p>
      <p class="wb__hint">
        官方下载入口：<code>{{ COMFYUI_OFFICIAL_DOWNLOAD }}</code>（只认官方，不带第三方镜像）。
        默认端口 <code>{{ COMFYUI_DEFAULT_ENDPOINT }}</code>。
      </p>
    </section>

    <!--
      工作流设计（docs/workflow-spec.md 第 3、4 节）：
      放在工坊前面 —— 顺序就是"先定怎么画，再定画什么"。
    -->
    <WorkflowDesigner
      :params="designParams"
      :models="models"
      :models-busy="modelsBusy"
      :tier="tier"
      @patch="onDesignPatch"
      @refresh-models="loadModels"
    />

    <!-- P5-T04：提示词工坊（内嵌在生图流程里，拼完直接送进下面的出图任务） -->
    <PromptWorkshop
      :can-apply="probe?.state === 'ready'"
      :workflow-name="workflow?.name ?? null"
      @apply="onWorkshopApply"
    />

    <!-- P5-T05：出图任务 -->
    <section class="card" data-testid="workbench-task">
      <header class="card__head">
        <h2 class="card__title">出图任务</h2>
        <p class="wb__hint">
          两条路都行：<strong>什么都不选，直接用上面的「工作流设计」</strong>（软件自己搭一份最小文生图工作流）；
          或者选一份你在 ComfyUI 里导出的「API 格式」工作流，设计参数会覆盖它对应的节点，其余节点一个不动。
          软件不自带模型；提示词在工坊拼好送来，写进文本节点时只换 text。
        </p>
      </header>

      <p v-if="probe?.state !== 'ready'" class="wb__hint" data-testid="workbench-task-blocked">
        现在还不能提交：ComfyUI 没就绪（见上面的检测结果）。可以先选好工作流文件，等它跑起来再提交。
      </p>

      <p v-if="taskError" class="wb__error" role="alert" data-testid="workbench-task-error">{{ taskError }}</p>

      <dl class="facts">
        <div class="facts__row">
          <dt>工作流</dt>
          <dd>
            <span v-if="workflow">{{ workflow.name }}（{{ workflow.nodeCount }} 个节点）</span>
            <span v-else>还没选</span>
          </dd>
        </div>
        <div v-if="promptId" class="facts__row">
          <dt>任务号</dt>
          <dd>{{ promptId }}</dd>
        </div>
        <div v-if="taskLine" class="facts__row">
          <dt>状态</dt>
          <dd data-testid="workbench-task-status">{{ taskLine }}</dd>
        </div>
        <div v-if="history?.outputs.length" class="facts__row">
          <dt>输出文件</dt>
          <dd data-testid="workbench-task-outputs">{{ history.outputs.join('、') }}</dd>
        </div>
      </dl>

      <div class="actions">
        <button type="button" class="wb__btn" :disabled="submitting" data-testid="workbench-pick" @click="pickWorkflow">
          选择工作流…
        </button>
        <button type="button" class="wb__btn wb__btn--primary" :disabled="!canSubmit" data-testid="workbench-submit" @click="submit">
          {{ submitting ? '提交中…' : '提交任务' }}
        </button>
      </div>
      <p class="wb__hint">
        说明：选工作流 → 提交 → 每 2 秒查一次状态；画完会**自动把图取回来显示在下面**。
        取回来的图存在本机（关了 ComfyUI 也能回看），地址走自定义协议，界面读不到盘上别的文件。
      </p>

      <div v-if="activeTask?.loadingImages" class="wb__hint" data-testid="workbench-outputs-loading">正在把图取回来……</div>
      <div v-if="activeTask?.images.length" class="shots" data-testid="workbench-outputs">
        <figure v-for="image in activeTask.images" :key="image.url" class="shots__item">
          <img class="shots__img" :src="image.url" :alt="image.name" />
          <figcaption class="shots__cap">
            {{ image.name }}
            <span v-if="image.width && image.height"> · {{ image.width }}×{{ image.height }}</span>
          </figcaption>
        </figure>
      </div>
      <p v-if="activeTask?.notice" class="wb__hint" data-testid="workbench-outputs-notice">{{ activeTask.notice }}</p>

      <div v-if="tasks.length > 0" class="tasks" data-testid="workbench-tasks">
        <p class="wb__hint">本次运行提交过的任务（ComfyUI 接口没有"列出全部历史"，所以这里只记这次开着的这一批）：</p>
        <ul class="tasks__list">
          <li v-for="task in tasks" :key="task.promptId" class="tasks__row">
            <span class="tasks__time">{{ task.submittedAt }}</span>
            <button type="button" class="wb__btn" :aria-pressed="promptId === task.promptId" @click="promptId = task.promptId">{{ task.workflowName }}</button>
            <span class="tasks__status" :class="`tasks__status--${task.history?.status ?? 'pending'}`">
              {{ task.error ? '查询中断' : task.history?.status === 'completed' ? '画好了' : task.history?.status === 'error' ? '失败' : '排队中' }}
            </span>
            <span v-if="task.history?.outputs.length" class="tasks__out">{{ task.history.outputs.join('、') }}</span>
          </li>
        </ul>
      </div>
    </section>

    <!-- P5-T06：资源与 GPU -->
    <section class="card" data-testid="workbench-resources">
      <h2 class="card__title">资源与显卡</h2>
      <p class="wb__hint">
        模型与工作流都在「ComfyUI 自己的目录」里（模型通常放在它的 <code>models</code> 子目录下）。
        本软件不管理这些文件，也**不随包分发任何模型权重** —— 需要什么模型请自行下载放进 ComfyUI。
        上面「本机安装」那一行如果是空的，说明软件没在常见位置找到 ComfyUI，可以在设置中心选择安装目录。
      </p>

      <dl class="facts">
        <div class="facts__row">
          <dt>显卡档位</dt>
          <dd data-testid="workbench-gpu-tier">
            <span v-if="tierText">{{ tierText.label }} —— {{ tierText.hint }}</span>
            <span v-else>还没读到（ComfyUI 没就绪，或对方不报设备）</span>
          </dd>
        </div>
        <div v-for="(device, index) in gpuDevices" :key="index" class="facts__row">
          <dt>设备 {{ index + 1 }}</dt>
          <dd>{{ describeDevice(device) }}</dd>
        </div>
        <div v-if="gpuDetail" class="facts__row">
          <dt>说明</dt>
          <dd>{{ gpuDetail }}</dd>
        </div>
      </dl>

      <ul v-if="resources" class="todo" data-testid="workbench-resources-lines">
        <li v-for="(line, index) in resources.lines" :key="index">{{ line }}</li>
      </ul>

      <div class="actions">
        <button type="button" class="wb__btn" :disabled="gpuBusy || probe?.state !== 'ready'" data-testid="workbench-gpu-refresh" @click="loadGpu">
          {{ gpuBusy ? '正在读…' : '重新读显卡' }}
        </button>
        <button type="button" class="wb__btn" :disabled="resourcesBusy" data-testid="workbench-resources-refresh" @click="loadResources">
          {{ resourcesBusy ? '正在读…' : '重新读资源目录' }}
        </button>
      </div>
    </section>

    <section class="card">
      <h2 class="card__title">这一页还没做的</h2>
      <ul class="todo">
        <li>跨重启的历史记录（图已经存下来了，但列表还是"这次开着的这一批"）</li>
        <li>内嵌 ComfyUI 画布与小人助手（P5-T03）</li>
        <li>工作流设计只覆盖文生图一条链路：图生图、放大修复、ControlNet、LoRA 混合仍是"去 ComfyUI 里搭好再导入"</li>
        <li>T1 / T2 两档模板的预置（模型清单与默认参数要真机实测后定稿，见规格书第 9 节）</li>
      </ul>
    </section>
  </article>
</template>

<style scoped>
/* 颜色全走令牌；本文件没有字面色值 */
.wb {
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

.wb__title {
  margin: 0 0 var(--myave-space-2);
  font-family: var(--myave-font-display);
  font-size: var(--myave-text-xl);
  color: var(--myave-text);
}

.wb__lead {
  margin: 0 0 var(--myave-space-4);
  font-size: var(--myave-text-base);
  line-height: var(--myave-leading-body);
  color: var(--myave-text);
}

.card {
  margin-bottom: var(--myave-space-4);
  padding: var(--myave-space-4);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius);
  background: var(--myave-surface);
  box-shadow: var(--myave-shadow-card);
}

.card__head {
  display: flex;
  align-items: center;
  gap: var(--myave-space-2);
  margin-bottom: var(--myave-space-2);
}

.card__title {
  margin: 0;
  font-family: var(--myave-font-display);
  font-size: var(--myave-text-lg);
  color: var(--myave-text);
}

.card__badge {
  padding: 1px 8px;
  border: 1px solid var(--myave-line);
  border-radius: 999px;
  font-size: var(--myave-text-xs);
}

.card__badge--ok {
  border-color: var(--myave-success);
  color: var(--myave-success);
}

.card__badge--warn {
  border-color: var(--myave-warning);
  color: var(--myave-warning);
}

.card__badge--bad {
  border-color: var(--myave-danger);
  color: var(--myave-danger);
}

.wb__summary {
  margin: 0 0 var(--myave-space-1);
  font-size: var(--myave-text-base);
  color: var(--myave-text);
}

.wb__hint {
  margin: var(--myave-space-1) 0;
  font-size: var(--myave-text-sm);
  line-height: var(--myave-leading-body);
  color: var(--myave-text-soft);
}

.wb__error {
  margin: 0 0 var(--myave-space-2);
  font-size: var(--myave-text-sm);
  color: var(--myave-danger);
}

.wb__notice {
  margin: 0 0 var(--myave-space-2);
  font-size: var(--myave-text-sm);
  color: var(--myave-success);
}

.wb__ready {
  margin: var(--myave-space-2) 0 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-success);
}

.facts {
  margin: var(--myave-space-2) 0 0;
}

.facts__row {
  display: flex;
  gap: var(--myave-space-2);
  padding: 2px 0;
  font-size: var(--myave-text-sm);
}

.facts__row dt {
  min-width: 110px;
  color: var(--myave-text-soft);
}

.facts__row dd {
  margin: 0;
  color: var(--myave-text);
  word-break: break-all;
}

.actions {
  display: flex;
  gap: var(--myave-space-2);
  margin-top: var(--myave-space-3);
}

.wb__btn {
  padding: 6px 14px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
  color: var(--myave-text);
  font-size: var(--myave-text-sm);
  cursor: pointer;
}

.wb__btn--primary {
  border-color: var(--myave-primary);
  background: var(--myave-primary);
  color: var(--myave-primary-fg);
}

.wb__btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.tasks {
  margin-top: var(--myave-space-3);
  padding-top: var(--myave-space-2);
  border-top: 1px solid var(--myave-line);
}

/* 出图结果（P5-T03）：缩略图按容器宽度自动排，点开看大图交给系统查看器（不自己做灯箱） */
.shots {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  gap: var(--myave-space-3);
  margin-top: var(--myave-space-3);
}

.shots__item {
  margin: 0;
  padding: var(--myave-space-2);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
}

.shots__img {
  display: block;
  width: 100%;
  height: auto;
  border-radius: var(--myave-radius-sm);
}

.shots__cap {
  margin-top: var(--myave-space-1);
  font-family: var(--myave-font-mono);
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
  word-break: break-all;
}

.tasks__list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.tasks__row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--myave-space-2);
  align-items: baseline;
  padding: 3px 0;
  border-bottom: 1px solid var(--myave-line);
  font-size: var(--myave-text-sm);
}

.tasks__time {
  font-family: var(--myave-font-mono);
  color: var(--myave-text-soft);
  min-width: 64px;
}

.tasks__name {
  flex: 1;
  color: var(--myave-text);
}

.tasks__status {
  color: var(--myave-text-soft);
}

.tasks__status--completed {
  color: var(--myave-success);
}

.tasks__status--error {
  color: var(--myave-danger);
}

.tasks__status--pending {
  color: var(--myave-warning);
}

.tasks__out {
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
  word-break: break-all;
}

.todo {
  margin: 0;
  padding-left: 18px;
  font-size: var(--myave-text-sm);
  color: var(--myave-text-soft);
}
</style>
