import type { Component } from 'vue'
import { createRouter, createWebHashHistory, type RouteRecordRaw } from 'vue-router'
import ThemeView from '@renderer/views/ThemeView.vue'
import SettingsView from '@renderer/views/SettingsView.vue'
import ChatView from '@renderer/views/ChatView.vue'
import WorkbenchView from '@renderer/views/WorkbenchView.vue'
import LinesView from '@renderer/views/LinesView.vue'

/**
 * 路由表（P2-T01 建立，P2-T03 扩成"一模块一视图"）。
 *
 * 五条路由的顺序与模块名跟说明书线框一致：主题定制 / 设置中心 / AI 聊天 / AI 工作台 / 台词剧情库。
 * P2-T03 起每条路由挂【自己的】视图组件 —— 不再是五条路由共用一个 Placeholder.vue（那会白屏式同质化）。
 * 用 hash 模式（createWebHashHistory）：打包后是 file:// 打开的，history 模式会 404；
 * hash 模式顺带满足验收里的"刷新后保持当前路由"。
 *
 * 落点说明：任务书 deliverables 写的是 apps/desktop/src/renderer/router.ts，
 * P2-T01 已按 docs/arch/01-layering.md 的目录约定放在 src/renderer/src/router/index.ts，
 * 本 task 保持原位置、不搬文件（偏差记在 apps/desktop/README.md「与任务书偏差」一节）。
 */

/** 应用名，拼 document.title 用 */
export const APP_TITLE = 'MyAve Studio'

/** 默认落点：打开应用（或 hash 认不出）时进主题定制页 */
export const DEFAULT_PATH = '/theme'

/** 一个模块 = 一个导航项 + 一条路由 + 一个视图组件（导航与路由共用这一份清单，不写两份） */
export interface ModuleNavItem {
  /** hash 路由路径，如 /theme */
  path: string
  /** 路由名，如 theme */
  name: string
  /** 模块名，导航项文字与页面标题都用它 */
  title: string
  /** 该模块的视图组件 */
  component: Component
}

export const moduleNavItems: ModuleNavItem[] = [
  { path: '/theme', name: 'theme', title: '主题定制', component: ThemeView },
  { path: '/settings', name: 'settings', title: '设置中心', component: SettingsView },
  { path: '/chat', name: 'chat', title: 'AI 聊天', component: ChatView },
  { path: '/workbench', name: 'workbench', title: 'AI 工作台', component: WorkbenchView },
  { path: '/lines', name: 'lines', title: '台词剧情库', component: LinesView }
]

const routes: RouteRecordRaw[] = [
  { path: '/', redirect: DEFAULT_PATH },
  ...moduleNavItems.map((item) => ({
    path: item.path,
    name: item.name,
    component: item.component,
    meta: { title: item.title }
  })),
  // 认不出的 hash 一律回主题定制页，别留白屏
  { path: '/:pathMatch(.*)*', redirect: DEFAULT_PATH }
]

const router = createRouter({
  history: createWebHashHistory(),
  routes
})

/**
 * 页面标题跟着路由走（可选加分项）。
 * 返回的取消函数在这里不用（路由对象与应用同生命周期），调一下只为让副作用显式。
 */
router.afterEach((to) => {
  const title = typeof to.meta.title === 'string' ? to.meta.title : ''
  document.title = title ? `${title} · ${APP_TITLE}` : APP_TITLE
})

export default router
