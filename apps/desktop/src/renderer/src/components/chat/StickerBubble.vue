<script setup lang="ts">
import { computed } from 'vue'
import type { StickerItem } from '@shared/stickers'
import { stickerAssetUrl } from '../../theme/sticker-assets'

/**
 * 一张表情包（P4-T08）。
 *
 * 贴图现在有真图了：`assets/stickers/<id>.png`（透明底，320²），由 Vite 打包成同源资源。
 * 查找顺序：`sticker.src`（主人自定义的包）→ 内置文件名 == id → 什么都没有就退回色块 + 文字。
 * 第三条是兜底：老库、自定义包、以后新加的 id 没有图也不会白屏。
 */
const props = withDefaults(defineProps<{ sticker: StickerItem; size?: 'sm' | 'md' }>(), { size: 'md' })

const resolved = computed<string | undefined>(() => props.sticker.src ?? stickerAssetUrl(props.sticker.id))
</script>

<template>
  <span
    class="sticker"
    :class="[`sticker--${props.sticker.color}`, `sticker--${props.size}`, { 'sticker--image': resolved }]"
  >
    <img v-if="resolved" class="sticker__img" :src="resolved" :alt="props.sticker.label" draggable="false" />
    <span v-else class="sticker__label">{{ props.sticker.label }}</span>
  </span>
</template>

<style scoped>
.sticker {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: calc(var(--myave-radius) + 6px);
  box-shadow: var(--myave-shadow-card);
  line-height: var(--myave-leading-tight);
  font-family: var(--myave-font-display);
  overflow: hidden;
  user-select: none;
}

.sticker--sm {
  min-width: 48px;
  min-height: 40px;
  padding: 6px 10px;
  font-size: var(--myave-text-sm);
}

.sticker--md {
  min-width: 88px;
  min-height: 76px;
  padding: 10px 14px;
  font-size: var(--myave-text-lg);
}

.sticker__label {
  font-weight: var(--myave-font-weight-medium);
}

.sticker__img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  pointer-events: none;
}

/*
 * 有真图时：整块透明、去掉色块与阴影，只留图片本身。
 * 尺寸固定成正方形，避免不同表情的透明边距把气泡撑得忽大忽小。
 */
.sticker.sticker--image {
  background: transparent;
  box-shadow: none;
  padding: 0;
  min-width: 0;
  min-height: 0;
}

.sticker.sticker--md.sticker--image {
  width: 132px;
  height: 132px;
}

.sticker.sticker--sm.sticker--image {
  width: 56px;
  height: 56px;
}

/* 五档色块：全部走令牌，组件里不写十六进制 */
.sticker--pink {
  background: var(--myave-pink);
  color: #ffffff;
}

.sticker--sky {
  background: var(--myave-sky);
  color: #1b1c2e;
}

.sticker--haze {
  background: var(--myave-haze);
  color: #ffffff;
}

.sticker--gold {
  background: var(--myave-gold, var(--myave-warning));
  color: #1b1c2e;
}

.sticker--green {
  background: var(--myave-success);
  color: #ffffff;
}

.sticker--danger {
  background: var(--myave-danger);
  color: #ffffff;
}
</style>
