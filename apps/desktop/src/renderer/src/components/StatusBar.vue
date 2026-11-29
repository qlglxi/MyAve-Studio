<script setup lang="ts">
import { onMounted } from 'vue'
import { useRuntimeStatus } from '@renderer/composables/useRuntimeStatus'

/**
 * 底部状态条（P2-T03）：应用版本 + 库状态。P2-T04 起配色全走令牌。
 *
 * 库状态那一格顺手验证 P2-T02 的 preload 白名单通道还通 —— 读的是 window.myave.dbStatus()，
 * 拿不到就显示「库未连接」，不抛错、不白屏。
 */
const { appName, appVersion, dbLabel, load } = useRuntimeStatus()

onMounted(() => {
  void load()
})
</script>

<template>
  <footer class="statusbar" aria-label="版本与库状态">
    <span class="statusbar__item">{{ appName }}</span>
    <span v-if="appVersion" class="statusbar__item">v{{ appVersion }}</span>
    <span class="statusbar__item statusbar__item--db">{{ dbLabel }}</span>
  </footer>
</template>

<style scoped>
/* 颜色全走 --myave-* 令牌（src/renderer/src/theme/tokens.css），本文件没有字面色值 */
.statusbar {
  display: flex;
  align-items: center;
  gap: var(--myave-space-3);
  padding: var(--myave-space-1) var(--myave-space-3);
  border-top: 1px solid var(--myave-line);
  background: var(--myave-surface-2);
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.statusbar__item--db {
  color: var(--myave-text-soft);
}
</style>
