/**
 * 桌宠右键菜单（DP-05）
 *
 * 为什么不用 `PetMenu.vue`：桌宠窗口**刻意不引入 Vue**（DP-01 的决定：一个常驻小窗没必要拖一个框架），
 * 所以菜单用原生 DOM 画。菜单项只调用 preload 暴露的既有白名单方法 —— 没有"任意 IPC"这种后门。
 *
 * 菜单项（都只是入口，不在这里实现业务）：
 *   说一句       → petQuote（主进程仍会判断免打扰）
 *   打开聊天     → petOpenPage('chat')
 *   打开台词库   → petOpenPage('lines')
 *   切换主题     → setTheme(另一套)（复用 P2-T05 通道）
 *   穿透模式     → petSetClickThrough(true)（恢复靠全局快捷键 Ctrl+Shift+Alt+P）
 *   隐藏桌宠     → petHide（恢复同上）
 *
 * 注意：菜单只在**没开穿透**时可用；开了穿透之后鼠标事件已经穿到下层，点不到菜单了。
 */

import type { PetCharacter } from '@shared/pet-settings'

export type MenuAction =
  | { kind: 'quote' }
  | { kind: 'page'; page: 'chat' | 'lines' | 'theme' | 'workbench' | 'settings' }
  | { kind: 'toggle-theme' }
  | { kind: 'switch-character'; character: PetCharacter }
  | { kind: 'click-through' }
  | { kind: 'hide' }

export interface MenuItem {
  label: string
  action: MenuAction
}

/** 桌宠名字（菜单里说人话，不写 slug） */
const PET_NAME: Record<PetCharacter, string> = {
  anon: '千早爱音',
  sakiko: '丰川祥子'
}

/**
 * 菜单项表（顺序即显示顺序；文案是大白话）。
 *
 * 「换人」这一项按当前出场角色动态生成：现在是谁，就提供换到另一个的入口。
 * 加它的理由：以前换角色只能去设置页翻下拉框，藏得太深，看起来就像"只有爱音"。
 */
export function petMenuItems(current: PetCharacter = 'anon'): MenuItem[] {
  const other: PetCharacter = current === 'anon' ? 'sakiko' : 'anon'
  return [
    { label: '说一句', action: { kind: 'quote' } },
    { label: `换成${PET_NAME[other]}`, action: { kind: 'switch-character', character: other } },
    { label: '打开聊天', action: { kind: 'page', page: 'chat' } },
    { label: '打开台词库', action: { kind: 'page', page: 'lines' } },
    { label: '切换主题', action: { kind: 'toggle-theme' } },
    { label: '穿透模式（点击穿过）', action: { kind: 'click-through' } },
    { label: '隐藏桌宠', action: { kind: 'hide' } }
  ]
}

/** 默认那一份（当前角色 = 爱音） */
export const PET_MENU_ITEMS: MenuItem[] = petMenuItems('anon')

export interface MenuHandles {
  /** 关掉菜单 */
  close: () => void
}

/**
 * 在 (x, y) 处弹出菜单（窗口内坐标）；点了某一项就回调 `onPick`。
 * 再次打开会先关掉旧的那个（同一时刻只允许一个菜单）。
 */
export function openPetMenu(options: {
  x: number
  y: number
  /** 当前出场角色（决定「换成谁」那一项） */
  character?: PetCharacter
  onPick: (action: MenuAction) => void
}): MenuHandles {
  // 先清掉可能已经存在的菜单
  document.querySelectorAll('.pet-menu').forEach((node) => node.remove())

  const menu = document.createElement('div')
  menu.className = 'pet-menu'
  menu.dataset.petMenu = '1'
  menu.style.left = `${Math.max(4, Math.min(options.x, window.innerWidth - 190))}px`
  menu.style.top = `${Math.max(4, Math.min(options.y, window.innerHeight - 240))}px`

  for (const item of petMenuItems(options.character ?? 'anon')) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'pet-menu__item'
    button.textContent = item.label
    button.dataset.petMenuAction = item.action.kind
    button.addEventListener('click', (event) => {
      event.stopPropagation()
      options.onPick(item.action)
      close()
    })
    menu.appendChild(button)
  }

  document.body.appendChild(menu)

  const close = (): void => {
    menu.remove()
    window.removeEventListener('pointerdown', onOutside, true)
    window.removeEventListener('keydown', onKey, true)
  }

  // 点菜单外面就关掉（capture 阶段判断，避免被拖拽逻辑吞掉）
  const onOutside = (event: PointerEvent): void => {
    if (!menu.contains(event.target as Node)) close()
  }
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') close()
  }
  window.addEventListener('pointerdown', onOutside, true)
  window.addEventListener('keydown', onKey, true)

  return { close }
}
