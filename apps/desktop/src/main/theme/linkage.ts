/**
 * 三合一联动（P2-T08）· 纯逻辑
 *
 * 规矩（PRD F1-5 / 任务书 P2-T08）：
 *   - **默认联动**：切主题时，配色（= 主题本身）、背景图、音乐一起换；
 *   - **每项可单独解耦**：主人自己挑过背景图 / 音乐之后，那一项就"固定住"，切主题不再动它；
 *   - **可恢复联动**：把那一项切回"跟随主题"时，立刻套用当前主题对应的那一套。
 *
 * 三条设计取舍（都写在这里，免得以后有人"顺手改掉"）：
 *   1. **联动不等于硬套**：主题对应的内置位**没有素材时不动主人的选择**（现在内置背景图位就是空的）。
 *      强行套一个"取不到的位"会让界面显示不出来，那比"没跟着换"更糟。所以结果里如实回报
 *      `unavailable`，界面可以写一句"这一套还没有背景图，仍沿用你现在这张"。
 *   2. **两套内置位与两套主题同名**（mygo / mujica），所以"该套哪一位"就是 `builtin:${theme}` ——
 *      不需要第二份映射表（多一份映射就多一处漂移）。
 *   3. **手动挑选才解耦**：解耦标记由 IPC 层（人点的那条路）清掉，**联动自己套用时不改标记** ——
 *      否则第一次切主题就会把自己解耦，联动从此永远失效。
 *
 * 本文件不 import electron、也不碰 SQL：依赖全部注入，所以能在 `npm test` 里直接钉住。
 */
import type { ThemeName } from '../../shared/theme'
import type { LinkableItem } from '../data/theme'

/** 联动一项之后的结果（给界面与日志看的事实）。 */
export type LinkageItemOutcome =
  /** 跟着换了 */
  | 'applied'
  /** 这一项被主人固定住了，没动 */
  | 'pinned'
  /** 这一项跟着换，但主题对应的内置位没有素材，没动 */
  | 'unavailable'

export interface LinkageOutcome {
  theme: ThemeName
  background: LinkageItemOutcome
  audio: LinkageItemOutcome
}

/** 联动需要的全部外部能力（注入 = 可自检）。 */
export interface LinkageDeps {
  /** 这一项是否跟随主题 */
  readLink: (item: LinkableItem) => boolean
  /** 改这一项的联动标记 */
  writeLink: (item: LinkableItem, linked: boolean) => void
  /** 主题对应的内置位现在有没有素材（背景图位可能是空的） */
  isAvailable: (item: LinkableItem, theme: ThemeName) => boolean
  /** 套用主题对应的内置位（内部动作；**不改联动标记**） */
  apply: (item: LinkableItem, theme: ThemeName) => void
  /**
   * 这一项**主人以前有没有明确选过**（库里有没有那一行）。
   * 只有"从来没选过"才会在启动时被主题的默认值填上：
   * 主人明确选过（哪怕选的是"不用"）就必须尊重 —— 那是他的决定，不是"还没选"。
   */
  hasStored: (item: LinkableItem) => boolean
}

const ITEMS: LinkableItem[] = ['background', 'audio']

/**
 * 切主题之后同步两个媒体项。
 *
 * 注意调用顺序：**先写主题、再调这里**（主题是真相源，媒体是它的投影）。
 * 任何一项出问题都不该让主题切换失败 —— 所以本函数不抛错，只如实回报每项的结果。
 */
export function syncMediaToTheme(theme: ThemeName, deps: LinkageDeps): LinkageOutcome {
  const outcome: LinkageOutcome = { theme, background: 'pinned', audio: 'pinned' }
  for (const item of ITEMS) {
    if (!deps.readLink(item)) {
      outcome[item] = 'pinned'
      continue
    }
    if (!deps.isAvailable(item, theme)) {
      outcome[item] = 'unavailable'
      continue
    }
    try {
      deps.apply(item, theme)
      outcome[item] = 'applied'
    } catch {
      // 套用失败（文件刚好被删 / 选择被白名单拒）绝不往上抛：主题已经切了，
      // 这里如实报"没能跟着换"，界面照常可用。
      outcome[item] = 'unavailable'
    }
  }
  return outcome
}

/**
 * 改某一项的联动开关。**恢复联动时立刻套用一次**（否则主人点了"跟随主题"却要等下次切主题才生效，
 * 那是"看起来没反应"）。
 */
export function setItemLink(item: LinkableItem, linked: boolean, deps: LinkageDeps, theme: ThemeName): LinkageItemOutcome {
  deps.writeLink(item, linked)
  if (!linked) return 'pinned'
  if (!deps.isAvailable(item, theme)) return 'unavailable'
  try {
    deps.apply(item, theme)
    return 'applied'
  } catch {
    return 'unavailable'
  }
}

/** 一项被主人手动挑选之后要做的解耦（由 IPC 那条"人点"的路调用）。 */
export function unpinOnManualPick(item: LinkableItem, deps: LinkageDeps): void {
  deps.writeLink(item, false)
}

/**
 * 启动时把"主题自带的默认背景图 / 音乐"填上。
 *
 * 为什么需要这一步：PRD 说主题自带默认背景与音乐（F1-2 / F1-3），
 * 但**首次启动时没有任何"切换"动作**可以触发联动 —— 不填的话主人看到的就是
 * "主题是 MyGO，但背景/音乐都是空的"，那不符合"这套主题长这样"的预期。
 *
 * 三条不动的原则：
 *   1. 只有**从来没选过**（库里没有那一行）才填；主人选过"不用背景图"也是选过，必须尊重；
 *   2. 只有**跟随主题**的那一项才填（固定住的不动）；
 *   3. 主题那套没素材就不填（现在是默认情况：内置背景图位是空的）。
 */
export function applyThemeDefaultsOnStartup(theme: ThemeName, deps: LinkageDeps): LinkageOutcome {
  const outcome: LinkageOutcome = { theme, background: 'pinned', audio: 'pinned' }
  for (const item of ITEMS) {
    if (!deps.readLink(item)) {
      outcome[item] = 'pinned'
      continue
    }
    if (deps.hasStored(item)) {
      // 主人以前选过 —— 那是他的决定，启动时不覆盖（也就没有"跟着换"这回事）
      outcome[item] = 'pinned'
      continue
    }
    if (!deps.isAvailable(item, theme)) {
      outcome[item] = 'unavailable'
      continue
    }
    try {
      deps.apply(item, theme)
      outcome[item] = 'applied'
    } catch {
      outcome[item] = 'unavailable'
    }
  }
  return outcome
}
