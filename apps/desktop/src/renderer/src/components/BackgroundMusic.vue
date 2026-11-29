<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { effectiveAudioSlot, useAudio } from '@renderer/composables/useAudio'
import { useBackgrounds } from '@renderer/composables/useBackgrounds'
import { onMediaResync } from '@renderer/theme/media-resync'

/**
 * 全局背景音乐播放器（P2-T07）—— 只挂一个 <audio>，不画界面。
 *
 * 为什么挂在壳层（AppShell）而不是主题页里：
 *   切到别的页面时主题页会卸载，<audio> 跟着没了 —— 音乐就断了。
 *   挂在壳层 = 整个应用生命周期只存在一个播放器元素；控制界面在主题页
 *   （读的是同一个 useAudio 单例，见 composables/useAudio.ts）。
 *
 * 这里还兼一个职责（P2-T08）：**订阅"媒体状态可能变了"的广播**。
 * 切主题时主进程会把背景图/音乐一起换掉，渲染层这两个镜像要重读一次 ——
 * 本组件常驻（壳层），是放这个订阅最稳的地方。
 *
 * src 由状态决定（`myave-audio://track/<标识>`，协议白名单地址）。
 */
const audio = useAudio()
const backgrounds = useBackgrounds()
const el = ref<HTMLAudioElement | null>(null)

const current = computed(() => effectiveAudioSlot(audio))
const src = computed(() => (current.value && current.value.available ? current.value.url : null))

let offResync: (() => void) | null = null

onMounted(() => {
  audio.bindElement(el.value)
  void audio.load()
  offResync = onMediaResync(() => {
    // 三合一联动换过曲子/背景图之后重读。
    // **正在放就接着放**：换曲必然要换 <audio> 的 src，而改 src 会把元素打回暂停态 ——
    // 第一版只 load 不 resume，探针测出"切主题把音乐切停了"（P2-T08 的"切换不打断进行中任务"）。
    // 注意：换曲本身不可避免有一个极短的加载间隙（不是真正的无缝串流），
    // 但**状态上不会变成"停着不动"** —— 主人不用再点一次播放。
    const wasPlaying = audio.playing.value
    void (async () => {
      await audio.load()
      if (wasPlaying && !audio.error.value) await audio.play()
    })()
    void backgrounds.load()
  })
})

onBeforeUnmount(() => {
  audio.bindElement(null)
  offResync?.()
  offResync = null
})
</script>

<template>
  <!-- preload="metadata"：一选中就拿到时长（界面要显示 0:00 / 3:21），但不会自动播放 -->
  <audio ref="el" :src="src ?? undefined" data-audio-element hidden preload="metadata" />
</template>
