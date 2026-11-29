<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import LineShotDialog from '@renderer/components/LineShotDialog.vue'
import { useLinesBrowse, type BrowseMode, type BrowseTarget } from '@renderer/composables/useLinesBrowse'
import { LINE_SERIES_LABELS, formatTimeline } from '@shared/lines'
import { LANDMARK_MIN_IMPORTANCE, MAX_EPISODE_TITLE, SAMPLE_DEFAULT } from '@shared/lines-browse'
import type { BrowseLine, SpeakerHint } from '@shared/lines-browse'
import type { EpisodeOverview, LineSeries } from '@shared/lines'

/**
 * 剧情浏览（P3-T06）：四种视图
 *   按集   —— 26 集列表 + 每集条数，点开看这一集的时间线
 *   按角色 —— 10 个角色各自多少条；**未标注单独一组**，绝不并进任何角色
 *   名场面 —— importance ≥ 3 的那批，可取消标记
 *   剧情线 —— 按季 / 集纵向排开，集标题可补录（改动写进库，刷新还在）
 *
 * 这一页只做四件事：拿概览、展开一组、起标题、标名场面。检索仍然在上一页做。
 */

const state = useLinesBrowse()

/* ── P3-T04 轮转提示 + 抽查 ──────────────────────────────────
 * 提示只读：点「上一条：XX？」只是把候选摆出来，还要再点「确认」才写库。
 * 抽查随机在库侧抽，每次点都不是同一批。
 */
const hints = ref<Record<number, { characterId: number; name: string }>>({})
const pendingHint = ref<SpeakerHint | null>(null)
const sample = ref<BrowseLine[]>([])
const sampleBusy = ref(false)
const sampleNotice = ref<string | null>(null)

/**
 * 点一句台词弹它的画面（P3-T03）。
 * 只把「要看哪一条」记下来，取帧与失败文案全在弹窗里做，这页不重复实现一套。
 */
const shotLine = ref<BrowseLine | null>(null)

/**
 * 未标注里「非十位主角」的分组。
 * 用 `?? []` 兜一层：主进程与渲染层的热更新不同步时（旧主进程还不返回这个字段），
 * 这一页也不能白屏 —— 最多是这几行不显示。
 */
const extraSpeakers = computed(() => state.overview.value?.extraSpeakers ?? [])

function openShot(line: BrowseLine): void {
  shotLine.value = line
}

/** 给当前这一页里没标注的台词批量拿候选（一条一次 IPC 太吵） */
async function loadHints(): Promise<void> {
  const ids = state.page.value.filter((line) => line.characterName === null).map((line) => line.id)
  if (ids.length === 0) {
    hints.value = {}
    return
  }
  try {
    const result = await window.myave?.linesSpeakerHints({ lineIds: ids })
    if (!result || !result.ok) return
    const map: Record<number, { characterId: number; name: string }> = {}
    for (const hint of result.hints) map[hint.lineId] = { characterId: hint.characterId, name: hint.name }
    hints.value = map
  } catch {
    // 提示拿不到不影响手动标注
  }
}

function askHint(hint: SpeakerHint): void {
  pendingHint.value = hint
}

async function confirmHint(lineId: number): Promise<void> {
  const hint = pendingHint.value
  if (!hint) return
  pendingHint.value = null
  await state.assignCharacter(lineId, hint.characterId)
}

async function runSample(): Promise<void> {
  sampleBusy.value = true
  sampleNotice.value = null
  try {
    const result = await window.myave?.linesSampleLabeled({ limit: SAMPLE_DEFAULT })
    if (!result) return
    if (result.ok) {
      sample.value = result.items
      sampleNotice.value =
        result.items.length === 0
          ? '库里还没有已标注的台词 —— 先标几条再来抽查。'
          : `随机抽了 ${result.items.length} 条，逐条核对：标错就在右边改。`
    } else {
      sampleNotice.value = result.error
    }
  } catch (err: unknown) {
    sampleNotice.value = err instanceof Error ? err.message : String(err)
  } finally {
    sampleBusy.value = false
  }
}

async function onSampleAssign(event: Event, lineId: number): Promise<void> {
  const value = (event.target as HTMLSelectElement).value
  if (value === '') return
  await state.assignCharacter(lineId, Number(value))
  // 复核过的就从抽查里移掉，剩下的才是还没看的
  sample.value = sample.value.filter((item) => item.id !== lineId)
}

watch(
  () => state.page.value,
  () => {
    pendingHint.value = null
    void loadHints()
  }
)

onMounted(() => {
  if (state.overview.value === null) void state.load()
  void loadHints()
})

const MODES: Array<{ key: BrowseMode; label: string }> = [
  { key: 'episode', label: '按集' },
  { key: 'character', label: '按角色' },
  { key: 'landmark', label: '名场面' },
  { key: 'story', label: '剧情线' }
]

/** 集标题的编辑草稿：key = `季:集号`（改完点保存才写库） */
const titleDraft = ref<Record<string, string>>({})

function keyOf(series: string, episodeNo: number): string {
  return `${series}:${episodeNo}`
}

function draftOf(item: EpisodeOverview): string {
  const key = keyOf(item.series, item.episodeNo)
  return titleDraft.value[key] ?? item.title ?? ''
}

function onDraft(series: string, episodeNo: number, value: string): void {
  titleDraft.value = { ...titleDraft.value, [keyOf(series, episodeNo)]: value }
}

async function saveTitle(item: EpisodeOverview): Promise<void> {
  const value = draftOf(item)
  await state.saveTitle(item.series, item.episodeNo, value)
}

/** 按季分组（mygo 在前），组内的集按集号 */
const episodesBySeries = computed(() => {
  const groups: Array<{ series: LineSeries; items: EpisodeOverview[] }> = []
  for (const series of ['mygo', 'avemujica'] as LineSeries[]) {
    const items = (state.overview.value?.episodes ?? []).filter((item) => item.series === series)
    if (items.length > 0) groups.push({ series, items })
  }
  return groups
})

/** 「未标注」那一条要显示的副标题：标了多少条没标注，说清楚 */
const coverageText = computed(() => {
  const value = state.overview.value
  if (!value) return ''
  return `库里共 ${value.totalLines} 条台词，其中 ${value.unlabeledCount} 条还没标角色（标注覆盖率 ${Math.round(
    state.coverage.value * 100
  )}%）`
})

function isExpanded(target: BrowseTarget): boolean {
  const current = state.target.value
  if (current === null) return false
  if (current.kind !== target.kind) return false
  if (current.kind === 'episode' && target.kind === 'episode') {
    return current.series === target.series && current.episodeNo === target.episodeNo
  }
  if (current.kind === 'character' && target.kind === 'character') {
    return current.characterId === target.characterId
  }
  return current.kind === 'unlabeled' && target.kind === 'unlabeled'
}

async function toggle(target: BrowseTarget): Promise<void> {
  if (isExpanded(target)) {
    state.collapse()
    return
  }
  await state.expand(target)
}

/** 一条台词的重要度按钮文案 */
function landmarkAction(lineImportance: number): string {
  return lineImportance >= LANDMARK_MIN_IMPORTANCE ? '取消名场面' : '标为名场面'
}

async function toggleLandmark(lineId: number, lineImportance: number): Promise<void> {
  await state.markLandmark(lineId, lineImportance >= LANDMARK_MIN_IMPORTANCE ? 1 : 5)
}

/**
 * 人工标注（P3-T04 的人工那一半）：下拉框选一个角色就写库。
 * 选空 = 改回未标注；改错了再选一次就行，不需要二次确认（可逆）。
 */
async function onAssign(event: Event, lineId: number): Promise<void> {
  const value = (event.target as HTMLSelectElement).value
  const characterId = value === '' ? null : Number(value)
  await state.assignCharacter(lineId, characterId)
}
</script>

<template>
  <section class="browse" data-testid="lines-browse" data-lines-browse>
    <header class="browse__head">
      <div class="browse__tabs" role="tablist" data-lines-browse-tabs>
        <button
          v-for="item in MODES"
          :key="item.key"
          type="button"
          role="tab"
          class="browse__tab"
          :class="{ 'browse__tab--on': state.mode.value === item.key }"
          :aria-selected="state.mode.value === item.key"
          :data-lines-mode="item.key"
          @click="state.setMode(item.key)"
        >
          {{ item.label }}
        </button>
        <button type="button" class="browse__refresh" :disabled="state.loading.value" @click="state.load()">
          {{ state.loading.value ? '正在读…' : '刷新' }}
        </button>
        <button type="button" class="browse__refresh" :disabled="sampleBusy" data-testid="lines-sample" @click="runSample">
          {{ sampleBusy ? '抽取中…' : `抽查 ${SAMPLE_DEFAULT} 条` }}
        </button>
      </div>
      <p v-if="state.overview.value" class="browse__coverage" data-lines-coverage>{{ coverageText }}</p>
    </header>

    <p v-if="state.loading.value && state.overview.value === null" class="browse__hint">正在读库里的台词……</p>
    <p v-if="state.error.value" class="browse__error" role="alert" data-lines-browse-error>{{ state.error.value }}</p>
    <p v-if="state.notice.value" class="browse__notice" data-lines-browse-notice>{{ state.notice.value }}</p>

    <template v-if="state.overview.value">
      <!-- ␣ 按集 ␣ -->
      <div v-if="state.mode.value === 'episode'" class="browse__body" data-lines-episodes>
        <div v-for="group in episodesBySeries" :key="group.series" class="browse__group">
          <h3 class="browse__group-title">{{ LINE_SERIES_LABELS[group.series] }}</h3>
          <ul class="ep-list">
            <li v-for="item in group.items" :key="`${item.series}-${item.episodeNo}`" class="ep" data-lines-episode>
              <button
                type="button"
                class="ep__open"
                :disabled="item.lineCount === 0"
                @click="toggle({ kind: 'episode', series: item.series, episodeNo: item.episodeNo })"
              >
                <span class="ep__no">第 {{ item.episodeNo }} 集</span>
                <span class="ep__title">{{ item.title ?? '（标题还没补）' }}</span>
                <span class="ep__count">{{ item.lineCount }} 条</span>
              </button>
            </li>
          </ul>
        </div>
      </div>

      <!-- ␣ 按角色 ␣ -->
      <div v-else-if="state.mode.value === 'character'" class="browse__body" data-lines-characters>
        <ul class="ep-list">
          <li v-for="item in state.overview.value.characters" :key="item.id" class="ep" data-lines-character>
            <button
              type="button"
              class="ep__open"
              :disabled="item.lineCount === 0"
              @click="toggle({ kind: 'character', characterId: item.id, name: item.name })"
            >
              <span class="ep__no">{{ item.name }}</span>
              <span class="ep__title">{{ item.lineCount === 0 ? '还没有台词标到这个角色' : '点开看这个人说过的话' }}</span>
              <span class="ep__count">{{ item.lineCount }} 条</span>
            </button>
          </li>
          <!-- 未标注：单独一组，绝不并进上面任何角色 -->
          <li class="ep ep--unlabeled" data-lines-unlabeled>
            <button type="button" class="ep__open" @click="toggle({ kind: 'unlabeled' })">
              <span class="ep__no">未标注</span>
              <span class="ep__title">
                还没标角色的台词（单独一组，不算进任何角色）
                <template v-if="extraSpeakers.length > 0">
                  · 其中 {{ state.overview.value.unknownCount }} 条连说话人都还没查明
                </template>
              </span>
              <span class="ep__count">{{ state.overview.value.unlabeledCount }} 条</span>
            </button>
          </li>
          <!-- 非十位主角：说话人查明但没角色槽位（老师/记者/祖父…），同样不算进任何角色 -->
          <li
            v-for="extra in extraSpeakers"
            :key="`extra-${extra.speaker}`"
            class="ep ep--extra"
            :data-lines-extra="extra.speaker"
          >
            <div class="ep__open ep__open--static">
              <span class="ep__no">{{ extra.speaker }}</span>
              <span class="ep__title">不是这十位主角，说话人已查明；不计入任何角色</span>
              <span class="ep__count">{{ extra.lineCount }} 条</span>
            </div>
          </li>
        </ul>
      </div>

      <!-- ␣ 名场面 ␣ -->
      <div v-else-if="state.mode.value === 'landmark'" class="browse__body" data-lines-landmarks>
        <p v-if="state.overview.value.landmarks.length === 0" class="browse__hint">
          还没有标记过名场面。到「按集」「按角色」里点开一组，在台词旁边点「标为名场面」就会出现在这里。
        </p>
        <ul v-else class="marks">
          <li v-for="item in state.overview.value.landmarks" :key="item.id" class="mark" data-lines-landmark>
            <p class="mark__meta">
              {{ LINE_SERIES_LABELS[item.series] }} · 第 {{ item.episodeNo }} 集 ·
              {{ formatTimeline(item.startMs) }} ·
              {{ item.characterName ?? '未标注' }} · 重要度 {{ item.importance }}
            </p>
            <p class="mark__text">{{ item.text }}</p>
            <button type="button" class="browse__mini" @click="toggleLandmark(item.id, item.importance)">
              取消名场面
            </button>
          </li>
        </ul>
      </div>

      <!-- ␣ 剧情线 ␣ -->
      <div v-else class="browse__body" data-lines-story>
        <p class="browse__hint">
          按「季 → 集」纵向排开。集标题可以现补：改完点「保存标题」，标题会写进库，下次打开还在。
        </p>
        <div v-for="group in episodesBySeries" :key="group.series" class="story">
          <h3 class="browse__group-title">{{ LINE_SERIES_LABELS[group.series] }}</h3>
          <ol class="story__list">
            <li
              v-for="item in group.items"
              :key="`${item.series}-${item.episodeNo}`"
              class="story__row"
              data-lines-story-row
            >
              <span class="story__no">第 {{ item.episodeNo }} 集</span>
              <input
                class="story__input"
                type="text"
                :maxlength="MAX_EPISODE_TITLE"
                :value="draftOf(item)"
                placeholder="补一个标题，比如「春日影」"
                :data-lines-title-input="`${item.series}-${item.episodeNo}`"
                @input="onDraft(item.series, item.episodeNo, ($event.target as HTMLInputElement).value)"
                @keyup.enter="saveTitle(item)"
              />
              <button
                type="button"
                class="browse__mini"
                :disabled="draftOf(item) === (item.title ?? '')"
                :data-lines-title-save="`${item.series}-${item.episodeNo}`"
                @click="saveTitle(item)"
              >
                保存标题
              </button>
              <span class="story__count">{{ item.lineCount }} 条</span>
            </li>
          </ol>
        </div>
      </div>

      <!-- 展开的分组：台词列表（按时间轴） -->
      <div v-if="state.target.value" class="panel" data-testid="lines-browse-panel" data-lines-panel>
        <p class="panel__head">
          <span v-if="state.target.value.kind === 'episode'">
            {{ LINE_SERIES_LABELS[state.target.value.series] }} · 第 {{ state.target.value.episodeNo }} 集的时间线
          </span>
          <span v-else-if="state.target.value.kind === 'character'">
            {{ state.target.value.name }} 的台词
          </span>
          <span v-else>未标注的台词</span>
          <span class="panel__count">（共 {{ state.pageTotal.value }} 条，显示前 {{ state.page.value.length }} 条）</span>
        </p>
        <p v-if="state.pageBusy.value" class="browse__hint">正在读这一组……</p>
        <p v-else-if="state.page.value.length === 0" class="browse__hint">这一组里没有台词。</p>
        <ul v-else class="panel__list">
          <li v-for="line in state.page.value" :key="line.id" class="panel__row">
            <span class="panel__time">{{ formatTimeline(line.startMs) }}</span>
            <span class="panel__who">{{ line.characterName ?? '未标注' }}</span>
            <button
              type="button"
              class="panel__text panel__text--btn"
              :data-lines-shot-open="line.id"
              title="点一下，看这句台词对应的动漫画面"
              @click="openShot(line)"
            >
              {{ line.text }}
            </button>
            <!-- 人工标注：未标注的给一个下拉框；已标注的可以改回未标注 -->
            <button
              v-if="line.characterName === null && hints[line.id] && pendingHint?.lineId !== line.id"
              type="button"
              class="browse__mini"
              :data-lines-hint="line.id"
              title="同集里上一条已标注的台词说话的是她 —— 只是候选，点确认才写库"
              @click="askHint({ lineId: line.id, characterId: hints[line.id].characterId, name: hints[line.id].name, basis: 'previous' })"
            >
              上一条：{{ hints[line.id].name }}？
            </button>
            <span v-if="pendingHint && pendingHint.lineId === line.id" class="panel__confirm">
              <button
                type="button"
                class="browse__mini browse__mini--primary"
                :data-lines-hint-confirm="line.id"
                @click="confirmHint(line.id)"
              >
                确认标给 {{ pendingHint.name }}
              </button>
              <button type="button" class="browse__mini" @click="pendingHint = null">算了</button>
            </span>
            <select
              v-if="line.characterName === null"
              class="panel__assign"
              :data-lines-assign="line.id"
              @change="onAssign($event, line.id)"
            >
              <option value="">标给…</option>
              <option v-for="person in state.overview.value.characters" :key="person.id" :value="person.id">
                {{ person.name }}
              </option>
            </select>
            <button
              v-else
              type="button"
              class="browse__mini"
              :data-lines-unassign="line.id"
              @click="state.assignCharacter(line.id, null)"
            >
              改回未标注
            </button>
            <button type="button" class="browse__mini" @click="toggleLandmark(line.id, line.importance)">
              {{ landmarkAction(line.importance) }}
            </button>
          </li>
        </ul>
      </div>
    </template>

    <!-- 抽查（P3-T04 step 3）：随机抽已标注的台词复核，改错就换人 -->
    <div v-if="sampleNotice || sample.length > 0" class="panel" data-testid="lines-sample-panel">
      <p class="panel__head">
        抽查复核
        <span class="panel__count">（随机抽样，标错的直接改；改完自动从列表里移走）</span>
      </p>
      <p v-if="sampleNotice" class="browse__hint" data-testid="lines-sample-notice">{{ sampleNotice }}</p>
      <ul v-if="sample.length > 0" class="panel__list">
        <li v-for="line in sample" :key="line.id" class="panel__row">
          <span class="panel__time">{{ formatTimeline(line.startMs) }}</span>
          <span class="panel__who">{{ line.characterName ?? '未标注' }}</span>
          <span class="panel__text">{{ line.text }}</span>
          <select
            class="panel__assign"
            :data-lines-sample-assign="line.id"
            @change="onSampleAssign($event, line.id)"
          >
            <option value="">改成…</option>
            <option v-for="person in state.overview.value?.characters ?? []" :key="person.id" :value="person.id">
              {{ person.name }}
            </option>
          </select>
        </li>
      </ul>
    </div>

    <!-- 点台词弹出的画面（P3-T03）：大图 + 前后各两张，Esc / 点遮罩关闭 -->
    <LineShotDialog
      v-if="shotLine"
      :line-id="shotLine.id"
      :text="shotLine.text"
      :who="shotLine.characterName"
      :time="formatTimeline(shotLine.startMs)"
      @close="shotLine = null"
    />
  </section>
</template>
<style scoped>
.browse {
  margin-bottom: var(--myave-space-5);
  padding: var(--myave-space-4);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius);
  background: var(--myave-surface);
  box-shadow: var(--myave-shadow-card);
}

.browse__head {
  margin-bottom: var(--myave-space-3);
}

.browse__tabs {
  display: flex;
  flex-wrap: wrap;
  gap: var(--myave-space-1);
  align-items: center;
}

.browse__tab {
  padding: 5px 12px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
  color: var(--myave-text);
  font-size: var(--myave-text-sm);
  cursor: pointer;
}

.browse__tab--on {
  border-color: var(--myave-primary);
  color: var(--myave-primary);
  box-shadow: inset 0 -2px 0 var(--myave-primary);
}

.browse__refresh,
.browse__mini {
  margin-left: auto;
  padding: 4px 10px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: transparent;
  color: var(--myave-text-soft);
  font-size: var(--myave-text-xs);
  cursor: pointer;
}

.browse__mini {
  margin-left: var(--myave-space-2);
  color: var(--myave-primary);
  border-color: var(--myave-primary);
}

.browse__mini:disabled {
  opacity: 0.45;
  cursor: default;
}

/* 提示候选：确认与"算了"挨在一起，避免和下面的下拉框混成一片 */
.panel__confirm {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: var(--myave-space-2);
}

.browse__mini--primary {
  border-color: var(--myave-primary);
  background: var(--myave-primary);
  color: var(--myave-primary-fg);
}

.browse__coverage {
  margin: var(--myave-space-2) 0 0;
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.browse__hint {
  margin: var(--myave-space-1) 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-text-soft);
}

.browse__error {
  margin: var(--myave-space-1) 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-danger);
}

.browse__notice {
  margin: var(--myave-space-1) 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-success);
}

.browse__group-title {
  margin: var(--myave-space-3) 0 var(--myave-space-1);
  font-family: var(--myave-font-display);
  font-size: var(--myave-text-base);
  color: var(--myave-text);
}

.ep-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.ep__open {
  display: flex;
  flex-wrap: wrap;
  gap: var(--myave-space-2);
  align-items: baseline;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-bottom: 1px solid var(--myave-line);
  background: transparent;
  color: var(--myave-text);
  font-size: var(--myave-text-sm);
  text-align: left;
  cursor: pointer;
}

.ep__open:disabled {
  opacity: 0.55;
  cursor: default;
}

.ep__no {
  min-width: 84px;
  color: var(--myave-primary);
}

.ep__title {
  flex: 1;
  color: var(--myave-text-soft);
}

.ep__count {
  font-family: var(--myave-font-mono);
  color: var(--myave-text);
}

.ep--unlabeled .ep__no {
  color: var(--myave-warning);
}

/* 非十位主角：只作说明，不可点开（没有角色槽位，点开也没有归属页） */
.ep--extra .ep__no {
  color: var(--myave-text-soft);
}

.ep__open--static {
  display: flex;
  flex-wrap: wrap;
  gap: var(--myave-space-2);
  width: 100%;
  padding: 6px 8px;
  opacity: 0.85;
}

.marks,
.panel__list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.mark {
  padding: var(--myave-space-2) 0;
  border-bottom: 1px solid var(--myave-line);
}

.mark__meta {
  margin: 0;
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.mark__text {
  margin: 2px 0 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-text);
}

.story__list {
  margin: 0;
  padding-left: 18px;
}

.story__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--myave-space-2);
  padding: 4px 0;
  border-bottom: 1px dashed var(--myave-line);
}

.story__no {
  min-width: 70px;
  font-size: var(--myave-text-sm);
  color: var(--myave-primary);
}

.story__input {
  flex: 1;
  min-width: 160px;
  padding: 4px 8px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-bg);
  color: var(--myave-text);
  font-size: var(--myave-text-sm);
}

.story__count {
  font-family: var(--myave-font-mono);
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.panel {
  margin-top: var(--myave-space-3);
  padding: var(--myave-space-2) var(--myave-space-3);
  border-left: 3px solid var(--myave-primary);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
}

.panel__head {
  margin: 0 0 var(--myave-space-1);
  font-size: var(--myave-text-sm);
  color: var(--myave-text);
}

.panel__count {
  color: var(--myave-text-soft);
  font-size: var(--myave-text-xs);
}

.panel__row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--myave-space-2);
  align-items: baseline;
  padding: 3px 0;
  border-bottom: 1px solid var(--myave-line);
  font-size: var(--myave-text-sm);
}

.panel__time {
  font-family: var(--myave-font-mono);
  color: var(--myave-text-soft);
  min-width: 56px;
}

.panel__who {
  color: var(--myave-primary);
  min-width: 88px;
}

.panel__text {
  flex: 1;
  color: var(--myave-text);
}

/* 台词本身当按钮用：点一下弹这句的画面（外观仍是一行字，不做成控件样） */
.panel__text--btn {
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
  text-align: left;
  cursor: zoom-in;
}

.panel__text--btn:hover {
  color: var(--myave-primary);
  text-decoration: underline dotted;
}

.panel__assign {
  padding: 2px 6px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-bg);
  color: var(--myave-text);
  font-size: var(--myave-text-xs);
}
</style>
