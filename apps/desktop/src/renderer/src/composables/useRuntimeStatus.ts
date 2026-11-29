import { ref, type Ref } from 'vue'
import type { AppInfo, DbStatus } from '@shared/types'

/**
 * 版本 / 库状态条的数据来源（P2-T03）。
 *
 * 只走 preload 已有的两个零参数白名单方法（getAppInfo / dbStatus）——
 * 不新增通道、不碰 SQL、不碰 fs。拿不到就退回提示文案，绝不抛错（"不许崩"）。
 */

/** 拿不到库状态时的占位文案（对主人可见，别写成技术黑话） */
export const DB_OFFLINE_LABEL = '库未连接'

export interface RuntimeStatus {
  /** 应用名（来自 getAppInfo，拿不到时用兜底名） */
  appName: Ref<string>
  /** 应用版本号；空字符串 = 没拿到，状态条就不显示版本号（不编一个假的） */
  appVersion: Ref<string>
  /** 一句话库状态：schema 版本 + 表数量，或 DB_OFFLINE_LABEL */
  dbLabel: Ref<string>
  /** 真去读一次；可重复调用 */
  load: () => Promise<void>
}

export function useRuntimeStatus(): RuntimeStatus {
  const appName = ref('MyAve Studio')
  const appVersion = ref('')
  const dbLabel = ref<string>(DB_OFFLINE_LABEL)

  async function load(): Promise<void> {
    // 非 Electron 环境（例如直接用浏览器开构建产物）拿不到 preload 桥 —— 保持兜底文案即可
    const api = window.myave
    if (!api) return

    try {
      const info: AppInfo = await api.getAppInfo()
      if (info.name) appName.value = info.name
      if (info.version) appVersion.value = info.version
    } catch {
      appVersion.value = ''
    }

    try {
      const status: DbStatus = await api.dbStatus()
      dbLabel.value = `库 schema v${status.schemaVersion} · ${status.tables.length} 表`
    } catch {
      dbLabel.value = DB_OFFLINE_LABEL
    }
  }

  return { appName, appVersion, dbLabel, load }
}
