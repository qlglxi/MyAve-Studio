/**
 * 跨进程共享的类型契约（P2-T01 建立，P2-T02 扩展数据层部分）。
 * 只放类型，不放运行时代码；主进程 / preload / 渲染层三边共用。
 */

/** 应用基础信息 —— 用来证明 preload 白名单通道确实能通。 */
export interface AppInfo {
  /** 应用名 */
  name: string
  /** 应用版本号 */
  version: string
  /** Electron 版本号 */
  electron: string
  /** Node 版本号 */
  node: string
  /** 是否开发模式（未打包） */
  isDev: boolean
}

// ---------------------------------------------------------------------------
// 数据层（P2-T02）
// ---------------------------------------------------------------------------

/** 一个表名 + 行数。 */
export interface TableCount {
  /** 表名（SQLite 里的真实名字，如 episodes / lines_fts） */
  name: string
  /** 行数（FTS5 虚表也能 count，外挂的影子表不算） */
  rows: number
}

/**
 * 库状态快照 —— 渲染层能看到的全部「库信息」。
 *
 * 刻意只给「版本 + 表名 + 行数 + 两处探针结论」：
 * 渲染层永远拿不到 SQL 结果集之外的任何东西，也拿不到任意查询能力。
 */
export interface DbStatus {
  /** 库文件绝对路径（开发期便于确认 Electron 与 Python 用的是同一个库） */
  file: string
  /** schema.sql 绝对路径（证明迁移读的是仓库那一份唯一真相源） */
  schema: string
  /** 当前 schema 版本号（0 = 空库，1 = P1 的六表版本） */
  schemaVersion: number
  /** 日志模式（DELETE / WAL / ...） */
  journalMode: string
  /** 连接上 PRAGMA foreign_keys 的实际取值（必须 true） */
  foreignKeys: boolean
  /** 全部非 SQLite 内部表（含 lines_fts），按业务表优先排序 */
  tables: string[]
  /** 六张业务表的行数（顺序固定，便于人眼对照） */
  counts: TableCount[]
  /** 内容外挂的 FTS5 索引里现有多少行 */
  ftsRows: number
  /** 外键探针：非法 episode_id 是否真被拒绝（true = 拦住了） */
  foreignKeysEnforced: boolean
}

/** 角色卡（只读投影；persona 等长文本留给后续任务） */
export interface CharacterSummary {
  /** 角色唯一编号 */
  id: number
  /** 英文 id（与资料站一致，如 tomori） */
  slug: string
  /** 中文名 */
  name: string
  /** 罗马音 */
  nameEn: string | null
  /** 所属乐队：mygo | avemujica | null */
  band: string | null
  /** 主题色 #RRGGBB */
  color: string | null
  /** 头像相对路径；空 = 等主人出图 */
  avatar: string | null
  /** 采样温度 */
  temperature: number
  /** 是否 10 名默认角色 */
  isDefault: boolean
  /** 是否上架可用 */
  isEnabled: boolean
}

/** 剧集骨架（title / airDate 留空给 P3-T06） */
export interface EpisodeSummary {
  /** 集数唯一编号 */
  id: number
  /** 季：mygo | avemujica */
  series: string
  /** 季内序号 1..13 */
  episodeNo: number
  /** 集标题，暂空 */
  title: string | null
  /** 播出日期 YYYY-MM-DD，可空 */
  airDate: string | null
}

/**
 * preload 通过 contextBridge 暴露给渲染层的能力。
 *
 * 边界（P2-T02 守死）：
 *  - 白名单式，一个方法一个通道，方法名必须语义化；
 *  - **没有** `runSql(sql)` / `query(sql)` / `exec(sql)` 这类通用透传；
 *  - 没有 fs、没有 better-sqlite3、没有路径参数（库路径不给渲染层选）；
 *  - 不放任何密钥明文（P1-T06 定：只暴露 hasKey）。
 */
export type ThemeResult = { ok: true; theme: import('./theme').ThemeName } | { ok: false; error: string }
export interface ThemeShortcutStatus { available: boolean; error?: string }

// ---------------------------------------------------------------------------
// 背景图（P2-T06）
// ---------------------------------------------------------------------------

/**
 * 背景图的类型契约定义在 './backgrounds'（共享常量也放那儿，preload 与渲染层都引用同一份）。
 * 这里原样转出去，调用方只认 '@shared/types' 一个入口即可。
 */
export type { BackgroundSlot, BackgroundState, BackgroundRef } from './backgrounds'
export type BackgroundResult = { ok: true; state: import('./backgrounds').BackgroundState } | { ok: false; error: string }

// ---------------------------------------------------------------------------
// 背景音乐（P2-T07）
// ---------------------------------------------------------------------------

/**
 * 音乐的类型契约定义在 './audio'（共享常量也放那儿，preload 与渲染层都引用同一份）。
 */
export type { AudioSlot, AudioState, AudioRef, AudioPrefs, AudioFormat } from './audio'
export type AudioResult = { ok: true; state: import('./audio').AudioState } | { ok: false; error: string }

// ---------------------------------------------------------------------------
// 三合一联动（P2-T08）
// ---------------------------------------------------------------------------

/** 可联动的两项（配色=主题本身，不需要开关）。 */
export type LinkableItem = 'background' | 'audio'

/** 一项联动动作的结果：跟着换了 / 被固定 / 主题那套没素材。 */
export type LinkageItemOutcome = 'applied' | 'pinned' | 'unavailable'

/** 两个开关的当前值（true = 跟随主题）。 */
export type ThemeLinkageState = Record<LinkableItem, boolean>

export type ThemeLinkageResult =
  | { ok: true; linkage: ThemeLinkageState; outcome?: LinkageItemOutcome }
  | { ok: false; error: string }

// ---------------------------------------------------------------------------
// 自定义配色方案（P2-T09）
// ---------------------------------------------------------------------------

/**
 * 类型与校验都在 './custom-theme'（共享常量也放那儿，preload 与渲染层引用同一份）。
 */
export type { CustomTheme, CustomThemeState, CustomThemeToken } from './custom-theme'
export type CustomThemeResult = { ok: true; state: import('./custom-theme').CustomThemeState } | { ok: false; error: string }

// ---------------------------------------------------------------------------
// 设置中心 · AI 接口配置与用量（P2-T10 ~ P2-T14）
// ---------------------------------------------------------------------------

/**
 * 类型与校验都在 './ai-config'（预加载与渲染层引用同一份）。
 * **注意这里没有密钥字段**：密钥只存在于主进程的加密存储里，渲染层只能看到 hasKey 布尔。
 */
export type { AiConfig, AiConfigState, AiTestResult, AiTestResponse, AiUsageResult, AiUsageTotals, AiUsageState } from './ai-config'
export type AiConfigResult = { ok: true; state: import('./ai-config').AiConfigState } | { ok: false; error: string }

// ---------------------------------------------------------------------------
// 台词检索（P3-T02 界面半）
// ---------------------------------------------------------------------------

/**
 * 类型与校验都在 './lines'（共享常量也放那儿，preload / 渲染层 / 主进程引用同一份）。
 * 请求里只有「关键词 + 季 / 集 / 角色 + 翻页」——**没有任何 SQL / 表名 / 路径字段**。
 */
export type {
  LineSearchHit,
  LineSearchMode,
  LineSearchPayload,
  LineSearchRequest,
  LineSearchResult,
  LineSeries
} from './lines'

// 台词导出（P3-T07）：请求与结果，主进程 / preload / 渲染层共用同一份
export type { LineExportRequest, LineExportResult, ExportFormat, ExportRow } from './lines-export'

// 画面预览（P3-T03）：状态、帧窗口、拿不到图的原因；协议与常量也在这里
export type {
  LineShotFrame,
  LineShotFrames,
  LineShotResult,
  LineShotState,
  ShotCandidate,
  ShotMissingReason
} from './lines-shot'
export { SHOT_EXTENSIONS, SHOT_NEIGHBOR_RADIUS, SHOT_PROTOCOL } from './lines-shot'

// 桌宠台词气泡（DP-04）
export type { PetQuote, PetQuoteResult, QuietHours } from './pet-quotes'

// 桌面陪伴（DP-07）
export type { ReminderKind, ReminderMessage } from './pet-companion'

// AI 工作台（P5-T01 / T02 / T05 / T06）
export type {
  GpuDevice,
  GpuProbeResult,
  GpuTier,
  WorkbenchHistoryResult,
  WorkbenchProbe,
  WorkbenchState,
  WorkbenchSubmitResult,
  WorkflowFileInfo,
  WorkflowPickResult
} from './workbench'
export { gpuTier, GPU_TIER_TEXT, describeDevice } from './workbench'
export { COMFYUI_DEFAULT_ENDPOINT, COMFYUI_OFFICIAL_DOWNLOAD, WORKBENCH_STATE_TEXT } from './workbench'

// 桌宠设置（DP-08）
export type { PetSettings, PetSettingsResult, PetCharacter } from './pet-settings'
export { DEFAULT_PET_SETTINGS, PET_CHARACTERS } from './pet-settings'

// 角色管理（P4-T04 自建表单 / P4-T06 导入导出）
export type {
  CharacterCardFile,
  CharacterDraft,
  CharacterDraftResult,
  CharacterExportResult,
  CharacterImportReport,
  CharacterImportResult,
  CharacterOkResult,
  CharacterRecord,
  CharactersResult,
  CharacterSummaryRow
} from './characters'

// AI 聊天（P4-T01~T03）：会话 / 消息 / 发送结果的契约
export type {
  ChatCharacter,
  ChatCharactersResult,
  ChatMessageRow,
  ChatMessagesResult,
  ChatOkResult,
  ChatSendResponse,
  ChatSessionResult,
  ChatSessionsResult,
  ChatSessionSummary
} from './chat'

// 剧情浏览（P3-T06）：概览与两条窄写操作的契约
export type {
  CharacterOverview,
  EpisodeOverview,
  EpisodeTitleInput,
  ImportanceInput,
  LandmarkLine,
  LinesOverview,
  LinesOverviewMutation,
  LinesOverviewResult,
  LinesPageRequest,
  LinesPageResult,
  BrowseLine,
  CharacterAssignInput,
  CharacterAssignResult
} from './lines-browse'

// 字幕导入（P3-T01）：预读结果与入库报告，主进程 / preload / 渲染层共用同一份
export type {
  SubtitlePreview,
  SubtitlePreviewResult,
  SubtitleImportReport,
  SubtitleImportResult,
  SubtitleFilePreview,
  SubtitleStyleStat,
  SubtitleDropped
} from './subtitles'

/** 渲染层上报的异常（第 7 周辅助功能）：字段长度由主进程二次截断，界面上限只是礼貌 */
export interface RendererErrorPayload {
  message: string
  stack?: string
  source?: string
}

export interface MyaveApi {
  getTheme: () => Promise<ThemeResult>
  setTheme: (theme: import('./theme').ThemeName) => Promise<ThemeResult>
  getThemeShortcutStatus: () => Promise<ThemeShortcutStatus>
  /** Dedicated whitelist notification; Electron event and arbitrary channels are never exposed. */
  onThemeToggle: (callback: () => void) => () => void
  /** 上报渲染层未捕获的异常（第 7 周辅助功能）：只写日志，不等待回执 */
  reportRendererError: (payload: RendererErrorPayload) => void
  /** 取应用基础信息 */
  getAppInfo: () => Promise<AppInfo>
  /** 取库状态：schema 版本 + 表清单 + 各表行数 + 两处探针结论 */
  dbStatus: () => Promise<DbStatus>
  /** 取 10 名默认角色（+ 之后自建的角色） */
  listCharacters: () => Promise<CharacterSummary[]>
  /** 取两季共 26 集骨架 */
  listEpisodes: () => Promise<EpisodeSummary[]>

  // 背景图（P2-T06）—— 五条语义化方法，**没有一条带路径 / URL 参数**：
  /** 取背景图清单 + 当前选择（缺图时 available=false，界面画占位） */
  listBackgrounds: () => Promise<BackgroundResult>
  /** 选一个背景：只接受"标识"（none / builtin:mygo / builtin:mujica / custom:<文件名>） */
  setBackground: (ref: string) => Promise<BackgroundResult>
  /** 导入一张本地图片：**无参数**，文件由主进程自己弹系统对话框挑 */
  importBackground: () => Promise<BackgroundResult>
  /** 显式删除一张导入的图（内置图位删不掉） */
  removeBackground: (ref: string) => Promise<BackgroundResult>

  // 背景音乐（P2-T07）—— 同样是语义化方法，**没有一条带路径 / URL 参数**：
  /** 取音乐清单 + 当前选择 + 播放器偏好（曲子缺位时 available=false，界面写清"还没到位"） */
  listAudio: () => Promise<AudioResult>
  /** 选一首：只接受"标识"（none / builtin:mygo / builtin:mujica / custom:<文件名>） */
  setAudio: (ref: string) => Promise<AudioResult>
  /** 导入一个本地音频：**无参数**，文件由主进程自己弹系统对话框挑 */
  importAudio: () => Promise<AudioResult>
  /** 显式删除一首导入的曲子（内置音乐位删不掉） */
  removeAudio: (ref: string) => Promise<AudioResult>
  /** 改播放器偏好：只改传进来的项（volume 0~1 / muted / loop） */
  setAudioPrefs: (patch: { volume?: number; muted?: boolean; loop?: boolean }) => Promise<AudioResult>

  // 三合一联动（P2-T08）—— 只有两个开关，**没有一条带键名 / 路径**：
  /** 读"背景图 / 音乐是否跟随主题"两项开关 */
  getThemeLinkage: () => Promise<import('./types').ThemeLinkageResult>
  /** 改一项的联动开关（true = 恢复跟随主题，并立刻套用当前主题那一套） */
  setThemeLinkage: (item: import('./types').LinkableItem, linked: boolean) => Promise<import('./types').ThemeLinkageResult>

  // 自定义配色方案（P2-T09）—— 只有"名字 + 颜色 + id"，说不出键名与样式字符串：
  /** 列出已保存的自定义主题 + 当前生效的那套 */
  listCustomThemes: () => Promise<import('./types').CustomThemeResult>
  /** 存一套（不传 id = 新建；传 id = 覆盖那一套；颜色值在主进程再过一次白名单） */
  saveCustomTheme: (payload: { id?: string; name: string; tokens: Record<string, string> }) => Promise<import('./types').CustomThemeResult>
  /** 删一套（只认自定义方案 id；内置 MyGO / Ave Mujica 不在这个列表里，删不到） */
  deleteCustomTheme: (id: string) => Promise<import('./types').CustomThemeResult>
  /** 选用 / 停用自定义主题（传 'none' 回到内置主题） */
  applyCustomTheme: (id: string) => Promise<import('./types').CustomThemeResult>

  // 设置中心 · AI 接口配置（P2-T10 ~ T14）—— 密钥只进不出：
  /** 取配置列表 + 生效项 + 每条有没有密钥（**永远不含密钥明文**） */
  getAiConfig: () => Promise<import('./types').AiConfigResult>
  /** 存一条配置；`key` 传了才写密钥（写进加密存储，界面不回显） */
  saveAiConfig: (input: { id?: string; name?: string; baseUrl: string; model: string; key?: string }) => Promise<import('./types').AiConfigResult>
  /** 删一条配置（连密钥一起删） */
  removeAiConfig: (id: string) => Promise<import('./types').AiConfigResult>
  /** 切换生效配置（立刻生效） */
  activateAiConfig: (id: string) => Promise<import('./types').AiConfigResult>
  /** 只删密钥、保留配置 */
  forgetAiKey: (id: string) => Promise<import('./types').AiConfigResult>
  /** 一键连通性测试：返回延迟 + 模型列表（失败也回分类文案，不是笼统的"出错了"） */
  testAiConnection: (id?: string) => Promise<import('./types').AiTestResponse>
  /** 用量：总次数 / token（按配置与按日） */
  getAiUsage: () => Promise<import('./types').AiUsageResult>

  // 台词检索（P3-T02）—— 只收结构化条件，说不出 SQL / 表名 / 路径：
  /** 按关键词 + 季 / 集 / 角色 + 翻页查台词（回命中条数、耗时、模式、warning 与命中区间） */
  searchLines: (input: import('./lines').LineSearchRequest) => Promise<import('./lines').LineSearchResult>
  /** 预读字幕文件（打开选择器 → 解析 → 只回统计，不写库） */
  pickSubtitleFiles: () => Promise<import('./subtitles').SubtitlePreviewResult>
  /** 确认入库：只收预读时发的 token，渲染层拿不到文件路径 */
  importSubtitles: (token: string) => Promise<import('./subtitles').SubtitleImportResult>
  /** 导出当前筛选的台词（txt / csv）；写到哪由主进程的保存对话框决定 */
  exportLines: (input: import('./lines-export').LineExportRequest) => Promise<import('./lines-export').LineExportResult>
  /** 剧情浏览的四份概览（P3-T06） */
  getLinesOverview: () => Promise<import('./lines-browse').LinesOverviewResult>
  /** 补录集标题（空串 = 清空） */
  setEpisodeTitle: (input: import('./lines-browse').EpisodeTitleInput) => Promise<import('./lines-browse').LinesOverviewMutation>
  /** 标记 / 取消名场面（importance 1~5） */
  setLineImportance: (input: import('./lines-browse').ImportanceInput) => Promise<import('./lines-browse').LinesOverviewMutation>
  /** 分页列出某一集 / 某个角色 / 未标注的台词（浏览用） */
  listLinesPage: (input: import('./lines-browse').LinesPageRequest) => Promise<import('./lines-browse').LinesPageResult>
  /** 画面预览现在能不能看：帧图目录在不在、有没有帧（P3-T03） */
  getLineShotState: () => Promise<import('./lines-shot').LineShotResult<import('./lines-shot').LineShotState>>
  /** 选帧图目录：主进程自己弹目录选择框，渲染层从头到尾递不了路径 */
  pickLineShotDir: () => Promise<import('./lines-shot').LineShotResult<import('./lines-shot').LineShotState>>
  /** 取某条台词的主帧 + 前后各 2 张（越界 / 缺图照常回，由 notice 说明） */
  getLineShotFrames: (lineId: number) => Promise<import('./lines-shot').LineShotResult<import('./lines-shot').LineShotFrames>>
  /** 人工标注：把一条台词标给某个角色，或清回未标注（P3-T04 人工那一半） */
  assignCharacter: (input: import('./lines-browse').CharacterAssignInput) => Promise<import('./lines-browse').CharacterAssignResult>
  /** 说话人轮转提示（P3-T04）：同集上一条是谁 —— 只是候选，不写库 */
  linesSpeakerHints: (input: { lineIds: number[] }) => Promise<import('./lines-browse').SpeakerHintsResult>
  /** 抽查（P3-T04）：随机抽 N 条已标注台词供复核 */
  linesSampleLabeled: (input: { limit?: number }) => Promise<import('./lines-browse').SampleLabeledResult>
  /** AI 剧情分析：预览（待分析条数 / 跳过多少 / 估算消耗 / 接口配没配）· P3-T05 */
  linesAnalysisPreview: (input: {
    series?: string | null
    episodeNo?: number | null
  }) => Promise<import('./lines-analysis').AnalysisPreviewResult>
  /** AI 剧情分析：开跑（界面必须先让主人点确认） */
  linesAnalysisStart: (input: {
    series?: string | null
    episodeNo?: number | null
  }) => Promise<import('./lines-analysis').AnalysisStartResult>
  /** AI 剧情分析：读进度与失败清单 */
  linesAnalysisStatus: () => Promise<import('./lines-analysis').AnalysisStatusResult>
  /** AI 剧情分析：取消（已写回的不回滚） */
  linesAnalysisCancel: () => Promise<import('./lines-analysis').AnalysisStatusResult>

  // AI 聊天（P4-T02/T03）
  /** 能聊的角色 + 接口配没配好 */
  chatCharacters: () => Promise<import('./chat').ChatCharactersResult>
  /** 会话列表 */
  chatSessions: () => Promise<import('./chat').ChatSessionsResult>
  /** 新建会话（挂在某个角色上） */
  chatCreateSession: (input: { characterId: number }) => Promise<import('./chat').ChatSessionResult>
  /** 删会话 */
  chatDeleteSession: (input: { sessionId: number }) => Promise<import('./chat').ChatOkResult>
  /** 读某个会话的消息 */
  chatMessages: (input: { sessionId: number }) => Promise<import('./chat').ChatMessagesResult>
  /** 发一句话（先落库，再调网关） */
  chatSend: (input: { sessionId: number; text: string }) => Promise<import('./chat').ChatSendResponse>

  // 角色扮演配置（P4-T08）
  /** 读世界书（没存过就回默认背景） */
  roleplayWorldbook: () => Promise<import('./chat').RoleplayWorldbookResult>
  /** 存世界书（校验失败带 `entries[i].xxx` 字段路径） */
  roleplayWorldbookSave: (input: { entries: unknown }) => Promise<import('./chat').RoleplayWorldbookResult>
  /** 恢复默认背景世界书 */
  roleplayWorldbookReset: () => Promise<import('./chat').RoleplayWorldbookResult>
  /** 读用户设定（对面是谁 + 什么关系） */
  roleplayProfile: () => Promise<import('./chat').RoleplayProfileResult>
  /** 存用户设定（网友关系下禁动作描写强制开启） */
  roleplayProfileSave: (input: { profile: unknown }) => Promise<import('./chat').RoleplayProfileResult>
  /** 读表情包整套 */
  roleplayStickers: () => Promise<import('./chat').RoleplayStickersResult>
  /** 存表情包整套 */
  roleplayStickersSave: (input: { packs: unknown }) => Promise<import('./chat').RoleplayStickersResult>
  /** 这个角色有多少条台词语料可用（只读统计） */
  roleplayVoice: (input: { characterId: number }) => Promise<import('./chat').RoleplayVoiceResult>

  // 角色管理（P4-T04 / T06）
  charactersList: () => Promise<import('./characters').CharactersResult>
  characterRead: (input: { id: number }) => Promise<
    { ok: true; record: import('./characters').CharacterRecord } | { ok: false; error: string }
  >
  characterSave: (input: { draft: unknown }) => Promise<import('./characters').CharacterDraftResult>
  characterDelete: (input: { id: number }) => Promise<import('./characters').CharacterOkResult>
  charactersImport: () => Promise<import('./characters').CharacterImportResult>
  charactersExport: (input: { ids?: number[] }) => Promise<import('./characters').CharacterExportResult>
  /** 角色制造站的 AI 辅助（只回文本，不落库） */
  characterAiDraft: (input: {
    field: import('./character-wizard').AiDraftField
    name: string
    current: string
  }) => Promise<import('./character-wizard').AiDraftResult>

  // 桌宠台词气泡（DP-04）
  /** 抽一句台词（免打扰 / 没数据时 quote 为 null） */
  petQuote: () => Promise<import('./pet-quotes').PetQuoteResult>
  /** 点击气泡：让主窗口切到台词库并定位那一条 */
  petReveal: (input: { lineId: number }) => Promise<{ ok: true } | { ok: false; error: string }>
  /** 主窗口订阅「定位到某条台词」 */
  onLinesReveal: (
    callback: (payload: { lineId: number; text: string; series: string; episodeNo: number }) => void
  ) => () => void

  // 桌宠拖拽 / 菜单 / 穿透（DP-05）
  /** 拖拽：只报阶段与鼠标屏幕坐标，位置由主进程算 */
  petDrag: (input: { phase: 'start' | 'move' | 'end'; screenX: number; screenY: number }) => Promise<
    { ok: true; snappedTo?: string | null } | { ok: false; error: string }
  >
  /** 打开主窗口的某一页（白名单） */
  petOpenPage: (input: { page: 'chat' | 'lines' | 'theme' | 'workbench' | 'settings' }) => Promise<
    { ok: true } | { ok: false; error: string }
  >
  /** 隐藏桌宠 */
  petHide: () => Promise<{ ok: true } | { ok: false; error: string }>
  /** 穿透模式开关 */
  petSetClickThrough: (input: { enabled: boolean }) => Promise<
    { ok: true; enabled: boolean } | { ok: false; error: string }
  >
  /** 主窗口订阅「切到某一页」 */
  onNavigate: (callback: (payload: { page: string }) => void) => () => void

  // 桌宠设置（DP-08）
  /** 读桌宠设置 */
  petGetSettings: () => Promise<import('./pet-settings').PetSettingsResult>
  /** 存桌宠设置（只认白名单键） */
  petSaveSettings: (input: { patch: unknown }) => Promise<import('./pet-settings').PetSettingsResult>
  /** 恢复桌宠默认设置 */
  petResetSettings: () => Promise<import('./pet-settings').PetSettingsResult>
  /**
   * 桌宠订阅：设置变了（切角色 / 改间隔 / 恢复默认）。
   * 主进程写库后推一次完整设置，桌宠立刻换立绘，不等下一轮轮询。
   */
  onPetSettingsChanged: (callback: (payload: import('./pet-settings').PetSettings) => void) => () => void

  /** 点桌宠本体：打开该角色的会话（没有就新建） */
  petOpenChat: () => Promise<
    { ok: true; sessionId: number; characterId: number; created: boolean } | { ok: false; error: string }
  >
  /** 桌宠内聊天框：这只桌宠要聊的会话（只算库，不开主窗口） */
  petChatTarget: () => Promise<
    | { ok: true; sessionId: number; characterId: number; characterName: string; created: boolean }
    | { ok: false; error: string }
  >
  /** 桌宠内聊天框：聚焦开关（点输入框才放开，失焦收回） */
  petChatFocusable: (input: {
    focusable: boolean
  }) => Promise<{ ok: true; focusable: boolean } | { ok: false; error: string }>
  /** 主窗口订阅：聊天页切到某个会话 */
  onChatFocus: (
    callback: (payload: { sessionId: number; characterId: number; characterName: string }) => void
  ) => () => void

  /** 桌宠订阅：陪伴提醒（久坐 / 喝水） */
  onCompanionReminder: (callback: (payload: import('./pet-companion').ReminderMessage) => void) => () => void
  /** 桌宠：用户点了气泡 = 知道了 */
  petCompanionAck: (input: { kind: import('./pet-companion').ReminderKind }) => Promise<
    { ok: true } | { ok: false; error: string }
  >
  /** 桌宠订阅：两只互相吐槽（DP-09）。关掉时这条通道一次都不会来 */
  onPetBanter: (
    callback: (payload: {
      id: string
      from: string
      to: string
      fromLine: string
      toLine: string
    }) => void
  ) => () => void

  // AI 工作台（P5-T01 / T02）
  /** 探一次 ComfyUI */
  workbenchInstallDirectory: (action: 'read' | 'pick' | 'reset') => Promise<
    { ok: true; directory: string | null } | { ok: false; error: string }
  >
  workbenchProbe: () => Promise<
    { ok: true; probe: import('./workbench').WorkbenchProbe } | { ok: false; error: string }
  >
  /** 打开官方下载页（白名单，只有一个地址） */
  workbenchOpenDownload: () => Promise<{ ok: true } | { ok: false; error: string }>
  /** 选一份工作流（API 格式 JSON）：只回文件名与节点数，图留在主进程 */
  workbenchPickWorkflow: () => Promise<import('./workbench').WorkflowPickResult>
  /** 提交任务（用预读 token） */
  workbenchSubmit: (input: {
    token?: string
    prompt?: { positive?: string; negative?: string }
    design?: import('./workflow-design').WorkflowDesignParams
  }) => Promise<
    { ok: true; result: import('./workbench').WorkbenchSubmitResult } | { ok: false; error: string }
  >
  /** 读任务状态 */
  workbenchHistory: (input: { promptId: string }) => Promise<
    { ok: true; result: import('./workbench').WorkbenchHistoryResult } | { ok: false; error: string }
  >
  /** 读 GPU 设备与档位（P5-T06） */
  workbenchGpu: () => Promise<import('./workbench').GpuProbeResult>
  /** 取这次任务的输出图（P5-T03）：回可直接显示的 `myave-output://` 地址 */
  workbenchFetchOutputs: (input: { promptId: string }) => Promise<
    { ok: true; result: import('./workbench').WorkbenchOutputsResult } | { ok: false; error: string }
  >
  /** 模型 / 工作流目录在哪、有没有（P5-T06 剩余） */
  workbenchResources: () => Promise<
    { ok: true; resources: import('./workbench').WorkbenchResources } | { ok: false; error: string }
  >
  /** 可选 checkpoint 清单（工作流设计）：先问内核，再退回扫目录 */
  workbenchModels: () => Promise<import('./workbench').CheckpointListResult>

  // ComfyUI 进程管理（P5-T07）—— 四条方法都不收路径 / 命令行：
  /** 读进程状态（idle / starting / running / stopped / crashed / unsupported） */
  workbenchProcessStatus: () => Promise<
    { ok: true; status: import('./workbench-runner').RunnerStatus } | { ok: false; error: string }
  >
  /** 启动已安装的 ComfyUI（找不到可执行文件就如实回 unsupported，不硬拉） */
  workbenchProcessStart: () => Promise<import('./workbench-runner').RunnerStartResult>
  /** 停止本应用拉起的 ComfyUI（先 SIGTERM，3 秒不走再 SIGKILL） */
  workbenchProcessStop: () => Promise<import('./workbench-runner').RunnerStartResult>
  /** 在文件管理器里定位日志（路径由主进程算） */
  workbenchOpenLog: () => Promise<{ ok: true } | { ok: false; error: string }>
}
