<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  BANTER_PER_HOUR_MAX,
  BANTER_PER_HOUR_MIN,
  DEFAULT_PET_SETTINGS,
  PET_CHARACTERS,
  PET_OPACITY_MIN,
  PET_SCALE_MAX,
  PET_SCALE_MIN,
  QUOTE_INTERVAL_MAX,
  QUOTE_INTERVAL_MIN,
  SIT_MINUTES_MAX,
  SIT_MINUTES_MIN,
  WATER_MINUTES_MAX,
  WATER_MINUTES_MIN
} from '@shared/pet-settings'
import type { PetCharacter, PetSettings } from '@shared/pet-settings'

/**
 * 设置中心 · 桌宠分区（DP-08）
 *
 * 只放**行为开关**：开关、出场角色、缩放、透明度、置顶、穿透、台词频率、免打扰时段。
 * 一个色值都没有（配色走 P2-T04 的令牌，审美决定不在这）。
 *
 * 每次改动立刻调用 petSaveSettings —— 即时生效由主进程应用到窗口上，
 * 同时写进 settings 表，重启还在。
 */

const settings = ref<PetSettings>({ ...DEFAULT_PET_SETTINGS })
const loading = ref(false)
const error = ref<string | null>(null)
const notice = ref<string | null>(null)

const characterLabels: Record<PetCharacter, string> = {
  anon: '千早爱音',
  sakiko: '丰川祥子'
}

onMounted(() => {
  void load()
})

async function load(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    if (!window.myave) {
      error.value = '应用接口没准备好（preload 未加载）'
      return
    }
    const result = await window.myave.petGetSettings()
    if (result.ok) settings.value = result.settings
    else error.value = result.error
  } catch (err: unknown) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

/** 改一项：先本地显示，再落库（失败就把错误摊出来，界面不装作成功） */
async function update(patch: Partial<PetSettings>): Promise<void> {
  notice.value = null
  error.value = null
  const previous = { ...settings.value }
  settings.value = { ...settings.value, ...patch }
  try {
    if (!window.myave) {
      error.value = '应用接口没准备好（preload 未加载）'
      settings.value = previous
      return
    }
    const result = await window.myave.petSaveSettings({ patch })
    if (result.ok) {
      settings.value = result.settings
      notice.value = '已保存，立刻生效。'
    } else {
      settings.value = previous
      error.value = result.error
    }
  } catch (err: unknown) {
    settings.value = previous
    error.value = err instanceof Error ? err.message : String(err)
  }
}

async function reset(): Promise<void> {
  error.value = null
  notice.value = null
  try {
    if (!window.myave) return
    const result = await window.myave.petResetSettings()
    if (result.ok) {
      settings.value = result.settings
      notice.value = '已恢复默认（旧的设置项已清掉）。'
    } else {
      error.value = result.error
    }
  } catch (err: unknown) {
    error.value = err instanceof Error ? err.message : String(err)
  }
}

/** 数字输入：转成 number 再交给 update */
function onNumber(event: Event, key: 'scale' | 'opacity' | 'quoteIntervalSec' | 'sitMinutes' | 'waterMinutes' | 'banterMaxPerHour'): void {
  const value = Number((event.target as HTMLInputElement).value)
  if (!Number.isFinite(value)) return
  const patch: Partial<PetSettings> = {}
  patch[key] = value
  void update(patch)
}

function onHour(event: Event, key: 'quietStart' | 'quietEnd'): void {
  const value = Number((event.target as HTMLSelectElement).value)
  if (!Number.isInteger(value)) return
  const patch: Partial<PetSettings> = {}
  patch[key] = value
  void update(patch)
}

const hours = computed(() => Array.from({ length: 24 }, (_, index) => index))
</script>

<template>
  <section class="pet-set" data-testid="pet-settings">
    <header class="pet-set__head">
      <h2 class="pet-set__title">AI 桌宠</h2>
      <p class="pet-set__sub">
        这些是行为开关（改完立刻生效，重启也还在）；桌宠的形象 / 动作要等素材，暂不在这一页。
      </p>
    </header>

    <p v-if="error" class="pet-set__error" role="alert" data-testid="pet-settings-error">{{ error }}</p>
    <p v-if="notice" class="pet-set__notice" data-testid="pet-settings-notice">{{ notice }}</p>
    <p v-if="loading" class="pet-set__hint">正在读设置……</p>

    <div class="pet-set__grid">
      <label class="pet-set__row">
        <span class="pet-set__label">显示桌宠</span>
        <input
          type="checkbox"
          :checked="settings.enabled"
          data-testid="pet-enabled"
          @change="update({ enabled: ($event.target as HTMLInputElement).checked })"
        />
        <span class="pet-set__hint">关掉之后主窗口照常使用（桌宠只是不显示）</span>
      </label>

      <label class="pet-set__row">
        <span class="pet-set__label">出场角色</span>
        <select
          class="pet-set__select"
          :value="settings.character"
          data-testid="pet-character"
          @change="update({ character: ($event.target as HTMLSelectElement).value as PetCharacter })"
        >
          <option v-for="item in PET_CHARACTERS" :key="item" :value="item">{{ characterLabels[item] }}</option>
        </select>
      </label>

      <label class="pet-set__row">
        <span class="pet-set__label">大小（{{ settings.scale.toFixed(2) }}×）</span>
        <input
          type="range"
          :min="PET_SCALE_MIN"
          :max="PET_SCALE_MAX"
          step="0.05"
          :value="settings.scale"
          data-testid="pet-scale"
          @change="onNumber($event, 'scale')"
        />
      </label>

      <label class="pet-set__row">
        <span class="pet-set__label">透明度（{{ Math.round(settings.opacity * 100) }}%）</span>
        <input
          type="range"
          :min="PET_OPACITY_MIN"
          max="1"
          step="0.05"
          :value="settings.opacity"
          data-testid="pet-opacity"
          @change="onNumber($event, 'opacity')"
        />
      </label>

      <label class="pet-set__row">
        <span class="pet-set__label">总在最前面</span>
        <input
          type="checkbox"
          :checked="settings.alwaysOnTop"
          data-testid="pet-always-on-top"
          @change="update({ alwaysOnTop: ($event.target as HTMLInputElement).checked })"
        />
      </label>

      <label class="pet-set__row">
        <span class="pet-set__label">点击穿透（鼠标穿到下层）</span>
        <input
          type="checkbox"
          :checked="settings.clickThrough"
          data-testid="pet-click-through"
          @change="update({ clickThrough: ($event.target as HTMLInputElement).checked })"
        />
        <span class="pet-set__hint">开了之后按 Ctrl+Shift+Alt+P 才能把它叫回来</span>
      </label>

      <label class="pet-set__row">
        <span class="pet-set__label">台词间隔（{{ settings.quoteIntervalSec }} 秒）</span>
        <input
          type="range"
          :min="QUOTE_INTERVAL_MIN"
          :max="QUOTE_INTERVAL_MAX"
          step="10"
          :value="settings.quoteIntervalSec"
          data-testid="pet-quote-interval"
          @change="onNumber($event, 'quoteIntervalSec')"
        />
        <span class="pet-set__hint">间隔越长越安静；这一项与免打扰叠加生效</span>
      </label>

      <label class="pet-set__row">
        <span class="pet-set__label">陪伴提醒（久坐 / 喝水）</span>
        <input
          type="checkbox"
          :checked="settings.companionEnabled"
          data-testid="pet-companion-enabled"
          @change="update({ companionEnabled: ($event.target as HTMLInputElement).checked })"
        />
        <span class="pet-set__hint">默认关着；开了才会偶尔提醒一句，不会弹窗打断</span>
      </label>

      <label class="pet-set__row">
        <span class="pet-set__label">久坐提醒（{{ settings.sitMinutes }} 分钟）</span>
        <input
          type="range"
          :min="SIT_MINUTES_MIN"
          :max="SIT_MINUTES_MAX"
          step="5"
          :value="settings.sitMinutes"
          data-testid="pet-sit-minutes"
          @change="onNumber($event, 'sitMinutes')"
        />
      </label>

      <label class="pet-set__row">
        <span class="pet-set__label">喝水提醒（{{ settings.waterMinutes }} 分钟）</span>
        <input
          type="range"
          :min="WATER_MINUTES_MIN"
          :max="WATER_MINUTES_MAX"
          step="5"
          :value="settings.waterMinutes"
          data-testid="pet-water-minutes"
          @change="onNumber($event, 'waterMinutes')"
        />
      </label>

      <label class="pet-set__row">
        <span class="pet-set__label">两只互相吐槽（彩蛋）</span>
        <input
          type="checkbox"
          :checked="settings.banterEnabled"
          data-testid="pet-banter-enabled"
          @change="update({ banterEnabled: ($event.target as HTMLInputElement).checked })"
        />
        <span class="pet-set__hint">默认关着；开了才会在整点 / 深夜 / 很久没操作 / 出图完成时冒两句（原创二创台词，不是官方台词）</span>
      </label>

      <label v-if="settings.banterEnabled" class="pet-set__row">
        <span class="pet-set__label">每小时最多 {{ settings.banterMaxPerHour }} 次</span>
        <input
          type="range"
          :min="BANTER_PER_HOUR_MIN"
          :max="BANTER_PER_HOUR_MAX"
          step="1"
          :value="settings.banterMaxPerHour"
          data-testid="pet-banter-max"
          @change="onNumber($event, 'banterMaxPerHour')"
        />
        <span class="pet-set__hint">拉到 0 就等于不说（也可以直接把上面那个开关关掉）</span>
      </label>

      <label class="pet-set__row">
        <span class="pet-set__label">免打扰</span>
        <input
          type="checkbox"
          :checked="settings.quietEnabled"
          data-testid="pet-quiet-enabled"
          @change="update({ quietEnabled: ($event.target as HTMLInputElement).checked })"
        />
      </label>

      <label class="pet-set__row">
        <span class="pet-set__label">免打扰时段</span>
        <span class="pet-set__hours">
          <select
            class="pet-set__select"
            :value="settings.quietStart"
            data-testid="pet-quiet-start"
            @change="onHour($event, 'quietStart')"
          >
            <option v-for="hour in hours" :key="hour" :value="hour">{{ String(hour).padStart(2, '0') }}:00</option>
          </select>
          <span>到</span>
          <select
            class="pet-set__select"
            :value="settings.quietEnd"
            data-testid="pet-quiet-end"
            @change="onHour($event, 'quietEnd')"
          >
            <option v-for="hour in hours" :key="hour" :value="hour">{{ String(hour).padStart(2, '0') }}:00</option>
          </select>
        </span>
      </label>
    </div>

    <div class="pet-set__actions">
      <button type="button" class="pet-set__btn" data-testid="pet-reset" @click="reset">恢复默认</button>
    </div>
  </section>
</template>

<style scoped>
/* 颜色全走令牌；本文件没有任何字面色值 */
.pet-set {
  margin-bottom: var(--myave-space-5);
  padding: var(--myave-space-4);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius);
  background: var(--myave-surface);
  box-shadow: var(--myave-shadow-card);
}

.pet-set__head {
  margin-bottom: var(--myave-space-3);
}

.pet-set__title {
  margin: 0 0 var(--myave-space-1);
  font-family: var(--myave-font-display);
  font-size: var(--myave-text-lg);
  color: var(--myave-text);
}

.pet-set__sub {
  margin: 0;
  font-size: var(--myave-text-sm);
  line-height: var(--myave-leading-body);
  color: var(--myave-text-soft);
}

.pet-set__error {
  margin: var(--myave-space-1) 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-danger);
}

.pet-set__notice {
  margin: var(--myave-space-1) 0;
  font-size: var(--myave-text-sm);
  color: var(--myave-success);
}

.pet-set__hint {
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.pet-set__grid {
  display: grid;
  gap: var(--myave-space-2);
}

.pet-set__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--myave-space-2);
  font-size: var(--myave-text-sm);
  color: var(--myave-text);
}

.pet-set__label {
  min-width: 180px;
  color: var(--myave-text);
}

.pet-set__select {
  padding: 3px 6px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-bg);
  color: var(--myave-text);
  font-size: var(--myave-text-sm);
}

.pet-set__hours {
  display: flex;
  align-items: center;
  gap: var(--myave-space-1);
  color: var(--myave-text-soft);
  font-size: var(--myave-text-sm);
}

.pet-set__btn {
  padding: 5px 12px;
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
  color: var(--myave-text);
  font-size: var(--myave-text-sm);
  cursor: pointer;
}

.pet-set__actions {
  margin-top: var(--myave-space-3);
}
</style>
