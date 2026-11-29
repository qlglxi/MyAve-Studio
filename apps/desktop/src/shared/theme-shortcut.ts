/**
 * 主题快捷键的**唯一定义处**（P2-T05）。
 *
 * 三边都要用到同一个字符串：
 *   - 主进程 globalShortcut.register(...)；
 *   - 渲染层界面上要如实写出"按 Ctrl+Shift+T 换主题"；
 *   - 探针要断言 isRegistered(THEME_SHORTCUT)。
 * 写三份迟早会漂移，所以钉在这里一份。
 *
 * 为什么用 `Control+Shift+T` 而不是 `CommandOrControl+Shift+T`：
 * 本机是 Windows，探针与界面都按 Control 断言；将来真要上 macOS 时，
 * 在这里改成 `CommandOrControl` 一处即可（界面文案同步跟着改）。
 */
export const THEME_SHORTCUT = 'Control+Shift+T'
