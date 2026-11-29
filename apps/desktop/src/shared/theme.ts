export const THEMES = ['mygo', 'mujica'] as const
export type ThemeName = (typeof THEMES)[number]
export const DEFAULT_THEME: ThemeName = 'mygo'
export function isThemeName(value: unknown): value is ThemeName {
  return value === 'mygo' || value === 'mujica'
}
export function assertThemeName(value: unknown): asserts value is ThemeName {
  if (!isThemeName(value)) throw new Error('主题必须是 mygo 或 mujica')
}
