<script setup lang="ts">
import { computed } from 'vue'
import { useSubtitleImport } from '@renderer/composables/useSubtitleImport'
import { LINE_SERIES_LABELS } from '@shared/lines'
import type { SubtitleFilePreview } from '@shared/subtitles'

/**
 * 字幕导入区（P3-T01 的界面半）
 *
 * 两步：选文件 → 看统计 → 确认入库。
 * 为什么非要中间这一步：任务书 step 3 要求"导入前先给按样式名的统计表，让用户核对过滤规则有没有误伤"，
 * forbidden 里也写了"不要跳过样式统计直接入库"。所以这个组件把统计摊开在确认按钮**上面**。
 *
 * 说明文案里必须交代两件事（否则主人会以为软件坏了）：
 *   · 认不出季 / 集的文件不会被导入（先改名再来）；
 *   · 图形字幕（PGS / VobSub）要 OCR，这一版不支持。
 */

const state = useSubtitleImport()

/** 能否确认：组件只读 state.canImport，不自己算（口径只有一处） */
const canImport = computed(() => state.canImport.value)

/** 一条文件的状态徽章：能导 / 不能导 */
function badge(file: SubtitleFilePreview): { text: string; tone: 'ok' | 'bad' } {
  if (file.error !== null) return { text: '这一份不导', tone: 'bad' }
  return { text: `将导入 ${file.cueCount} 条`, tone: 'ok' }
}

/** 季 / 集的显示：认不出来就明说"认不出"，不打哑谜 */
function whereText(file: SubtitleFilePreview): string {
  if (file.series === null || file.episodeNo === null) return '季 / 集认不出'
  return `${LINE_SERIES_LABELS[file.series]} · 第 ${file.episodeNo} 集`
}

/** 被丢掉的条数合成一句：让主人一眼看出"为什么只剩这么点" */
function droppedText(file: SubtitleFilePreview): string {
  const parts: string[] = []
  if (file.dropped.byStyle > 0) parts.push(`OP/ED/歌词样式 ${file.dropped.byStyle} 条`)
  if (file.dropped.sign > 0) parts.push(`画面文字 ${file.dropped.sign} 条`)
  if (file.dropped.empty > 0) parts.push(`太短或空 ${file.dropped.empty} 条`)
  if (file.dropped.comment > 0) parts.push(`注释行 ${file.dropped.comment} 条`)
  return parts.length === 0 ? '没有丢弃' : `丢弃：${parts.join('、')}`
}

/** 样式名 → 中文去向，统计表里用 */
function verdictText(verdict: string): string {
  if (verdict === 'skip') return '丢弃（不是台词）'
  if (verdict === 'sign') return '丢弃（画面文字）'
  return '保留'
}
</script>

<template>
  <section class="imp" data-testid="subtitle-import" data-subtitle-import>
    <header class="imp__head">
      <h2 class="imp__title">导入字幕</h2>
      <p class="imp__desc">
        支持 .ass / .ssa / .srt 三种文本字幕，编码自动识别（UTF-8 / GBK / Big5）。选完先看统计，
        确认没问题再入库；同一份字幕重复导入不会翻倍，只会覆盖上一版。
      </p>
      <p class="imp__desc imp__desc--muted">
        注意：图形字幕（PGS / VobSub）与硬字幕要先做 OCR，这一版不支持；文件名里要能看出「第几集」
        （S01E03 / 第 3 话 / [03] 这几种都认），认不出的那一份不会导入。
      </p>
    </header>

    <div class="imp__actions">
      <button
        type="button"
        class="imp__btn imp__btn--primary"
        :disabled="state.busy.value"
        data-testid="subtitle-pick"
        data-subtitle-pick
        @click="state.pick()"
      >
        {{ state.busy.value && state.preview.value === null ? '正在读…' : '选择字幕文件…' }}
      </button>
      <button
        v-if="state.preview.value"
        type="button"
        class="imp__btn"
        :disabled="state.busy.value"
        data-testid="subtitle-confirm"
        data-subtitle-confirm
        @click="state.confirm()"
      >
        {{ canImport ? `确认入库（${state.preview.value.totalCues} 条）` : '这批不能入库' }}
      </button>
      <button
        v-if="state.preview.value || state.report.value"
        type="button"
        class="imp__btn"
        :disabled="state.busy.value"
        data-testid="subtitle-reset"
        @click="state.reset()"
      >
        清掉
      </button>
    </div>

    <p v-if="state.error.value" class="imp__error" data-testid="subtitle-error">{{ state.error.value }}</p>
    <p v-if="state.notice.value" class="imp__notice" data-testid="subtitle-notice">{{ state.notice.value }}</p>

    <!-- 预读：逐份文件 + 样式统计 -->
    <div v-if="state.preview.value" class="imp__preview" data-testid="subtitle-preview">
      <p class="imp__sum">
        共 {{ state.preview.value.files.length }} 份文件，其中可导入
        {{ state.preview.value.files.filter((f) => f.error === null).length }} 份，
        合计 {{ state.preview.value.totalCues }} 条台词。
      </p>

      <article
        v-for="file in state.preview.value.files"
        :key="file.name"
        class="file"
        :class="file.error === null ? 'file--ok' : 'file--bad'"
        data-testid="subtitle-file"
      >
        <p class="file__name">
          {{ file.name }}
          <span class="file__badge" :class="file.error === null ? 'file__badge--ok' : 'file__badge--bad'">
            {{ badge(file).text }}
          </span>
        </p>
        <p class="file__meta">
          {{ whereText(file) }} · {{ file.format.toUpperCase() }} · 编码 {{ file.encoding }} ·
          {{ droppedText(file) }}
        </p>
        <p v-if="file.error" class="file__error">{{ file.error }}</p>
        <p v-for="(warning, index) in file.warnings" :key="index" class="file__warn">{{ warning }}</p>

        <details v-if="file.stats.length > 0" class="file__styles">
          <summary class="file__styles-sum">按样式名的统计（{{ file.stats.length }} 种样式）</summary>
          <table class="file__table">
            <thead>
              <tr>
                <th>样式名</th>
                <th>条数</th>
                <th>去向</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="stat in file.stats" :key="stat.style">
                <td>{{ stat.style }}</td>
                <td class="file__num">{{ stat.count }}</td>
                <td :class="stat.verdict === 'dialogue' ? '' : 'file__drop'">{{ verdictText(stat.verdict) }}</td>
              </tr>
            </tbody>
          </table>
        </details>
      </article>

      <p v-for="(warning, index) in state.preview.value.warnings" :key="index" class="imp__warn">{{ warning }}</p>
    </div>

    <!-- 入库报告 -->
    <div v-if="state.report.value" class="imp__report" data-testid="subtitle-report">
      <p class="imp__sum">
        入库完成：新增 {{ state.report.value.inserted }} 条，覆盖旧数据 {{ state.report.value.updated }} 条，用时
        {{ state.report.value.elapsedMs }} 毫秒。
        <span v-if="state.report.value.skippedFiles > 0">另外有 {{ state.report.value.skippedFiles }} 份因为解析出 0 条被跳过。</span>
      </p>
      <ul v-if="state.report.value.byEpisode.length > 0" class="imp__by-ep">
        <li v-for="row in state.report.value.byEpisode" :key="`${row.series}-${row.episodeNo}`">
          {{ LINE_SERIES_LABELS[row.series] }} 第 {{ row.episodeNo }} 集：{{ row.count }} 条
        </li>
      </ul>
      <p v-for="(warning, index) in state.report.value.warnings" :key="index" class="imp__warn">{{ warning }}</p>
    </div>
  </section>
</template>

<style scoped>
/* 颜色 / 字号 / 间距全走令牌，本文件没有字面色值 */
.imp {
  margin-bottom: var(--myave-space-5);
  padding: var(--myave-space-4);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius);
  background: var(--myave-surface);
  box-shadow: var(--myave-shadow-card);
}

.imp__head {
  margin-bottom: var(--myave-space-3);
}

.imp__title {
  margin: 0 0 var(--myave-space-1);
  font-family: var(--myave-font-display);
  font-size: var(--myave-text-lg);
  color: var(--myave-text);
}

.imp__desc {
  margin: 0 0 var(--myave-space-1);
  font-size: var(--myave-text-sm);
  line-height: var(--myave-leading-body);
  color: var(--myave-text);
}

.imp__desc--muted {
  color: var(--myave-text-soft);
  font-size: var(--myave-text-xs);
}

.imp__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--myave-space-2);
}

.imp__btn {
  padding: 6px 14px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
  color: var(--myave-text);
  font-size: var(--myave-text-sm);
  cursor: pointer;
}

.imp__btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.imp__btn--primary {
  background: var(--myave-primary);
  border-color: var(--myave-primary);
  color: var(--myave-primary-fg);
}

.imp__error {
  margin: var(--myave-space-2) 0 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-danger);
}

.imp__notice {
  margin: var(--myave-space-2) 0 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-text-soft);
}

.imp__preview,
.imp__report {
  margin-top: var(--myave-space-3);
}

.imp__sum {
  margin: 0 0 var(--myave-space-2);
  font-size: var(--myave-text-sm);
  color: var(--myave-text);
}

.imp__warn {
  margin: var(--myave-space-1) 0 0;
  font-size: var(--myave-text-xs);
  color: var(--myave-warning);
}

.imp__by-ep {
  margin: 0;
  padding-left: 18px;
  font-size: var(--myave-text-sm);
  color: var(--myave-text);
}

.file {
  margin-bottom: var(--myave-space-2);
  padding: var(--myave-space-2) var(--myave-space-3);
  border-left: 3px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
}

.file--ok {
  border-left-color: var(--myave-success);
}

.file--bad {
  border-left-color: var(--myave-danger);
}

.file__name {
  margin: 0 0 2px;
  font-size: var(--myave-text-sm);
  color: var(--myave-text);
  word-break: break-all;
}

.file__badge {
  margin-left: var(--myave-space-2);
  padding: 1px 6px;
  border: 1px solid var(--myave-line);
  border-radius: 999px;
  font-size: var(--myave-text-xs);
}

.file__badge--ok {
  border-color: var(--myave-success);
  color: var(--myave-success);
}

.file__badge--bad {
  border-color: var(--myave-danger);
  color: var(--myave-danger);
}

.file__meta {
  margin: 0;
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
  word-break: break-all;
}

.file__error {
  margin: var(--myave-space-1) 0 0;
  font-size: var(--myave-text-xs);
  color: var(--myave-danger);
}

.file__warn {
  margin: var(--myave-space-1) 0 0;
  font-size: var(--myave-text-xs);
  color: var(--myave-warning);
}

.file__styles {
  margin-top: var(--myave-space-1);
}

.file__styles-sum {
  font-size: var(--myave-text-xs);
  color: var(--myave-primary);
  cursor: pointer;
}

.file__table {
  width: 100%;
  margin-top: var(--myave-space-1);
  border-collapse: collapse;
  font-size: var(--myave-text-xs);
}

.file__table th,
.file__table td {
  padding: 3px 6px;
  border-bottom: 1px solid var(--myave-line);
  text-align: left;
}

.file__table th {
  color: var(--myave-text-soft);
}

.file__num {
  font-family: var(--myave-font-mono);
  text-align: right;
}

.file__drop {
  color: var(--myave-warning);
}
</style>
