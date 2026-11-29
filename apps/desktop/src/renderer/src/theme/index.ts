/*
 * 主题令牌与切换（P2-T04 建立，P2-T05 接 DB 持久化 + 全局快捷键）。
 *
 * 职责：
 *   1. 令牌的真相源在 ./tokens.css（颜色 / 字体 / 阴影 / 圆角 / 间距的变量定义）；
 *   2. 切换 = 给 <html> 换 data-theme 属性值（CSS 变量随之换值）—— **不重建 DOM、不刷新页面**；
 *   3. 选择写进 settings 表（键 theme.current，走主进程白名单 IPC），重启后恢复；
 *   4. 全局快捷键 Ctrl+Shift+T 由**主进程** globalShortcut 注册，通过专用通知通道推给这里。
 *
 * 分层：
 *   - 真相源是**库里的 settings 行**；localStorage 只是"第一帧别闪"的缓存镜像，
 *     它坏了 / 被禁用了也只是闪一下，不影响正确性（这也是两条数据不一致时以库为准的原因）。
 *   - 本文件是纯逻辑（不直接 import electron / 不直接 invoke IPC），
 *     所有外部能力从 ThemeControllerApi 注入 —— 这样单元自检能在普通 node 里跑。
 */

import { DEFAULT_THEME, isThemeName, THEMES, type ThemeName } from '@shared/theme'

export { DEFAULT_THEME, isThemeName, THEMES }
export type { ThemeName }

/** localStorage 的键名。加前缀免得跟别的 localStorage 混掉 */
export const THEME_STORAGE_KEY = 'myave.theme'

/** 全局快捷键（主进程注册的那一个，界面上也要如实写出来） */
export { THEME_SHORTCUT } from '@shared/theme-shortcut'

/**
 * 主题状态机（P2-T05）住在 `@shared/theme-controller`（纯逻辑，无 DOM），
 * 这里原样转出去，调用方只认 `@renderer/theme` 一个入口。
 */
export {
  createThemeController,
  type ThemeController,
  type ThemeControllerApi,
  type ThemeControllerOptions,
  type ThemePersistence,
  type ThemeState
} from '@shared/theme-controller'

/** 给界面用的说明文字（大白话，主人不会编程，界面上要看得懂） */
export const THEME_LABELS: Record<ThemeName, { name: string; blurb: string }> = {
  mygo: { name: 'MyGO!!!!!（白天）', blurb: '亮底 + 雾蓝紫主色 + 暖粉强调，白天看不刺眼。' },
  mujica: { name: 'Ave Mujica（黑夜）', blurb: '深紫黑底 + 暗金与玫红，晚上看不晃眼。' }
}

// ---------------------------------------------------------------------------
// 第一帧缓存（localStorage）：只是镜像，读不到就用默认，绝不抛错
// ---------------------------------------------------------------------------

export function loadCachedTheme(): ThemeName {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY)
    return isThemeName(saved) ? saved : DEFAULT_THEME
  } catch {
    return DEFAULT_THEME
  }
}

export function saveCachedTheme(theme: ThemeName): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme)
  } catch {
    // 故意吞掉：缓存写不进去不影响用应用（库里那份才是真相源）
  }
}

/** 把主题写到 <html data-theme="..."> 上（唯一改变外观的一步，只改属性、不动 DOM 树） */
export function applyTheme(theme: ThemeName): void {
  document.documentElement.dataset.theme = theme
}

/** 现在 <html> 上生效的是哪一套 */
export function currentTheme(): ThemeName {
  const now = document.documentElement.dataset.theme
  return isThemeName(now) ? now : DEFAULT_THEME
}

// ---------------------------------------------------------------------------
// 兼容旧调用（P2-T04 留下的几个函数）
// ---------------------------------------------------------------------------

/** 应用启动时调一次（在 createApp().mount() 之前的同步第一帧）：贴缓存里的主题，别闪 */
export function bootstrapTheme(): ThemeName {
  const theme = loadCachedTheme()
  applyTheme(theme)
  return theme
}

/** 切主题：改属性 + 记缓存（**写库走控制器**，这个函数只负责外观与缓存） */
export function setTheme(theme: ThemeName): ThemeName {
  applyTheme(theme)
  saveCachedTheme(theme)
  return theme
}

/** 两套来回切（按钮用） */
export function toggleTheme(): ThemeName {
  return setTheme(currentTheme() === 'mygo' ? 'mujica' : 'mygo')
}
