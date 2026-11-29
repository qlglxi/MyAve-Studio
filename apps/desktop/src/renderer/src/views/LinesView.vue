<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import ModulePage from './ModulePage.vue'
import SubtitleImport from '@renderer/components/SubtitleImport.vue'
import LinesAnalysis from '@renderer/components/LinesAnalysis.vue'
import { useLineSearch, type LineSearchFilters } from '@renderer/composables/useLineSearch'
import {
  LINE_QUERY_MAX_LENGTH,
  LINE_SERIES_LABELS,
  LINES_SERIES,
  describeSeries,
  formatTimeline
} from '@shared/lines'
import type { LineSearchHit, LineSeries } from '@shared/lines'
import { describeShotMissing } from '@shared/lines-shot'
import type { LineShotFrame, LineShotFrames, LineShotState } from '@shared/lines-shot'
import { linesApi } from '@renderer/theme/lines-api'
import LinesBrowse from '@renderer/components/LinesBrowse.vue'
import type { ExportFormat } from '@shared/lines-export'

/**
 * 台词剧情库 · 台词检索（P3-T02 的界面半）
 *
 * 这一页只做四件事：收条件（词 + 季 / 集 / 角色）、调白名单通道、把结果如实摊开、翻页。
 * 检索怎么算、FTS5 还是降级 LIKE、命中区间在哪 —— 全在 main/data/lines.ts，这一页不重写。
 *
 * 三条不许破的规矩：
 *   1. 只通过 preload 的 `searchLines(条件对象)` 说话，**没有 SQL、没有路径**；
 *   2. 颜色只用 --myave-* 令牌，本文件不出现任何字面色值；
 *   3. 画面（P3-T03）只在**主人点开**并且**帧图目录配好**时才画；拿不到图就按原因写一句人话，
 *      绝不把可能为空的 shot 直接当图片地址渲染（那样就是破图）。
 *
 * 文案全是大白话（主人不做编程）。
 */

const state = useLineSearch()

/**
 * 两种用法：检索（P3-T02）与浏览（P3-T06 的四视图）。
 * 浏览不是另一条路由 —— 任务书要求的落点就是「台词库页浏览模式切换」。
 */
const searchMode = ref<'search' | 'browse'>('search')

/** 筛选框里的原始输入：季用空串表示「全部」，集数 / 角色也允许空着 */
const seriesInput = ref<'' | LineSeries>('')
const episodeInput = ref('')
const characterInput = ref('')

/** 筛选框本身填得不对（比如集数填了 2.5）时的提示；与"请求失败"分开显示 */
const filterError = ref<string | null>(null)

/** 把三个筛选框读成一份结构化条件；填得不对就返回 null 并给一句人话 */
function readFilters(): LineSearchFilters | null {
  filterError.value = null

  const rawEpisode = episodeInput.value.trim()
  let episodeNo: number | null = null
  if (rawEpisode !== '') {
    // 只认纯数字：'3abc'、'2.5' 一律当没填好，不偷偷取整
    if (!/^\d+$/.test(rawEpisode)) {
      filterError.value = '集数只能填 1、2、3 这样的整数；不想筛就留空。'
      return null
    }
    const parsed = Number(rawEpisode)
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      filterError.value = '集数要从 1 起（两季都各自从第 1 集数）。'
      return null
    }
    episodeNo = parsed
  }

  let characterId: number | null = null
  if (characterInput.value !== '') {
    characterId = Number(characterInput.value)
    if (!Number.isSafeInteger(characterId) || characterId < 1) {
      filterError.value = '角色筛选没认出来，重新选一次试试。'
      return null
    }
  }

  return {
    series: seriesInput.value === '' ? null : seriesInput.value,
    episodeNo,
    characterId
  }
}

function onSearch(): void {
  const next = readFilters()
  if (!next) return
  void state.search(next)
}

/** 清空条件：词、三个筛选、结果和错误一起回到"还没搜" */
function onReset(): void {
  seriesInput.value = ''
  episodeInput.value = ''
  characterInput.value = ''
  filterError.value = null
  state.reset()
}

/** 桌宠点了气泡 → 主进程把这条台词发过来，这里把界面定位过去 */
let unsubscribeReveal: (() => void) | null = null

onMounted(() => {
  void state.loadCharacters()
  void loadShotState()
  unsubscribeReveal = window.myave?.onLinesReveal?.((payload) => {
    // 切回检索、把关键词与筛选设成"这一条所在的集"，再搜一次
    searchMode.value = 'search'
    state.query.value = payload.text
    seriesInput.value = payload.series === 'mygo' || payload.series === 'avemujica' ? payload.series : ''
    episodeInput.value = String(payload.episodeNo)
    void state.search({
      series: seriesInput.value === '' ? null : seriesInput.value,
      episodeNo: payload.episodeNo,
      characterId: null
    })
  }) ?? null
})

onBeforeUnmount(() => {
  unsubscribeReveal?.()
  unsubscribeReveal = null
})

/**
 * 导出（P3-T07）：把**当前筛选**下的台词导成 txt / csv。
 * 只递「格式 + 条件」，路径由主进程的保存对话框决定 —— 界面说不出「写到哪」。
 */
const exporting = ref(false)
const exportNote = ref<string | null>(null)
const exportError = ref<string | null>(null)

async function onExport(format: ExportFormat): Promise<void> {
  const filters = readFilters()
  if (!filters) return
  exporting.value = true
  exportNote.value = null
  exportError.value = null
  try {
    const result = await linesApi.exportLines({
      format,
      request: { query: state.query.value.trim(), ...filters }
    })
    if (result.ok) {
      exportNote.value =
        `已导出 ${result.count} 条到 ${result.filePath}` +
        (result.truncated ? '（达到上限，后面的没有导出）' : '')
    } else if (result.error.includes('已取消')) {
      exportNote.value = '这次没有导出（取消保存）。'
    } else {
      exportError.value = result.error
    }
  } catch (err: unknown) {
    exportError.value = err instanceof Error ? err.message : String(err)
  } finally {
    exporting.value = false
  }
}

/** 结果头：命中条数（封顶时如实写"至少 N 条"） */
const totalText = computed(() => {
  const payload = state.result.value
  if (!payload) return ''
  return payload.totalCapped ? `至少 ${payload.total} 条` : `${payload.total} 条`
})

/** 结果头：这次是怎么匹配的 */
const modeText = computed(() => {
  switch (state.result.value?.mode) {
    case 'fts':
      return '全文索引'
    case 'like':
      return '降级子串匹配'
    case 'empty':
      return '空查询'
    default:
      return '未知'
  }
})

/** 空结果时那句诚实话（分"真没搜到"与"这一页到底了"两种，不混着说） */
const emptyText = computed(() => {
  const payload = state.result.value
  if (!payload || payload.items.length > 0) return ''
  if (payload.total > 0) return '这一页已经到底了，没有更多台词。点「上一页」回去看看。'
  const keyword = state.lastRequest.value?.query ?? ''
  const target = keyword === '' ? '' : `「${keyword}」`
  return (
    `没搜到${target} —— 库里没有符合条件的台词。换个词，或者把季 / 集 / 角色筛选放宽一点再试。` +
    '如果台词还没从字幕导入，那现在搜什么都会是这个结果。'
  )
})

/** 集数的显示写法 */
function episodeLabel(episodeNo: number | null): string {
  return episodeNo === null ? '集数未知' : `第 ${episodeNo} 集`
}

/** 时间轴：拿不到就写"时间未知"，不编一个假时间 */
function timelineLabel(startMs: number | null): string {
  return startMs === null ? '时间未知' : formatTimeline(startMs)
}

/** 角色：优先用角色名；没标注时退回字幕原始说话人；都没有就如实写"未标注" */
function speakerLabel(item: LineSearchHit): string {
  if (item.characterName) return item.characterName
  if (item.speaker) return item.speaker
  return '说话人未标注'
}

/** 高亮用的一段文字：hit = 这一段是命中的词 */
interface TextPiece {
  text: string
  hit: boolean
}

/** 按数据层给的 spans 把正文切成「普通段 / 命中段」，越界与重叠都容错 */
function splitBySpans(text: string, spans: Array<[number, number]>): TextPiece[] {
  const pieces: TextPiece[] = []
  let cursor = 0
  for (const [rawStart, rawEnd] of spans) {
    const start = Math.max(cursor, Math.min(rawStart, text.length))
    const end = Math.max(start, Math.min(rawEnd, text.length))
    if (end <= start) continue
    if (start > cursor) pieces.push({ text: text.slice(cursor, start), hit: false })
    pieces.push({ text: text.slice(start, end), hit: true })
    cursor = end
  }
  if (cursor < text.length) pieces.push({ text: text.slice(cursor), hit: false })
  return pieces
}

function textPieces(item: LineSearchHit): TextPiece[] {
  return splitBySpans(item.text, item.spans)
}

function altPieces(item: LineSearchHit): TextPiece[] {
  return item.alt === null ? [] : splitBySpans(item.alt, item.altSpans)
}

/*
 * 画面预览（P3-T03）。
 *
 * 这一页只说三句话：「现在能不能看图」「给我这一条的前后几张」「换一个帧图目录」。
 * 地址由主进程生成（`myave-shot://frame/...`），界面拿不到磁盘路径；
 * 图加载失败不画破图 —— 按帧的 missing 原因写一句人话。
 */
const shotState = ref<LineShotState | null>(null)
const shotStateError = ref<string | null>(null)
/** 当前展开画面的那条台词（null = 都收着） */
const shotOpenId = ref<number | null>(null)
const shotFrames = ref<LineShotFrames | null>(null)
const shotLoading = ref(false)
const shotError = ref<string | null>(null)
/** 缩略图里被点中的那一帧（默认主帧） */
const pickedLineId = ref<number | null>(null)
/** 加载失败过的地址（换目录后可清空） */
const brokenShots = ref<Set<string>>(new Set())

/** 取一次目录状态（进页面、换目录后各一次） */
async function loadShotState(): Promise<void> {
  const result = await linesApi.getShotState()
  if (result.ok) {
    shotState.value = result.value
    shotStateError.value = null
  } else {
    shotStateError.value = result.error
  }
}

/** 换帧图目录：对话框在主进程弹，界面只发「我要选」 */
async function onPickShotDir(): Promise<void> {
  const result = await linesApi.pickShotDir()
  if (result.ok) {
    shotState.value = result.value
    shotStateError.value = null
    brokenShots.value = new Set()
    if (shotOpenId.value !== null) await openShot(shotOpenId.value, true)
    return
  }
  if (!result.error.includes('已取消')) shotStateError.value = result.error
}

/** 展开 / 收起某条台词的画面；同一个按钮再点一次就是收起 */
async function openShot(lineId: number, force = false): Promise<void> {
  if (!force && shotOpenId.value === lineId) {
    shotOpenId.value = null
    shotFrames.value = null
    shotError.value = null
    return
  }
  shotOpenId.value = lineId
  shotLoading.value = true
  shotError.value = null
  shotFrames.value = null
  try {
    const result = await linesApi.getShotFrames(lineId)
    if (result.ok) {
      shotFrames.value = result.value
      const main = result.value.frames.find((frame) => frame.offset === 0)
      pickedLineId.value = main?.lineId ?? result.value.frames[0]?.lineId ?? null
    } else {
      shotError.value = result.error
    }
  } catch (err: unknown) {
    shotError.value = err instanceof Error ? err.message : String(err)
  } finally {
    shotLoading.value = false
  }
}

const visibleFrames = computed<LineShotFrame[]>(() => shotFrames.value?.frames ?? [])

/** 现在大图显示哪一帧：点中的那帧 → 主帧 → 第一帧 */
const activeFrame = computed<LineShotFrame | null>(() => {
  const frames = visibleFrames.value
  if (frames.length === 0) return null
  return (
    frames.find((frame) => frame.lineId === pickedLineId.value) ??
    frames.find((frame) => frame.offset === 0) ??
    frames[0] ??
    null
  )
})

function frameLabel(frame: LineShotFrame): string {
  if (frame.offset === 0) return '主帧'
  if (frame.offset < 0) return `前 ${-frame.offset}`
  return `后 ${frame.offset}`
}

/** 一张图加载失败：记下来，占位文案按帧的 missing 原因写；不重试、不闪 */
function onShotImageError(frame: LineShotFrame): void {
  if (!frame.url) return
  const next = new Set(brokenShots.value)
  next.add(frame.url)
  brokenShots.value = next
}

function placeholderText(frame: LineShotFrame | null): string {
  if (!frame) return '这一条没有画面。'
  if (frame.missing) return describeShotMissing(frame.missing, frame.offset === 0)
  return '这张画面显示不出来（文件可能刚被删掉）。'
}

/** 面板底部那句状态：缓存命中 / 取帧耗时（验收项要看得见） */
function shotStatusText(frames: LineShotFrames): string {
  return frames.cached ? '画面用的是缓存（没有重新解析）' : `取帧用了 ${frames.elapsedMs} ms`
}
</script>

<template>
  <ModulePage
    title="台词剧情库"
    status="已实现：台词检索 / 字幕导入 / 剧情浏览（四视图）/ 对应画面 / 导出 / 标注辅助 / AI 分析"
    future="搜一句台词，查出它出自哪一季哪一集第几分几秒、谁说的、什么剧情背景，并可按时间轴抽取对应画面帧。"
    source="PRD §5.5 功能五（F5-3 检索、F5-4 对应画面）"
    :tasks="[
      'P3-T01 字幕导入 · 已完成：选文件 → 看样式统计 → 确认入库',
      'P3-T03 对应画面 · 已完成：接 mygo 预抽的 4136 张帧图，点开看主帧 + 前后各 2 张',
      'P3-T04 角色标注 · 已完成：人工标注 + 轮转提示（候选需确认）+ 随机抽查',
      'P3-T05 AI 批量剧情分析 · 已完成：先预览消耗、再确认开跑、失败可续跑',
      'P3-T06 剧情浏览 · 已完成：按集 / 按角色 / 名场面 / 剧情线（26 集标题已补）',
      'P3-T07 台词导出 · 已完成：跟随当前筛选导出 txt / csv'
    ]"
  >
    <section class="lines" data-lines-page>
      <!-- 字幕导入（P3-T01）：先选文件看统计，确认后才入库 -->
      <SubtitleImport />

      <!-- AI 剧情分析批处理（P3-T05）：先预览消耗，点确认才开跑 -->
      <LinesAnalysis />

      <!-- 检索 / 浏览：浏览是四种视图（按集 / 按角色 / 名场面 / 剧情线），P3-T06 -->
      <div class="lines__modes" data-testid="lines-modes" data-lines-modes>
        <button
          type="button"
          class="lines__mode"
          :class="{ 'lines__mode--on': searchMode === 'search' }"
          data-lines-mode-search
          @click="searchMode = 'search'"
        >
          检索
        </button>
        <button
          type="button"
          class="lines__mode"
          :class="{ 'lines__mode--on': searchMode === 'browse' }"
          data-lines-mode-browse
          @click="searchMode = 'browse'"
        >
          浏览（按集 / 按角色 / 名场面 / 剧情线）
        </button>
      </div>

      <template v-if="searchMode === 'search'">
      <!-- 搜索：回车与按钮都走同一个 submit，不会出现"回车不灵" -->
      <form class="lines__form" data-lines-form @submit.prevent="onSearch">
        <label class="lines__field lines__field--grow">
          <span class="lines__label">搜台词</span>
          <input
            v-model="state.query.value"
            class="lines__input"
            type="search"
            :maxlength="LINE_QUERY_MAX_LENGTH"
            placeholder="输入台词里的一个词，比如「春日影」"
            autocomplete="off"
            data-lines-query
            data-testid="lines-query"
          />
        </label>
        <button
          type="submit"
          class="lines__btn lines__btn--primary"
          :disabled="state.loading.value"
          data-lines-search
          data-testid="lines-search"
        >
          {{ state.loading.value ? '正在查…' : '搜索' }}
        </button>
      </form>

      <!-- 筛选：三个都可以不填；季的值是库里真实存的 mygo / avemujica，界面显示成 S1 / S2 -->
      <div class="lines__filters" data-lines-filters>
        <label class="lines__field">
          <span class="lines__label">季</span>
          <select v-model="seriesInput" class="lines__select" data-lines-series>
            <option value="">全部</option>
            <option v-for="series in LINES_SERIES" :key="series" :value="series">
              {{ LINE_SERIES_LABELS[series] }}
            </option>
          </select>
        </label>

        <label class="lines__field">
          <span class="lines__label">集数</span>
          <input
            v-model="episodeInput"
            class="lines__input lines__input--number"
            type="number"
            min="1"
            step="1"
            placeholder="不填 = 全部"
            data-lines-episode
          />
        </label>

        <label class="lines__field">
          <span class="lines__label">角色</span>
          <select v-model="characterInput" class="lines__select" data-lines-character>
            <option value="">全部</option>
            <option v-for="character in state.characters.value" :key="character.id" :value="String(character.id)">
              {{ character.name }}
            </option>
          </select>
        </label>

        <button type="button" class="lines__btn lines__btn--ghost" data-lines-reset @click="onReset">
          清空条件
        </button>
      </div>

      <p class="lines__note">
        搜的是已经导入库里的台词。两个字这种短词会自动换一种匹配方式（不会静默搜不到），原因会写在结果上方。
      </p>

      <p v-if="state.charactersError.value" class="lines__note" data-lines-characters-error>
        角色列表没读出来，角色筛选暂时只有「全部」：{{ state.charactersError.value }}
      </p>
      <p v-if="filterError" class="lines__error" role="alert" data-lines-filter-error>{{ filterError }}</p>

      <!-- 结果容器：有没有结果都在（自检与截图要能稳定找到它）；里面再分"正在查 / 没查成 / 还没搜 / 结果" -->
      <div class="lines__results" data-testid="lines-results">
      <!-- 三种状态分开说：正在查、没查成、还没搜。不许把"还没搜"装成"正在查" -->
      <p v-if="state.loading.value" class="lines__status" role="status" data-lines-loading>正在查……</p>
      <p
        v-else-if="state.status.value === 'error' && state.error.value"
        class="lines__error"
        role="alert"
        data-lines-error
      >
        {{ state.error.value }}
      </p>
      <p v-else-if="state.status.value === 'idle'" class="lines__hint" data-lines-idle>
        还没开始搜。输入一个词，按回车或点「搜索」都行；筛选可以先不填。
      </p>

      <template v-if="state.result.value">
        <!-- 结果头：命中条数 / 耗时 / 匹配方式。totalCapped 为 true 时写"至少 N 条" -->
        <div class="lines__summary" data-lines-summary>
          <span class="lines__summary-item">命中 <strong data-lines-total>{{ totalText }}</strong></span>
          <span class="lines__summary-item">耗时 <strong>{{ state.result.value.elapsedMs }} ms</strong></span>
          <span class="lines__summary-item">匹配方式：<strong data-lines-mode>{{ modeText }}</strong></span>
        </div>

        <!-- 导出（P3-T07）：跟着当前筛选导，不是导全库；成功后把写到哪了如实说出来 -->
        <div class="lines__export" data-testid="lines-export">
          <span class="lines__export-label">导出这一批（跟随当前筛选）：</span>
          <button type="button" class="lines__btn" :disabled="exporting" data-lines-export-txt @click="onExport('txt')">
            导出 txt
          </button>
          <button type="button" class="lines__btn" :disabled="exporting" data-lines-export-csv @click="onExport('csv')">
            导出 csv
          </button>
          <!-- 第 7 周：给评审看的「报表」—— 表头 + 数据 + 汇总行，Excel 直接打开 -->
          <button type="button" class="lines__btn" :disabled="exporting" data-lines-export-xlsx @click="onExport('xlsx')">
            导出报表 xlsx
          </button>
          <span v-if="exportNote" class="lines__export-note" data-lines-export-note>{{ exportNote }}</span>
          <span v-if="exportError" class="lines__export-error" data-lines-export-error>{{ exportError }}</span>
        </div>

        <!-- 数据层说降级过 / FTS 出错过，就把原话摊在这里，绝不静默吞掉 -->
        <p v-if="state.warning.value" class="lines__warning" data-lines-warning>{{ state.warning.value }}</p>

        <!-- 每条：季 / 集 / 时间轴 / 角色 / 正文（按 spans 高亮） / 片段 / 画面文件名文字 -->
        <ul class="lines__hits" data-lines-hits>
          <li v-for="item in state.result.value.items" :key="item.id" class="hit" data-lines-hit>
            <div class="hit__meta">
              <span class="hit__where">
                {{ describeSeries(item.series) }} · {{ episodeLabel(item.episodeNo) }}<template v-if="item.episodeTitle"> · {{ item.episodeTitle }}</template>
              </span>
              <span class="hit__time" :title="item.startMs === null ? '没有开始时间' : `第 ${item.startMs} 毫秒`">
                {{ timelineLabel(item.startMs) }}
              </span>
              <span class="hit__who">{{ speakerLabel(item) }}</span>
            </div>

            <p class="hit__text">
              <template v-for="(piece, index) in textPieces(item)" :key="index">
                <mark v-if="piece.hit" class="hit__mark">{{ piece.text }}</mark>
                <span v-else>{{ piece.text }}</span>
              </template>
            </p>

            <p v-if="item.alt" class="hit__alt">
              <span class="hit__alt-tag">另一轨</span>
              <template v-for="(piece, index) in altPieces(item)" :key="index">
                <mark v-if="piece.hit" class="hit__mark">{{ piece.text }}</mark>
                <span v-else>{{ piece.text }}</span>
              </template>
            </p>

            <p class="hit__snippet">片段：{{ item.snippet }}</p>

            <!-- 画面（P3-T03）：点一下才展开；没配目录也能点，面板里给引导 -->
            <div class="hit__shotbar">
              <button
                type="button"
                class="lines__btn lines__btn--ghost"
                data-lines-shot-open
                :disabled="shotLoading && shotOpenId === item.id"
                @click="openShot(item.id)"
              >
                {{ shotOpenId === item.id ? '收起画面' : '看画面' }}
              </button>
              <span v-if="shotOpenId === item.id && shotLoading" class="hit__shot-hint">正在找画面…</span>
            </div>

            <div v-if="shotOpenId === item.id" class="shot" data-lines-shot-panel>
              <p v-if="shotError" class="shot__error" data-lines-shot-error>{{ shotError }}</p>

              <template v-else-if="shotFrames">
                <p v-if="shotFrames.notice" class="shot__notice" data-lines-shot-notice>{{ shotFrames.notice }}</p>

                <div v-if="activeFrame" class="shot__main">
                  <img
                    v-if="activeFrame.url && !brokenShots.has(activeFrame.url)"
                    :src="activeFrame.url"
                    class="shot__image"
                    alt=""
                    data-lines-shot-main
                    @error="onShotImageError(activeFrame)"
                  />
                  <div v-else class="shot__placeholder" data-lines-shot-placeholder>{{ placeholderText(activeFrame) }}</div>
                  <p class="shot__caption">
                    {{ frameLabel(activeFrame) }} · {{ episodeLabel(shotFrames.episodeNo) }} ·
                    {{ timelineLabel(activeFrame.startMs) }}<br />{{ activeFrame.text }}
                  </p>
                </div>

                <div class="shot__strip">
                  <button
                    v-for="frame in visibleFrames"
                    :key="frame.lineId"
                    type="button"
                    class="shot__thumb"
                    :class="{ 'shot__thumb--on': activeFrame?.lineId === frame.lineId }"
                    data-lines-shot-thumb
                    @click="pickedLineId = frame.lineId"
                  >
                    <img
                      v-if="frame.url && !brokenShots.has(frame.url)"
                      :src="frame.url"
                      class="shot__thumb-img"
                      alt=""
                      @error="onShotImageError(frame)"
                    />
                    <span v-else class="shot__thumb-missing">缺图</span>
                    <span class="shot__thumb-label">{{ frameLabel(frame) }} {{ timelineLabel(frame.startMs) }}</span>
                  </button>
                </div>

                <div class="shot__footer">
                  <span class="shot__status" data-lines-shot-status>{{ shotStatusText(shotFrames) }}</span>
                  <span class="shot__state">{{ shotFrames.state.notice }}</span>
                  <button type="button" class="lines__btn lines__btn--ghost" data-lines-shot-pick @click="onPickShotDir">
                    换帧图目录
                  </button>
                </div>
              </template>

              <div v-else-if="!shotLoading" class="shot__hint">
                <span>{{ shotState?.notice ?? shotStateError ?? '画面还没准备好。' }}</span>
                <button type="button" class="lines__btn lines__btn--ghost" data-lines-shot-pick @click="onPickShotDir">
                  选帧图目录
                </button>
              </div>
            </div>
          </li>
        </ul>

        <p v-if="state.result.value.items.length === 0" class="lines__hint" data-lines-empty>{{ emptyText }}</p>

        <!-- 翻页：到边界就置灰（不是点了没反应） -->
        <div v-if="state.result.value.total > 0" class="lines__pages" data-lines-pages>
          <button
            type="button"
            class="lines__btn lines__btn--ghost"
            :disabled="!state.hasPrev.value || state.loading.value"
            data-lines-prev
            @click="state.prevPage()"
          >
            上一页
          </button>
          <span class="lines__page-label">第 {{ state.page.value + 1 }} 页</span>
          <button
            type="button"
            class="lines__btn lines__btn--ghost"
            :disabled="!state.hasNext.value || state.loading.value"
            data-lines-next
            @click="state.nextPage()"
          >
            下一页
          </button>
        </div>
      </template>
      </div>
      </template>

      <!-- 浏览（P3-T06）：四种视图；未标注单独一组，不并进任何角色 -->
      <LinesBrowse v-else />
    </section>
  </ModulePage>
</template>

<style scoped>
/* 颜色 / 字体 / 圆角 / 间距全走 --myave-* 令牌（theme/tokens.css），本文件没有字面色值 */
.lines {
  display: flex;
  flex-direction: column;
  gap: var(--myave-space-3);
}

.lines__results {
  display: flex;
  flex-direction: column;
  gap: var(--myave-space-3);
}

.lines__form {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--myave-space-2);
}

.lines__filters {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--myave-space-2);
}

.lines__field {
  display: flex;
  flex-direction: column;
  gap: var(--myave-space-1);
}

.lines__field--grow {
  flex: 1 1 320px;
}

.lines__label {
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.lines__input,
.lines__select {
  padding: var(--myave-space-2) var(--myave-space-3);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface);
  color: var(--myave-text);
  font-family: inherit;
  font-size: var(--myave-text-base);
}

.lines__input::placeholder {
  color: var(--myave-text-soft);
}

.lines__input:focus-visible,
.lines__select:focus-visible {
  outline: 2px solid var(--myave-focus-ring);
  outline-offset: 1px;
}

.lines__input--number {
  width: 140px;
}

.lines__btn {
  padding: var(--myave-space-2) var(--myave-space-4);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface);
  color: var(--myave-text);
  font-family: inherit;
  font-size: var(--myave-text-base);
  cursor: pointer;
}

.lines__btn:hover:not(:disabled) {
  border-color: var(--myave-primary);
}

.lines__btn:focus-visible {
  outline: 2px solid var(--myave-focus-ring);
  outline-offset: 2px;
}

.lines__btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.lines__btn--primary {
  border-color: var(--myave-primary);
  background: var(--myave-primary);
  color: var(--myave-primary-fg);
}

.lines__btn--ghost {
  color: var(--myave-text-soft);
}

.lines__note {
  margin: 0;
  font-size: var(--myave-text-xs);
  line-height: var(--myave-leading-body);
  color: var(--myave-text-soft);
}

.lines__hint {
  margin: 0;
  padding: var(--myave-space-3);
  border: 1px dashed var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
  font-size: var(--myave-text-sm);
  line-height: var(--myave-leading-body);
  color: var(--myave-text-soft);
}

.lines__status {
  margin: 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-info);
}

.lines__error {
  margin: 0;
  font-size: var(--myave-text-sm);
  line-height: var(--myave-leading-body);
  color: var(--myave-danger);
}

.lines__warning {
  margin: 0;
  padding: var(--myave-space-2) var(--myave-space-3);
  border-left: 3px solid var(--myave-warning);
  border-radius: var(--myave-radius-sm);
  background: color-mix(in srgb, var(--myave-warning) 12%, transparent);
  font-size: var(--myave-text-sm);
  line-height: var(--myave-leading-body);
  color: var(--myave-text);
}

.lines__summary {
  display: flex;
  flex-wrap: wrap;
  gap: var(--myave-space-4);
  padding-bottom: var(--myave-space-2);
  border-bottom: 1px solid var(--myave-line);
  font-size: var(--myave-text-sm);
  color: var(--myave-text-soft);
}

.lines__summary strong {
  color: var(--myave-text);
  font-weight: var(--myave-font-weight-medium);
}

.lines__hits {
  display: flex;
  flex-direction: column;
  gap: var(--myave-space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.hit {
  padding: var(--myave-space-3);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius);
  background: var(--myave-surface);
  box-shadow: var(--myave-shadow-card);
}

.hit__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--myave-space-3);
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.hit__where {
  color: var(--myave-primary);
  font-weight: var(--myave-font-weight-medium);
}

.hit__time {
  font-family: var(--myave-font-mono);
}

.hit__text {
  margin: var(--myave-space-2) 0 0;
  font-size: var(--myave-text-base);
  line-height: var(--myave-leading-body);
  color: var(--myave-text);
  overflow-wrap: anywhere;
}

/* 命中高亮：底色是强调色的半透明混色（仍然只来自令牌，没有字面色值） */
.hit__mark {
  padding: 0 2px;
  border-radius: var(--myave-radius-sm);
  background: color-mix(in srgb, var(--myave-accent) 26%, transparent);
  color: inherit;
  font-weight: var(--myave-font-weight-medium);
}

.hit__alt {
  margin: var(--myave-space-1) 0 0;
  font-size: var(--myave-text-sm);
  line-height: var(--myave-leading-body);
  color: var(--myave-text-soft);
}

.hit__alt-tag {
  margin-right: var(--myave-space-1);
  padding: 0 var(--myave-space-1);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  font-size: var(--myave-text-xs);
}

.hit__snippet {
  margin: var(--myave-space-1) 0 0;
  font-size: var(--myave-text-sm);
  line-height: var(--myave-leading-body);
  color: var(--myave-text-soft);
}

.hit__shot {
  margin: var(--myave-space-1) 0 0;
  font-family: var(--myave-font-mono);
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.lines__pages {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--myave-space-3);
}

.lines__page-label {
  font-size: var(--myave-text-sm);
  color: var(--myave-text-soft);
}
.lines__modes {
  display: flex;
  gap: var(--myave-space-1);
}

.lines__mode {
  padding: 6px 14px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface);
  color: var(--myave-text);
  font-size: var(--myave-text-sm);
  cursor: pointer;
}

.lines__mode--on {
  border-color: var(--myave-primary);
  color: var(--myave-primary);
  box-shadow: inset 0 -2px 0 var(--myave-primary);
}

.lines__export {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--myave-space-2);
  margin: var(--myave-space-2) 0 var(--myave-space-3);
}

.lines__export-label {
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.lines__export-note {
  font-size: var(--myave-text-xs);
  color: var(--myave-success);
  word-break: break-all;
}

.lines__export-error {
  font-size: var(--myave-text-xs);
  color: var(--myave-danger);
}

/* ── 画面预览（P3-T03）：主帧 + 前后缩略图；缺图用虚线占位，不画破图 ── */
.hit__shotbar {
  display: flex;
  align-items: center;
  gap: var(--myave-space-2);
  margin-top: var(--myave-space-2);
}

.hit__shot-hint {
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.shot {
  display: flex;
  flex-direction: column;
  gap: var(--myave-space-2);
  margin-top: var(--myave-space-2);
  padding: var(--myave-space-3);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius);
  background: var(--myave-surface);
}

.shot__notice {
  margin: 0;
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.shot__error {
  margin: 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-danger);
}

.shot__main {
  display: flex;
  flex-direction: column;
  gap: var(--myave-space-1);
}

.shot__image {
  width: 100%;
  max-height: 360px;
  object-fit: contain;
  border-radius: var(--myave-radius-sm);
  background: var(--myave-bg);
}

.shot__placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 180px;
  padding: var(--myave-space-3);
  border: 1px dashed var(--myave-line);
  border-radius: var(--myave-radius-sm);
  color: var(--myave-text-soft);
  font-size: var(--myave-text-sm);
  line-height: var(--myave-leading-body);
  text-align: center;
}

.shot__caption {
  margin: 0;
  font-size: var(--myave-text-xs);
  line-height: var(--myave-leading-body);
  color: var(--myave-text-soft);
}

.shot__strip {
  display: flex;
  flex-wrap: wrap;
  gap: var(--myave-space-2);
}

.shot__thumb {
  display: flex;
  flex-direction: column;
  gap: var(--myave-space-1);
  padding: var(--myave-space-1);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-bg);
  cursor: pointer;
}

.shot__thumb--on {
  border-color: var(--myave-primary);
}

.shot__thumb-img {
  width: 120px;
  height: 68px;
  object-fit: cover;
  border-radius: var(--myave-radius-sm);
}

.shot__thumb-missing {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 120px;
  height: 68px;
  border: 1px dashed var(--myave-line);
  border-radius: var(--myave-radius-sm);
  color: var(--myave-text-soft);
  font-size: var(--myave-text-xs);
}

.shot__thumb-label {
  font-family: var(--myave-font-mono);
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.shot__footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--myave-space-2);
}

.shot__status {
  font-family: var(--myave-font-mono);
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.shot__state {
  flex: 1;
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
  word-break: break-all;
}

.shot__hint {
  display: flex;
  align-items: center;
  gap: var(--myave-space-2);
  font-size: var(--myave-text-sm);
  color: var(--myave-text-soft);
}
</style>
