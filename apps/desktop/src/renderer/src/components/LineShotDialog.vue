<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { LINE_SERIES_LABELS, formatTimeline } from '@shared/lines'
import { describeShotMissing } from '@shared/lines-shot'
import type { LineShotFrame, LineShotFrames, LineShotState } from '@shared/lines-shot'
import { linesApi } from '@renderer/theme/lines-api'

/**
 * 台词对应的动漫画面（P3-T03 的弹窗形态）
 *
 * 主人在浏览列表里点一句台词，就把这一句的画面摊开：
 *   大图 + 前后各两张缩略图（点缩略图换主图）+ 集数/时间/说话人/台词。
 *
 * 拿不到图时不画破图，按原因说一句人话（文案来自 shared/lines-shot，和检索页同一份）；
 * 帧图目录没配好时这里也能直接选，不用退回检索页。
 */
const props = defineProps<{
  lineId: number
  text: string
  who: string | null
  time: string
}>()

const emit = defineEmits<{ (e: 'close'): void }>()

const frames = ref<LineShotFrames | null>(null)
const state = ref<LineShotState | null>(null)
const loading = ref(true)
const error = ref<string | null>(null)
/** 缩略图里被点中的那一帧（默认主帧） */
const picked = ref<number | null>(null)
/** 加载失败过的地址，避免反复闪 */
const broken = ref<Set<string>>(new Set())

async function load(): Promise<void> {
  loading.value = true
  error.value = null
  frames.value = null
  try {
    const result = await linesApi.getShotFrames(props.lineId)
    if (result.ok) {
      frames.value = result.value
      state.value = result.value.state
      const main = result.value.frames.find((frame) => frame.offset === 0)
      picked.value = main?.lineId ?? result.value.frames[0]?.lineId ?? null
    } else {
      error.value = result.error
      const fallback = await linesApi.getShotState()
      if (fallback.ok) state.value = fallback.value
    }
  } catch (err: unknown) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

/** 换帧图目录：对话框在主进程弹，选完直接重取这一条 */
async function onPickDir(): Promise<void> {
  const result = await linesApi.pickShotDir()
  if (result.ok) {
    state.value = result.value
    broken.value = new Set()
    await load()
    return
  }
  if (!result.error.includes('已取消')) error.value = result.error
}

const visibleFrames = computed<LineShotFrame[]>(() => frames.value?.frames ?? [])

const activeFrame = computed<LineShotFrame | null>(() => {
  const list = visibleFrames.value
  if (list.length === 0) return null
  return (
    list.find((frame) => frame.lineId === picked.value) ??
    list.find((frame) => frame.offset === 0) ??
    list[0] ??
    null
  )
})

function frameLabel(frame: LineShotFrame): string {
  if (frame.offset === 0) return '主帧'
  if (frame.offset < 0) return `前 ${-frame.offset}`
  return `后 ${frame.offset}`
}

function placeholderText(frame: LineShotFrame | null): string {
  if (!frame) return '这一条没有画面。'
  if (frame.missing) return describeShotMissing(frame.missing, frame.offset === 0)
  return '这张画面显示不出来（文件可能刚被删掉）。'
}

function isBroken(frame: LineShotFrame): boolean {
  return frame.url !== null && broken.value.has(frame.url)
}

function onImageError(frame: LineShotFrame): void {
  if (!frame.url) return
  const next = new Set(broken.value)
  next.add(frame.url)
  broken.value = next
}

function statusText(result: LineShotFrames): string {
  return result.cached ? '画面用的是缓存' : `取帧用了 ${result.elapsedMs} ms`
}

const episodeLabel = computed<string>(() => {
  const no = frames.value?.episodeNo
  if (!no) return ''
  const series = frames.value?.series
  const seriesLabel = series ? LINE_SERIES_LABELS[series as keyof typeof LINE_SERIES_LABELS] : ''
  return seriesLabel ? `${seriesLabel} · 第 ${no} 集` : `第 ${no} 集`
})

function onKey(event: KeyboardEvent): void {
  if (event.key === 'Escape') emit('close')
}

onMounted(() => {
  window.addEventListener('keydown', onKey)
  void load()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
})
</script>

<template>
  <Teleport to="body">
    <div class="shotdlg" data-testid="line-shot-dialog" @click.self="emit('close')">
      <div class="shotdlg__box" role="dialog" aria-modal="true" aria-label="台词对应的画面">
        <header class="shotdlg__head">
          <div class="shotdlg__title">
            <span v-if="episodeLabel" class="shotdlg__ep">{{ episodeLabel }}</span>
            <span class="shotdlg__time">{{ time }}</span>
            <span class="shotdlg__who">{{ who ?? '未标注' }}</span>
          </div>
          <button type="button" class="shotdlg__close" title="关闭（Esc）" @click="emit('close')">
            关闭
          </button>
        </header>

        <p class="shotdlg__line">{{ text }}</p>

        <p v-if="loading" class="shotdlg__hint">正在找画面…</p>
        <p v-else-if="error" class="shotdlg__error">{{ error }}</p>

        <template v-else-if="frames">
          <p v-if="frames.notice" class="shotdlg__hint">{{ frames.notice }}</p>

          <div v-if="activeFrame" class="shotdlg__main">
            <img
              v-if="activeFrame.url && !isBroken(activeFrame)"
              class="shotdlg__image"
              :src="activeFrame.url"
              :alt="`第 ${frames.episodeNo ?? ''} 集 ${time} 的画面`"
              data-lines-shot-main
              @error="onImageError(activeFrame)"
            />
            <div v-else class="shotdlg__placeholder" data-lines-shot-placeholder>
              {{ placeholderText(activeFrame) }}
            </div>
            <p class="shotdlg__caption">
              {{ frameLabel(activeFrame) }} · {{ formatTimeline(activeFrame.startMs) }} ·
              {{ activeFrame.text }}
            </p>
          </div>

          <div v-if="visibleFrames.length > 1" class="shotdlg__strip">
            <button
              v-for="frame in visibleFrames"
              :key="frame.lineId"
              type="button"
              class="shotdlg__thumb"
              :class="{ 'shotdlg__thumb--on': activeFrame?.lineId === frame.lineId }"
              data-lines-shot-thumb
              @click="picked = frame.lineId"
            >
              <img
                v-if="frame.url && !isBroken(frame)"
                class="shotdlg__thumb-img"
                :src="frame.url"
                alt=""
                @error="onImageError(frame)"
              />
              <span v-else class="shotdlg__thumb-missing">缺图</span>
              <span class="shotdlg__thumb-label">{{ frameLabel(frame) }} {{ formatTimeline(frame.startMs) }}</span>
            </button>
          </div>

          <footer class="shotdlg__foot">
            <span class="shotdlg__status">{{ statusText(frames) }}</span>
            <span class="shotdlg__state">{{ frames.state.notice }}</span>
            <button type="button" class="shotdlg__pick" data-lines-shot-pick @click="onPickDir">
              换个帧图目录
            </button>
          </footer>
        </template>

        <template v-else>
          <div class="shotdlg__hint">
            <span>{{ state?.notice ?? '画面还没准备好。' }}</span>
            <button type="button" class="shotdlg__pick" data-lines-shot-pick @click="onPickDir">
              选帧图目录
            </button>
          </div>
        </template>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.shotdlg {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--myave-space-4);
  background: rgb(0 0 0 / 55%);
}

.shotdlg__box {
  display: flex;
  flex-direction: column;
  gap: var(--myave-space-2);
  width: min(860px, 100%);
  max-height: 100%;
  overflow: auto;
  padding: var(--myave-space-4);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius);
  background: var(--myave-surface);
  box-shadow: var(--myave-shadow, 0 12px 40px rgb(0 0 0 / 35%));
}

.shotdlg__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--myave-space-2);
}

.shotdlg__title {
  display: flex;
  align-items: baseline;
  gap: var(--myave-space-2);
  font-size: var(--myave-text-sm);
}

.shotdlg__ep {
  color: var(--myave-text-soft);
}

.shotdlg__time {
  font-family: var(--myave-font-mono);
  color: var(--myave-text-soft);
}

.shotdlg__who {
  color: var(--myave-primary);
}

.shotdlg__close,
.shotdlg__pick {
  padding: 2px 10px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-bg);
  color: var(--myave-text);
  font-size: var(--myave-text-xs);
  cursor: pointer;
}

.shotdlg__line {
  margin: 0;
  color: var(--myave-text);
  font-size: var(--myave-text-sm);
  line-height: var(--myave-leading-body);
}

.shotdlg__main {
  display: flex;
  flex-direction: column;
  gap: var(--myave-space-1);
}

.shotdlg__image {
  width: 100%;
  max-height: 60vh;
  object-fit: contain;
  border-radius: var(--myave-radius-sm);
  background: var(--myave-bg);
}

.shotdlg__placeholder {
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

.shotdlg__caption {
  margin: 0;
  color: var(--myave-text-soft);
  font-size: var(--myave-text-xs);
  line-height: var(--myave-leading-body);
}

.shotdlg__strip {
  display: flex;
  flex-wrap: wrap;
  gap: var(--myave-space-2);
}

.shotdlg__thumb {
  display: flex;
  flex-direction: column;
  gap: var(--myave-space-1);
  padding: var(--myave-space-1);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-bg);
  cursor: pointer;
}

.shotdlg__thumb--on {
  border-color: var(--myave-primary);
}

.shotdlg__thumb-img {
  width: 120px;
  height: 68px;
  object-fit: cover;
  border-radius: var(--myave-radius-sm);
}

.shotdlg__thumb-missing {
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

.shotdlg__thumb-label {
  font-family: var(--myave-font-mono);
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.shotdlg__foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--myave-space-2);
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.shotdlg__status {
  font-family: var(--myave-font-mono);
}

.shotdlg__state {
  flex: 1;
  word-break: break-all;
}

.shotdlg__hint {
  display: flex;
  align-items: center;
  gap: var(--myave-space-2);
  margin: 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-text-soft);
}

.shotdlg__error {
  margin: 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-danger);
}
</style>
