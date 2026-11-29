/**
 * 背景音乐状态 + 播放控制（P2-T07 的界面半）
 *
 * 真相源是**库里的 settings 行**（`audio.current` + 三项偏好），本文件是它的响应式镜像：
 * 每次操作都拿主进程回的整份 state 覆盖本地，不在前端自己推演。
 *
 * 两条不许含糊的地方（PRD prd_extracted.txt:71）：
 *   1. **坏文件要有提示、且不阻断**：主进程的校验错误、以及 <audio> 自己的解码错误，
 *      都必须变成 `error` 留在界面上；音乐模块出问题绝不能让主题页不可用；
 *   2. **曲子没到位就说没到位**：`available:false` 时界面写清楚，不许静默当作能放。
 *
 * "是不是正在播放"是**本地状态**（不落库）：重启后不会自动放音乐 ——
 * 一开软件就自己响是打扰，主人点一下才放。这个取舍写在任务笔记里（P2-T07）。
 */
import { ref, type Ref } from 'vue'
import type { AudioPrefs, AudioSlot, AudioState } from '@shared/audio'
import { audioApi, type AudioApi } from '@renderer/theme/audio-api'

export interface AudioView {
  /** 可选清单（内置两首恒在最前） */
  slots: Ref<AudioSlot[]>
  /** 当前实际生效的标识（`none` = 没音乐） */
  effective: Ref<string>
  /** 库里存的值原样回报 */
  stored: Ref<string | null>
  /** 音量 / 静音 / 循环（与库里一致） */
  prefs: Ref<AudioPrefs>
  /** 需要解释一句的话（如"上次选的那首不在了"） */
  notice: Ref<string | null>
  /** 最近一次操作的错误；null = 没错 */
  error: Ref<string | null>
  /** 正在跟主进程说话 */
  busy: Ref<boolean>
  /** 是否正在播放（本地状态，不落库） */
  playing: Ref<boolean>
  /** 当前曲目的时长（秒）；0 = 还不知道 */
  duration: Ref<number>
  /** 当前播放位置（秒） */
  currentTime: Ref<number>
  /** 拉一次状态 */
  load: () => Promise<void>
  /** 选一首（内置或导入的都行） */
  select: (ref: string) => Promise<void>
  /** 导入一首本地音频（原生对话框由主进程弹） */
  importOne: () => Promise<void>
  /** 删掉一首导入的曲子 */
  remove: (ref: string) => Promise<void>
  /** 设置音量（0~1） */
  setVolume: (value: number) => Promise<void>
  /** 切换静音 */
  setMuted: (value: boolean) => Promise<void>
  /** 切换循环 */
  setLoop: (value: boolean) => Promise<void>
  /** 播放（失败时把原因留在 error 上） */
  play: () => Promise<void>
  /** 暂停 */
  pause: () => void
  /** 播放 / 暂停 */
  toggle: () => Promise<void>
  /** 由 <audio> 元素回调：把"元素自己的事实"同步进来（时长/进度/错误） */
  bindElement: (el: HTMLAudioElement | null) => void
}

/** 允许注入 api 便于自检（默认走真实 preload 桥） */
export function createAudio(api: AudioApi = audioApi): AudioView {
  const slots = ref<AudioSlot[]>([])
  const effective = ref<string>('none')
  const stored = ref<string | null>(null)
  const prefs = ref<AudioPrefs>({ volume: 0.6, muted: false, loop: false })
  const notice = ref<string | null>(null)
  const error = ref<string | null>(null)
  const busy = ref(false)
  const playing = ref(false)
  const duration = ref(0)
  const currentTime = ref(0)

  /** 真正的播放器元素（由 BackgroundMusic.vue 挂上来） */
  let element: HTMLAudioElement | null = null

  function apply(state: AudioState): void {
    slots.value = state.slots
    effective.value = state.effective
    stored.value = state.stored
    prefs.value = state.prefs
    notice.value = state.notice
    syncElement()
  }

  /** 把状态推到元素上（音量/静音/循环每一项都即时生效） */
  function syncElement(): void {
    if (!element) return
    element.volume = prefs.value.volume
    element.muted = prefs.value.muted
    element.loop = prefs.value.loop
  }

  /** 当前生效的那一首（找不到就是 null） */
  function slot(): AudioSlot | null {
    return slots.value.find((item) => item.ref === effective.value) ?? null
  }

  /** 当前该放的地址（不可用时是 null —— 界面据此写"取不到"，不去试） */
  function url(): string | null {
    const hit = slot()
    return hit && hit.available ? hit.url : null
  }

  async function run(action: () => Promise<{ ok: true; state: AudioState } | { ok: false; error: string }>): Promise<void> {
    busy.value = true
    error.value = null
    try {
      const result = await action()
      if (result.ok) {
        apply(result.state)
      } else {
        error.value = result.error
      }
    } catch (err: unknown) {
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      busy.value = false
    }
  }

  async function play(): Promise<void> {
    if (!element) {
      error.value = '播放器还没准备好'
      return
    }
    const src = url()
    if (!src) {
      error.value = '当前没有可用的曲子（可能还没选，或文件被删了）'
      return
    }
    if (element.src !== src) element.src = src
    error.value = null
    try {
      await element.play()
      playing.value = true
    } catch (err: unknown) {
      // 自动播放被拦 / 解码失败都会走到这里：如实说，页面照常可用
      playing.value = false
      error.value = '放不出来：' + (err instanceof Error ? err.message : String(err))
    }
  }

  return {
    slots,
    effective,
    stored,
    prefs,
    notice,
    error,
    busy,
    playing,
    duration,
    currentTime,
    load: () => run(() => api.list()),
    select: async (ref: string) => {
      await run(() => api.select(ref))
      // 换曲子之后重新起播（原来在放就继续放；没在放就保持暂停）
      syncElement()
      if (playing.value) await play()
    },
    importOne: async () => {
      await run(() => api.importOne())
      syncElement()
      if (url() && !error.value) await play()
    },
    remove: (ref: string) => run(() => api.remove(ref)),
    setVolume: async (value: number) => {
      // 先本地生效（拖动音量条要跟手），再落库；库里夹好的值回填
      prefs.value = { ...prefs.value, volume: value }
      syncElement()
      await run(() => api.setPrefs({ volume: value }))
    },
    setMuted: async (value: boolean) => {
      prefs.value = { ...prefs.value, muted: value }
      syncElement()
      await run(() => api.setPrefs({ muted: value }))
    },
    setLoop: async (value: boolean) => {
      prefs.value = { ...prefs.value, loop: value }
      syncElement()
      await run(() => api.setPrefs({ loop: value }))
    },
    play,
    pause: () => {
      element?.pause()
      playing.value = false
    },
    toggle: async () => {
      if (playing.value) {
        element?.pause()
        playing.value = false
        return
      }
      await play()
    },
    bindElement: (el: HTMLAudioElement | null) => {
      element = el
      if (!el) return
      el.volume = prefs.value.volume
      el.muted = prefs.value.muted
      el.loop = prefs.value.loop

      el.addEventListener('play', () => {
        playing.value = true
      })
      el.addEventListener('pause', () => {
        playing.value = false
      })
      el.addEventListener('loadedmetadata', () => {
        duration.value = Number.isFinite(el.duration) ? el.duration : 0
      })
      el.addEventListener('timeupdate', () => {
        currentTime.value = el.currentTime
      })
      el.addEventListener('ended', () => {
        playing.value = false
      })
      // 解码失败是最要命的一种"坏文件"：必须有提示、且不能把页面拖下水
      el.addEventListener('error', () => {
        playing.value = false
        const code = el.error ? el.error.code : 0
        const why = code === 4 ? '这个文件浏览器解不出来（可能已损坏，或不是真的 mp3 / wav / flac）' : '这首曲子加载失败'
        error.value = why + '。已停在这一首上，不影响其它功能，换一首或重新导入即可。'
      })
    }
  }
}

/** 页面级单例（多个组件共用同一份状态与同一个播放器元素） */
let shared: AudioView | null = null

export function useAudio(): AudioView {
  if (!shared) shared = createAudio()
  return shared
}

/** 测试用：重置单例 */
export function resetAudioForTest(): void {
  shared = null
}

/** 响应式的"当前生效那首"（找不到就是 null） */
export function effectiveAudioSlot(view: AudioView): AudioSlot | null {
  return view.slots.value.find((slot) => slot.ref === view.effective.value) ?? null
}
