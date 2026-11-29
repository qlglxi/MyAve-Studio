/**
 * IPC · 白名单注册总入口（P2-T02）
 *
 * 规矩（详见本目录 README）：
 *   1. 一个通道一个 handler，通道名只从 '@shared/ipc-channels' 取，三边不许写裸字符串；
 *   2. **禁止通用 SQL 透传**（不许出现 db:query / db:run 这类入口）；
 *   3. 禁止 fs 透传、禁止把密钥交给渲染层；
 *   4. 返回值必须是 '@shared/types' 里声明过的类型。
 *
 * handler 一律在主进程启动、窗口创建**之前**注册好，避免渲染层第一帧就 invoke 到空通道。
 */
import type { BrowserWindow } from 'electron'
import { registerAppInfoHandler } from './app-info'
import { registerDataHandlers } from './db'
import type { DbContext } from './db'
import { registerThemeHandlers } from './theme'
import type { ThemeLinkageBridge, ThemeShortcutRegistry } from './theme'
import { registerBackgroundHandlers } from './backgrounds'
import { registerAudioHandlers } from './audio'
import { registerCustomThemeHandlers } from './custom-theme'
import { registerAiHandlers } from './ai'
import { registerLineHandlers } from './lines'
import { registerLineExportHandler } from './lines-export'
import { registerLinesBrowseHandlers } from './lines-browse'
import { registerLinesAnalysisHandlers } from './lines-analysis'
import { registerChatHandlers } from './chat'
import { registerRoleplayHandlers } from './roleplay'
import { registerCharacterHandlers } from './characters'
import { registerPetHandlers } from './pet'
import { registerWorkbenchHandlers } from './workbench'
import type { BackgroundRuntime } from '@main/backgrounds/runtime'
import type { AudioRuntime } from '@main/audio/runtime'
import type { AiConfigState } from '@shared/types'
import type { AiService } from '@main/ai/service'
import type { ComfyRunner } from '@main/workbench/process'
import type { OutputStore } from '@main/workbench/outputs'

export type { DbContext } from './db'
export type { ThemeShortcutRegistry } from './theme'

export interface IpcRegistration {
  /** 摘掉全部 handler（测试与热重载用） */
  dispose: () => void
}

/**
 * 一次性注册所有白名单通道。
 *
 * `getBackgrounds` / `getAudio` 传的是**取值函数**：这两个运行时是 ready 之后才建起来的，
 * 传对象会拿到当时的 null；传函数则每次 invoke 现取，晚一步建好也接得上。
 */
export function registerIpcHandlers(
  db: DbContext,
  themeShortcut: ThemeShortcutRegistry,
  getBackgrounds: () => BackgroundRuntime | null,
  getAudio: () => AudioRuntime | null,
  linkage: ThemeLinkageBridge,
  /** 取值函数：AI 服务是 ready 之后才建起来的（要等 safeStorage 可用） */
  getAi: () => AiService | null,
  /** 用量区要按配置列名字，这里现取一次配置状态 */
  getAiConfigs: () => AiConfigState,
  /** 主窗口不在时新建一扇（DP-06：主窗口关了，点桌宠也要能用） */
  ensureMainWindow: () => BrowserWindow | null,
  /** 陪伴提醒调度器（DP-07）；关着时为 null */
  getReminderScheduler: () => { acknowledge: (kind: 'sit' | 'water') => void } | null = () => null,
  /** ComfyUI 进程管理器（P5-T07）；安装探测之前是 null */
  getWorkbenchRunner: () => ComfyRunner | null = () => null,
  /** 在文件管理器里定位今天的日志（路径只由壳层算） */
  openWorkbenchLog: () => Promise<{ ok: true } | { ok: false; error: string }> = async () => ({
    ok: false,
    error: '日志位置还没准备好'
  }),
  /** 出图结果仓库（P5-T03） */
  getWorkbenchOutputs: () => OutputStore | null = () => null
): IpcRegistration {
  const disposers = [
    registerAppInfoHandler(),
    registerDataHandlers(db),
    registerThemeHandlers(db, themeShortcut, linkage),
    // 手动挑背景图 / 音乐要解耦联动（P2-T08）：由壳层给的桥来写标记
    registerBackgroundHandlers(getBackgrounds, () => linkage.set('background', false)),
    registerAudioHandlers(getAudio, () => linkage.set('audio', false)),
    registerCustomThemeHandlers(db),
    // 设置中心（P2-T10~T14）：配置 / 密钥 / 连通性 / 多配置 / 用量
    registerAiHandlers(getAi, getAiConfigs),
    // 台词检索（P3-T02）：只读，参数只有结构化条件（lines:search）
    registerLineHandlers(db),
    // 台词导出（P3-T07）：会把台词写成文件，所以单独一条通道（保存对话框在主进程弹）
    registerLineExportHandler(db),
    // 剧情浏览（P3-T06）：概览只读 + 两条窄写（集标题 / 名场面标记）
    registerLinesBrowseHandlers(db),
    // AI 剧情分析批处理（P3-T05）：预览 → 确认 → 开跑 → 轮询进度 → 可取消
    registerLinesAnalysisHandlers(db, getAi),
    // AI 聊天（P4-T02/T03）：会话与消息落库；发送走 getAi() 当前网关（没配好就如实报）
    registerChatHandlers(db, getAi),
    // 角色扮演配置（P4-T08）：世界书 / 用户设定框架 / 表情包 / 语料统计
    registerRoleplayHandlers(db),
    // 角色管理（P4-T04/T06）：自建表单 + 角色卡导入导出；P4-T05 起接上制造站的 AI 辅助
    registerCharacterHandlers(db, getAi),
    // 桌宠台词气泡（DP-04）+ 点击进聊天（DP-06）
    // AI 工作台（P5-T01/T02）：检测 ComfyUI + 官方下载引导；P5-T07 起接上进程管理，P5-T03 起取输出图
    registerWorkbenchHandlers(getWorkbenchRunner, openWorkbenchLog, getWorkbenchOutputs),
    registerPetHandlers(db, { ensureMainWindow, getReminderScheduler })
  ]
  return {
    dispose: () => {
      for (const dispose of disposers) dispose()
    }
  }
}
