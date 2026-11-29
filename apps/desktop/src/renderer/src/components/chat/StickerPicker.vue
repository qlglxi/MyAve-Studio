<script setup lang="ts">
import { computed } from 'vue'
import { packFor, type StickerPack } from '@shared/stickers'
import StickerBubble from './StickerBubble.vue'

/**
 * 表情包面板（P4-T08）。
 *
 * 只给「当前这个角色」的包 —— 让祥子发爱音的表情包就串台了，所以这里按 slug 取包，
 * 取不到就退回 common（谁都能用的那几张）。
 */
const props = defineProps<{ packs: StickerPack[]; slug: string; characterName: string }>()

const emit = defineEmits<{ pick: [id: string] }>()

const pack = computed<StickerPack>(() => packFor(props.packs, props.slug) ?? { slug: 'common', name: '通用', items: [] })
</script>

<template>
  <div class="picker" data-testid="chat-sticker-picker">
    <p class="picker__head">{{ props.characterName }}的表情包</p>
    <div v-if="pack.items.length === 0" class="picker__empty">这个角色还没有表情包</div>
    <div v-else class="picker__grid">
      <button
        v-for="item in pack.items"
        :key="item.id"
        type="button"
        class="picker__item"
        :data-testid="`chat-sticker-${item.id}`"
        :title="item.label"
        @click="emit('pick', item.id)"
      >
        <StickerBubble :sticker="item" size="sm" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.picker {
  padding: var(--myave-space-2);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius);
  background: var(--myave-surface);
  box-shadow: var(--myave-shadow-pop);
}

.picker__head {
  margin: 0 0 var(--myave-space-2);
  font-family: var(--myave-font-display);
  font-size: var(--myave-text-sm);
  color: var(--myave-text);
}

.picker__grid {
  display: grid;
  grid-template-columns: repeat(4, 56px);
  gap: var(--myave-space-1);
  max-height: 208px;
  overflow-y: auto;
}

.picker__item {
  padding: 0;
  border: 0;
  border-radius: calc(var(--myave-radius) + 6px);
  background: transparent;
  cursor: pointer;
}

.picker__item:hover {
  outline: 2px solid var(--myave-focus-ring);
}

.picker__empty {
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}
</style>
