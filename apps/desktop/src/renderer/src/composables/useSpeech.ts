/**
 * 语音朗读（P4-T07）
 *
 * 用系统自带的语音（Chromium 的 speechSynthesis），**不下载模型、不联网、不塞音频文件**。
 *
 * 四条规矩（对应任务书）：
 *   1. **默认关**：不点开关永远不出声；
 *   2. 朗读失败（没语音包 / 被系统拒 / 文本太长）只把原因返回给界面，**绝不抛错**，
 *      更不许挡住文本对话；
 *   3. 每次开口前先 cancel 上一句 —— 否则连发几条会排队念到天荒地老；
 *   4. 开关记在 localStorage（这是界面偏好，不是密钥，不必进 settings 表）。
 */
import { ref, type Ref } from 'vue'

const ENABLED_KEY = 'myave.tts.enabled'
const VOICE_KEY = 'myave.tts.voice'

/** 一句话最长读多少字（再长就截断，避免念三分钟停不下来） */
export const MAX_SPEAK_CHARS = 200

export interface SpeechView {
  /** 这台机器的 Chromium 有没有语音合成能力 */
  supported: Ref<boolean>
  enabled: Ref<boolean>
  /** 可选音色（有的系统要等 voiceschanged 才有内容） */
  voices: Ref<Array<{ name: string; lang: string }>>
  voiceName: Ref<string>
  /** 最近一次朗读失败的原因（成功会被清空） */
  lastError: Ref<string | null>
  setEnabled: (value: boolean) => void
  setVoice: (name: string) => void
  /** 朗读一句；返回 ok=false 时 reason 里是给人看的原因 */
  speak: (text: string) => { ok: boolean; reason?: string }
  stop: () => void
}

function readLocal(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeLocal(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, value)
  } catch {
    // 存不了就算了：这只是个偏好
  }
}

/** 把要念的话清一下：去掉 markdown 记号与多余空白（不然会把星号念出来） */
export function speakableText(text: string): string {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, '（代码省略）')
    .replace(/[*_`#>{}[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.length > MAX_SPEAK_CHARS ? `${cleaned.slice(0, MAX_SPEAK_CHARS)}……` : cleaned
}

export function createSpeech(): SpeechView {
  const supported = ref(typeof window !== 'undefined' && 'speechSynthesis' in window)
  const enabled = ref(readLocal(ENABLED_KEY) === '1')
  const voices = ref<Array<{ name: string; lang: string }>>([])
  const voiceName = ref(readLocal(VOICE_KEY) ?? '')
  const lastError = ref<string | null>(null)

  function refreshVoices(): void {
    if (!supported.value) return
    try {
      voices.value = window.speechSynthesis.getVoices().map((voice) => ({ name: voice.name, lang: voice.lang }))
    } catch {
      voices.value = []
    }
  }
  refreshVoices()
  if (supported.value) {
    try {
      // 有些系统要等这一下才给音色列表
      window.speechSynthesis.addEventListener('voiceschanged', refreshVoices)
    } catch {
      // 加不上监听不影响朗读（用默认音色）
    }
  }

  function stopSpeaking(): void {
    if (!supported.value) return
    try {
      window.speechSynthesis.cancel()
    } catch {
      // 停不了就算了
    }
  }

  return {
    supported,
    enabled,
    voices,
    voiceName,
    lastError,

    setEnabled(value: boolean): void {
      if (!supported.value && value) {
        lastError.value = '这台机器的系统语音不可用（Chromium 没装语音包），朗读没法打开。'
        return
      }
      enabled.value = value
      writeLocal(ENABLED_KEY, value ? '1' : null)
      if (!value) stopSpeaking()
      else lastError.value = null
    },

    setVoice(name: string): void {
      voiceName.value = name
      writeLocal(VOICE_KEY, name === '' ? null : name)
    },

    speak(text: string): { ok: boolean; reason?: string } {
      if (!enabled.value) return { ok: false, reason: '朗读是关着的' }
      if (!supported.value) {
        lastError.value = '这台机器的系统语音不可用（Chromium 没装语音包）。'
        return { ok: false, reason: lastError.value }
      }
      const content = speakableText(text)
      if (content === '') return { ok: false, reason: '这句话没有可念的内容' }

      try {
        const synth = window.speechSynthesis
        synth.cancel()
        const utterance = new SpeechSynthesisUtterance(content)
        utterance.lang = 'zh-CN'
        utterance.rate = 1
        const picked = synth.getVoices().find((voice) => voice.name === voiceName.value)
        if (picked) utterance.voice = picked
        utterance.onerror = (event) => {
          lastError.value = `语音朗读失败：${event.error || '系统没给原因'}（对话不受影响）`
        }
        synth.speak(utterance)
        lastError.value = null
        return { ok: true }
      } catch (err: unknown) {
        const reason = `语音朗读失败：${err instanceof Error ? err.message : String(err)}（对话不受影响）`
        lastError.value = reason
        return { ok: false, reason }
      }
    },

    stop(): void {
      stopSpeaking()
    }
  }
}

let shared: SpeechView | null = null

export function useSpeech(): SpeechView {
  if (!shared) shared = createSpeech()
  return shared
}

export function resetSpeechForTest(): void {
  shared = null
}
