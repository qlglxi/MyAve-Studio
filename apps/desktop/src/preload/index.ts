import { contextBridge, ipcRenderer } from 'electron'
import { IpcChannel } from '@shared/ipc-channels'
import type { ThemeName } from '@shared/theme'
import type {
  AiConfigResult,  AiTestResponse,
  AiUsageResult,
  AppInfo,
  AudioResult,
  BackgroundResult,
  CharacterSummary,
  CustomThemeResult,
  DbStatus,
  EpisodeSummary,
  EpisodeTitleInput,
  ImportanceInput,
  LineExportRequest,
  LineExportResult,
  LinesOverviewMutation,
  LinesOverviewResult,
  LinesPageRequest,
  LinesPageResult,
  CharacterAssignInput,
  CharacterAssignResult,
  ChatCharactersResult,
  ChatMessagesResult,
  ChatOkResult,
  ChatSendResponse,
  ChatSessionResult,
  ChatSessionsResult,
  CharacterDraftResult,
  CharacterExportResult,
  CharacterImportResult,
  CharacterOkResult,
  CharactersResult,
  PetQuoteResult,
  ReminderKind,
  ReminderMessage,
  RendererErrorPayload,
  WorkbenchProbe,
  WorkflowPickResult,
  GpuProbeResult,
  PetSettingsResult,
  PetSettings,
  LineSearchRequest,
  LineSearchResult,
  LinkableItem,
  MyaveApi,
  SubtitleImportResult,
  SubtitlePreviewResult,
  ThemeLinkageResult,
  ThemeResult,
  ThemeShortcutStatus
} from '@shared/types'
import type { RunnerStartResult, RunnerStatus } from '@shared/workbench-runner'
import type { WorkbenchOutputsResult } from '@shared/workbench'
import type { AiDraftResult } from '@shared/character-wizard'

/**
 * 渲染层唯一的数据入口（P2-T01 建立，P2-T02 扩到四条数据通道，P2-T05 加主题四条）。
 *
 * 硬性边界（守死，别松）：
 *  - 白名单式：**一个方法写死一个通道常量**，不许出现 `ipcRenderer.invoke(channel, ...)` 这种通用透传，
 *    更不许出现 `runSql(sql)` / `query(sql)` 这类把 SQL 字符串从渲染层带进来的口子；
 *  - 方法名必须语义化（getAppInfo / dbStatus / listCharacters / listEpisodes / getTheme / setTheme）；
 *  - 数据类方法不接收参数：渲染层表达不了「查什么 SQL」「读哪个文件」，只能说「给我哪份数据」；
 *  - `setTheme` 只收一个主题名（值由主进程再校验一次），表达不了「写哪个配置键」；
 *  - 不碰 SQL、不碰 fs、不碰 better-sqlite3、不碰库文件路径；
 *  - 密钥明文永不进渲染层（P1-T06 定：只暴露 hasKey）。
 */
const api: MyaveApi = {
  getAppInfo: (): Promise<AppInfo> => ipcRenderer.invoke(IpcChannel.AppInfo),
  dbStatus: (): Promise<DbStatus> => ipcRenderer.invoke(IpcChannel.DbStatus),
  listCharacters: (): Promise<CharacterSummary[]> => ipcRenderer.invoke(IpcChannel.ListCharacters),
  listEpisodes: (): Promise<EpisodeSummary[]> => ipcRenderer.invoke(IpcChannel.ListEpisodes),

  // 主题（P2-T05）
  getTheme: (): Promise<ThemeResult> => ipcRenderer.invoke(IpcChannel.GetTheme),
  setTheme: (theme: ThemeName): Promise<ThemeResult> => ipcRenderer.invoke(IpcChannel.SetTheme, theme),
  getThemeShortcutStatus: (): Promise<ThemeShortcutStatus> =>
    ipcRenderer.invoke(IpcChannel.ThemeShortcutStatus),

  /**
   * 订阅"主进程按下了全局快捷键"。
   * **只订阅这一个具名通道**：回调里拿不到 event 对象，也就拿不到 sender / 任意通道，
   * 渲染层拿不到任何"往主进程随便发点什么"的能力。
   * 返回退订函数（组件卸载要调，否则重复订阅会一下切两次）。
   */
  onThemeToggle: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    ipcRenderer.on(IpcChannel.ThemeToggle, listener)
    return () => {
      ipcRenderer.removeListener(IpcChannel.ThemeToggle, listener)
    }
  },

  /**
   * 上报渲染层未捕获的异常（第 7 周辅助功能）。
   * 用 send 不用 invoke：报错这件事不能等往返，也不能因为主进程没应答而卡住界面。
   */
  reportRendererError: (payload: RendererErrorPayload): void => {
    if (!payload || typeof payload.message !== 'string') return
    ipcRenderer.send(IpcChannel.DiagRendererError, payload)
  },

  /*
   * 背景图（P2-T06）。四条方法守的还是同一条边界：
   *   - `listBackgrounds` / `importBackground` **零参数**；
   *   - `setBackground` / `removeBackground` 只收一个**标识字符串**（builtin:mygo / custom:<sha256>.png 这种），
   *     **既不是路径也不是 URL**：主进程那边会先过 parseBackgroundRef 白名单，认不出直接拒。
   *   于是渲染层说不出一句"读哪个文件"，也说不出"读哪张盘的图"。
   *   图片本身走自定义协议 `myave-bg://image/<标识>`，那个地址由主进程解释（只可能在两个白名单目录里命中）。
   */
  listBackgrounds: (): Promise<BackgroundResult> => ipcRenderer.invoke(IpcChannel.BackgroundList),
  setBackground: (ref: string): Promise<BackgroundResult> => ipcRenderer.invoke(IpcChannel.BackgroundSet, ref),
  importBackground: (): Promise<BackgroundResult> => ipcRenderer.invoke(IpcChannel.BackgroundImport),
  removeBackground: (ref: string): Promise<BackgroundResult> => ipcRenderer.invoke(IpcChannel.BackgroundRemove, ref),

  /*
   * 背景音乐（P2-T07）。和背景图完全同一条边界：
   *   - `listAudio` / `importAudio` **零参数**；
   *   - `setAudio` / `removeAudio` 只收一个**标识字符串**（主进程先过 parseAudioRef 白名单）；
   *   - `setAudioPrefs` 只收音量/静音/循环这三个开关（主进程逐项校验，音量夹到 0~1）。
   *   音频本身走自定义协议 `myave-audio://track/<标识>`，地址同样由主进程解释。
   */
  listAudio: (): Promise<AudioResult> => ipcRenderer.invoke(IpcChannel.AudioList),
  setAudio: (ref: string): Promise<AudioResult> => ipcRenderer.invoke(IpcChannel.AudioSet, ref),
  importAudio: (): Promise<AudioResult> => ipcRenderer.invoke(IpcChannel.AudioImport),
  removeAudio: (ref: string): Promise<AudioResult> => ipcRenderer.invoke(IpcChannel.AudioRemove, ref),
  setAudioPrefs: (patch: { volume?: number; muted?: boolean; loop?: boolean }): Promise<AudioResult> =>
    ipcRenderer.invoke(IpcChannel.AudioPrefs, patch),

  /*
   * 三合一联动（P2-T08）。渲染层能表达的只有"哪一项"与"跟不跟"，
   * 说不出任何键名/路径 —— 键名钉死在主进程的 data/theme.ts 里。
   */
  getThemeLinkage: (): Promise<ThemeLinkageResult> => ipcRenderer.invoke(IpcChannel.ThemeLinkage),
  setThemeLinkage: (item: LinkableItem, linked: boolean): Promise<ThemeLinkageResult> =>
    ipcRenderer.invoke(IpcChannel.ThemeSetLinkage, item, linked),

  /*
   * 自定义配色方案（P2-T09）。渲染层能表达的只有"名字 + 颜色 + 方案 id"：
   * 颜色会在主进程再过一次白名单（只认纯色字面量），最终才可能写进 <html> 的 style。
   */
  listCustomThemes: (): Promise<CustomThemeResult> => ipcRenderer.invoke(IpcChannel.CustomThemeList),
  saveCustomTheme: (payload: { id?: string; name: string; tokens: Record<string, string> }): Promise<CustomThemeResult> =>
    ipcRenderer.invoke(IpcChannel.CustomThemeSave, payload),
  deleteCustomTheme: (id: string): Promise<CustomThemeResult> => ipcRenderer.invoke(IpcChannel.CustomThemeDelete, id),
  applyCustomTheme: (id: string): Promise<CustomThemeResult> => ipcRenderer.invoke(IpcChannel.CustomThemeApply, id),

  /*
   * 设置中心 · AI 接口配置（P2-T10 ~ T14）。
   * **密钥只进不出**：saveAiConfig 可以把 key 送进主进程（写进加密存储），
   * 但 getAiConfig 返回的对象里没有任何字段能装下密钥，界面只能看到"已配置 / 未配置"。
   */
  getAiConfig: (): Promise<AiConfigResult> => ipcRenderer.invoke(IpcChannel.AiState),
  saveAiConfig: (input: { id?: string; name?: string; baseUrl: string; model: string; key?: string }): Promise<AiConfigResult> =>
    ipcRenderer.invoke(IpcChannel.AiSave, input),
  removeAiConfig: (id: string): Promise<AiConfigResult> => ipcRenderer.invoke(IpcChannel.AiRemove, id),
  activateAiConfig: (id: string): Promise<AiConfigResult> => ipcRenderer.invoke(IpcChannel.AiActivate, id),
  forgetAiKey: (id: string): Promise<AiConfigResult> => ipcRenderer.invoke(IpcChannel.AiForgetKey, id),
  testAiConnection: (id?: string): Promise<AiTestResponse> => ipcRenderer.invoke(IpcChannel.AiTest, id),
  getAiUsage: (): Promise<AiUsageResult> => ipcRenderer.invoke(IpcChannel.AiUsage),

  /*
   * 台词检索（P3-T02）。只收一个结构化条件对象：
   *   { query, series?, episodeNo?, characterId?, limit?, offset? }
   * 里面**没有任何**能表达"怎么查"的东西 —— 没有 SQL、没有表名、没有路径、没有排序表达式；
   * 主进程会用 @shared/lines 的白名单再验一遍，检索逻辑只走 data/lines.ts 的 searchLines。
   */
  searchLines: (input: LineSearchRequest): Promise<LineSearchResult> =>
    ipcRenderer.invoke(IpcChannel.LinesSearch, input),

  /*
   * 字幕导入（P3-T01）：两步走。
   *   · 第一步只发「打开选择器」这一个动作，**不带任何路径**；预读结果里也只有文件名与统计。
   *   · 第二步只递回 token —— 文件路径存在主进程内存里（10 分钟过期），
   *     于是渲染层说得出「我确认这一批」，说不出「去读 D:\某个文件」。
   */
  pickSubtitleFiles: (): Promise<SubtitlePreviewResult> => ipcRenderer.invoke(IpcChannel.LinesPickSubtitles),
  importSubtitles: (token: string): Promise<SubtitleImportResult> =>
    ipcRenderer.invoke(IpcChannel.LinesImportSubtitles, token),

  /*
   * 导出（P3-T07）：只递「格式 + 当前筛选条件」，**不递路径**。
   * 保存对话框由主进程弹，写到哪由主进程记，渲染层只说「把现在这些导出去」。
   */
  exportLines: (input: LineExportRequest): Promise<LineExportResult> =>
    ipcRenderer.invoke(IpcChannel.LinesExport, input),

  /*
   * 剧情浏览（P3-T06）：概览一次取回；写操作只有两条窄口子
   * （集标题、名场面标记），参数是季/集号/标题/台词 id/重要度这种结构化字段。
   */
  getLinesOverview: (): Promise<LinesOverviewResult> => ipcRenderer.invoke(IpcChannel.LinesOverview),
  setEpisodeTitle: (input: EpisodeTitleInput): Promise<LinesOverviewMutation> =>
    ipcRenderer.invoke(IpcChannel.LinesSetEpisodeTitle, input),
  setLineImportance: (input: ImportanceInput): Promise<LinesOverviewMutation> =>
    ipcRenderer.invoke(IpcChannel.LinesSetImportance, input),
  listLinesPage: (input: LinesPageRequest): Promise<LinesPageResult> =>
    ipcRenderer.invoke(IpcChannel.LinesListPage, input),
  assignCharacter: (input: CharacterAssignInput): Promise<CharacterAssignResult> =>
    ipcRenderer.invoke(IpcChannel.LinesAssignCharacter, input),
  /** 说话人轮转提示（P3-T04）：只是候选，写库仍要走 assignCharacter */
  linesSpeakerHints: (input: { lineIds: number[] }): Promise<import('@shared/lines-browse').SpeakerHintsResult> =>
    ipcRenderer.invoke(IpcChannel.LinesSpeakerHints, input),
  /** 抽查（P3-T04）：随机抽 N 条已标注台词 */
  linesSampleLabeled: (input: { limit?: number }): Promise<import('@shared/lines-browse').SampleLabeledResult> =>
    ipcRenderer.invoke(IpcChannel.LinesSampleLabeled, input),

  /*
   * 画面预览（P3-T03）。三条都窄：
   *   · 状态与"选目录"零参数 —— 目录由主进程自己弹对话框挑，渲染层递不了路径；
   *   · 取帧只收一个台词 id（正整数），说不出"读哪个文件"。
   * 图本身走 `myave-shot://frame/<相对路径>`，地址由主进程解释，只可能在主人选的帧图目录里命中。
   */
  getLineShotState: (): Promise<import('@shared/lines-shot').LineShotResult<import('@shared/lines-shot').LineShotState>> =>
    ipcRenderer.invoke(IpcChannel.LinesShotState),
  pickLineShotDir: (): Promise<import('@shared/lines-shot').LineShotResult<import('@shared/lines-shot').LineShotState>> =>
    ipcRenderer.invoke(IpcChannel.LinesPickShotDir),
  getLineShotFrames: (
    lineId: number
  ): Promise<import('@shared/lines-shot').LineShotResult<import('@shared/lines-shot').LineShotFrames>> =>
    ipcRenderer.invoke(IpcChannel.LinesShotFrames, lineId),

  /*
   * AI 剧情分析批处理（P3-T05）：预览 → 开跑 → 轮询 → 取消。
   * 渲染层递不了模型 / 温度 / system prompt，只能说"哪一集、跑多少条"。
   */
  linesAnalysisPreview: (input: {
    series?: string | null
    episodeNo?: number | null
  }): Promise<import('@shared/lines-analysis').AnalysisPreviewResult> =>
    ipcRenderer.invoke(IpcChannel.LinesAnalysisPreview, input),
  linesAnalysisStart: (input: {
    series?: string | null
    episodeNo?: number | null
  }): Promise<import('@shared/lines-analysis').AnalysisStartResult> =>
    ipcRenderer.invoke(IpcChannel.LinesAnalysisStart, input),
  linesAnalysisStatus: (): Promise<import('@shared/lines-analysis').AnalysisStatusResult> =>
    ipcRenderer.invoke(IpcChannel.LinesAnalysisStatus),
  linesAnalysisCancel: (): Promise<import('@shared/lines-analysis').AnalysisStatusResult> =>
    ipcRenderer.invoke(IpcChannel.LinesAnalysisCancel),

  /*
   * AI 聊天（P4-T02/T03）：会话与消息都走主进程落库。
   * 界面能表达的只有「读哪个会话」「发哪句话」——
   * system prompt、模型、温度都在主进程按角色卡决定，界面说不了。
   */
  chatCharacters: (): Promise<ChatCharactersResult> => ipcRenderer.invoke(IpcChannel.ChatCharacters),
  chatSessions: (): Promise<ChatSessionsResult> => ipcRenderer.invoke(IpcChannel.ChatSessions),
  chatCreateSession: (input: { characterId: number }): Promise<ChatSessionResult> =>
    ipcRenderer.invoke(IpcChannel.ChatCreate, input),
  chatDeleteSession: (input: { sessionId: number }): Promise<ChatOkResult> =>
    ipcRenderer.invoke(IpcChannel.ChatDelete, input),
  chatMessages: (input: { sessionId: number }): Promise<ChatMessagesResult> =>
    ipcRenderer.invoke(IpcChannel.ChatMessages, input),
  chatSend: (input: { sessionId: number; text: string }): Promise<ChatSendResponse> =>
    ipcRenderer.invoke(IpcChannel.ChatSend, input),

  /*
   * 角色扮演配置（P4-T08）：世界书 / 用户设定框架 / 表情包。
   * 一律「读整份 → 改一改 → 存整份」，校验在主进程；字段错误带 field 回给界面。
   */
  roleplayWorldbook: (): Promise<import('@shared/chat').RoleplayWorldbookResult> =>
    ipcRenderer.invoke(IpcChannel.RoleplayWorldbook),
  roleplayWorldbookSave: (input: {
    entries: unknown
  }): Promise<import('@shared/chat').RoleplayWorldbookResult> =>
    ipcRenderer.invoke(IpcChannel.RoleplayWorldbookSave, input),
  roleplayWorldbookReset: (): Promise<import('@shared/chat').RoleplayWorldbookResult> =>
    ipcRenderer.invoke(IpcChannel.RoleplayWorldbookReset),
  roleplayProfile: (): Promise<import('@shared/chat').RoleplayProfileResult> =>
    ipcRenderer.invoke(IpcChannel.RoleplayProfile),
  roleplayProfileSave: (input: {
    profile: unknown
  }): Promise<import('@shared/chat').RoleplayProfileResult> =>
    ipcRenderer.invoke(IpcChannel.RoleplayProfileSave, input),
  roleplayStickers: (): Promise<import('@shared/chat').RoleplayStickersResult> =>
    ipcRenderer.invoke(IpcChannel.RoleplayStickers),
  roleplayStickersSave: (input: {
    packs: unknown
  }): Promise<import('@shared/chat').RoleplayStickersResult> =>
    ipcRenderer.invoke(IpcChannel.RoleplayStickersSave, input),
  roleplayVoice: (input: { characterId: number }): Promise<import('@shared/chat').RoleplayVoiceResult> =>
    ipcRenderer.invoke(IpcChannel.RoleplayVoice, input),

  /*
   * 角色管理（P4-T04 / T06）：建改删与导入导出。
   * 两个文件对话框都在主进程弹，界面只能说「导入」「导出这几个」，递不了路径。
   */
  charactersList: (): Promise<CharactersResult> => ipcRenderer.invoke(IpcChannel.CharactersList),
  characterRead: (input: { id: number }) => ipcRenderer.invoke(IpcChannel.CharactersRead, input),
  characterSave: (input: { draft: unknown }): Promise<CharacterDraftResult> =>
    ipcRenderer.invoke(IpcChannel.CharactersSave, input),
  characterDelete: (input: { id: number }): Promise<CharacterOkResult> =>
    ipcRenderer.invoke(IpcChannel.CharactersDelete, input),
  charactersImport: (): Promise<CharacterImportResult> => ipcRenderer.invoke(IpcChannel.CharactersImport),
  charactersExport: (input: { ids?: number[] }): Promise<CharacterExportResult> =>
    ipcRenderer.invoke(IpcChannel.CharactersExport, input),

  /*
   * 角色制造站的 AI 辅助（P4-T05）：只回文本、不落库。
   * 渲染层说不出模型 / temperature / system prompt —— 那些在主进程定。
   */
  characterAiDraft: (input: {
    field: 'persona' | 'tone' | 'greeting' | 'exampleDialogue'
    name: string
    current: string
  }): Promise<AiDraftResult> => ipcRenderer.invoke(IpcChannel.CharactersAiDraft, input),

  /*
   * 桌宠台词气泡（DP-04）。
   * 桌宠窗口只能说"给我一句"与"我刚才那句要跳过去"——
   * 抽哪条、是不是免打扰，全在主进程判断。
   */
  petQuote: (): Promise<PetQuoteResult> => ipcRenderer.invoke(IpcChannel.PetQuote),
  petReveal: (input: { lineId: number }): Promise<{ ok: true } | { ok: false; error: string }> =>
    ipcRenderer.invoke(IpcChannel.PetReveal, input),

  /** 主窗口订阅：桌宠点了气泡，这边把台词库定位过去 */
  onLinesReveal: (
    callback: (payload: { lineId: number; text: string; series: string; episodeNo: number }) => void
  ): (() => void) => {
    const listener = (_event: unknown, payload: { lineId: number; text: string; series: string; episodeNo: number }): void => {
      callback(payload)
    }
    ipcRenderer.on(IpcChannel.LinesReveal, listener)
    return () => {
      ipcRenderer.removeListener(IpcChannel.LinesReveal, listener)
    }
  },

  /*
   * 桌宠拖拽 / 菜单 / 穿透（DP-05）。
   * 拖拽只报「阶段 + 鼠标屏幕坐标」，位置由主进程 setPosition 算出来 —— 界面挪不动窗口。
   */
  petDrag: (input: { phase: 'start' | 'move' | 'end'; screenX: number; screenY: number }) =>
    ipcRenderer.invoke(IpcChannel.PetDrag, input),
  petOpenPage: (input: { page: 'chat' | 'lines' | 'theme' | 'workbench' | 'settings' }) =>
    ipcRenderer.invoke(IpcChannel.PetOpenPage, input),
  petHide: () => ipcRenderer.invoke(IpcChannel.PetHide),
  petSetClickThrough: (input: { enabled: boolean }) => ipcRenderer.invoke(IpcChannel.PetClickThrough, input),

  /** 主窗口订阅：桌宠菜单让主窗口切页 */
  onNavigate: (callback: (payload: { page: string }) => void): (() => void) => {
    const listener = (_event: unknown, payload: { page: string }): void => callback(payload)
    ipcRenderer.on(IpcChannel.Navigate, listener)
    return () => {
      ipcRenderer.removeListener(IpcChannel.Navigate, listener)
    }
  },

  /*
   * 桌宠设置（DP-08）：全部落在 settings 的 pet.* 键，改完即时生效。
   * 界面递过来的是"要改哪几项"，认不出的键会被丢掉。
   */
  petGetSettings: (): Promise<PetSettingsResult> => ipcRenderer.invoke(IpcChannel.PetGetSettings),
  petSaveSettings: (input: { patch: unknown }): Promise<PetSettingsResult> =>
    ipcRenderer.invoke(IpcChannel.PetSaveSettings, input),
  petResetSettings: (): Promise<PetSettingsResult> => ipcRenderer.invoke(IpcChannel.PetResetSettings),

  /**
   * 桌宠订阅：设置变了（切角色 / 改间隔 / 恢复默认）。
   * 主进程在写库之后推一次完整设置，桌宠据此立刻换立绘 —— 不用等下一轮轮询。
   */
  onPetSettingsChanged: (callback: (payload: PetSettings) => void): (() => void) => {
    const listener = (_event: unknown, payload: PetSettings): void => callback(payload)
    ipcRenderer.on(IpcChannel.PetSettingsChanged, listener)
    return () => {
      ipcRenderer.removeListener(IpcChannel.PetSettingsChanged, listener)
    }
  },

  /** 点桌宠本体（DP-06）：打开该角色的会话；主窗口不在时由主进程重新开一扇 */
  petOpenChat: (): Promise<
    { ok: true; sessionId: number; characterId: number; created: boolean } | { ok: false; error: string }
  > => ipcRenderer.invoke(IpcChannel.PetOpenChat),

  /** 桌宠内聊天框：要聊的那个会话（只算库，不开主窗口） */
  petChatTarget: (): Promise<
    | { ok: true; sessionId: number; characterId: number; characterName: string; created: boolean }
    | { ok: false; error: string }
  > => ipcRenderer.invoke(IpcChannel.PetChatTarget),

  /** 桌宠内聊天框：聚焦开关（点输入框才放开焦点，失焦收回，平时不抢） */
  petChatFocusable: (input: { focusable: boolean }): Promise<{ ok: true; focusable: boolean } | { ok: false; error: string }> =>
    ipcRenderer.invoke(IpcChannel.PetChatFocusable, input),

  /** 主窗口订阅：聊天页切到某个会话（桌宠点击后由主进程发来） */
  onChatFocus: (
    callback: (payload: { sessionId: number; characterId: number; characterName: string }) => void
  ): (() => void) => {
    const listener = (
      _event: unknown,
      payload: { sessionId: number; characterId: number; characterName: string }
    ): void => callback(payload)
    ipcRenderer.on(IpcChannel.ChatFocus, listener)
    return () => {
      ipcRenderer.removeListener(IpcChannel.ChatFocus, listener)
    }
  },

  /** 桌宠订阅：陪伴提醒（DP-07）。提醒只出现在气泡里，不弹系统通知。 */
  onCompanionReminder: (callback: (payload: ReminderMessage) => void): (() => void) => {
    const listener = (_event: unknown, payload: ReminderMessage): void => callback(payload)
    ipcRenderer.on(IpcChannel.PetCompanion, listener)
    return () => {
      ipcRenderer.removeListener(IpcChannel.PetCompanion, listener)
    }
  },

  /** 桌宠：用户点了气泡 = 知道了，这条提醒重新计时 */
  petCompanionAck: (input: { kind: ReminderKind }) => ipcRenderer.invoke(IpcChannel.PetCompanionAck, input),

  /*
   * 两只互相吐槽（DP-09）：主进程推来一条互怼，桌宠把它当两句气泡轮流冒。
   * 开关与频率都在主进程判定，渲染层只负责显示 —— 关掉之后这条通道一次都不会来。
   */
  onPetBanter: (
    callback: (payload: { id: string; from: string; to: string; fromLine: string; toLine: string }) => void
  ): (() => void) => {
    const listener = (
      _event: unknown,
      payload: { id: string; from: string; to: string; fromLine: string; toLine: string }
    ): void => callback(payload)
    ipcRenderer.on(IpcChannel.PetBanter, listener)
    return () => {
      ipcRenderer.removeListener(IpcChannel.PetBanter, listener)
    }
  },

  /*
   * AI 工作台（P5-T01/T02）。
   * 探测地址固定在主进程（127.0.0.1:8188）；打开外链只认白名单里的官方地址，
   * 渲染层传不了 URL —— 也就没有"打开任意链接"这个口子。
   */
  workbenchInstallDirectory: (action: 'read' | 'pick' | 'reset') => ipcRenderer.invoke(IpcChannel.WorkbenchInstallDirectory, action),
  workbenchProbe: (): Promise<{ ok: true; probe: WorkbenchProbe } | { ok: false; error: string }> =>
    ipcRenderer.invoke(IpcChannel.WorkbenchProbe),
  workbenchOpenDownload: (): Promise<{ ok: true } | { ok: false; error: string }> =>
    ipcRenderer.invoke(IpcChannel.WorkbenchOpenDownload),

  /*
   * 出图任务（P5-T05）：三件事分开走 —— 选工作流（主进程读文件）、提交（token）、查状态。
   * 渲染层既拿不到工作流内容，也拿不到文件路径；提交用的图存在主进程内存里。
   */
  workbenchPickWorkflow: (): Promise<WorkflowPickResult> =>
    ipcRenderer.invoke(IpcChannel.WorkbenchPickWorkflow),
  /*
   * 提交任务：`token` 来自「选文件」，`design` 来自「工作流设计」。
   * 两个都传时以文件为底、设计参数作覆盖；只传 design 时主进程现搭一份最小图。
   * `prompt` 是工坊拼出来的提示词，最后写 —— 它优先级最高。
   */
  workbenchSubmit: (input: {
    token?: string
    prompt?: { positive?: string; negative?: string }
    design?: import('@shared/workflow-design').WorkflowDesignParams
  }) => ipcRenderer.invoke(IpcChannel.WorkbenchSubmit, input),
  workbenchHistory: (input: { promptId: string }) =>
    ipcRenderer.invoke(IpcChannel.WorkbenchHistory, input),

  /** GPU 设备与档位（P5-T06）：只读 /system_stats，不下载任何东西 */
  workbenchGpu: (): Promise<GpuProbeResult> => ipcRenderer.invoke(IpcChannel.WorkbenchGpu),

  /*
   * 取输出图（P5-T03）：只递任务号。取图、落盘、协议地址全在主进程完成 ——
   * 渲染层拿到的是 `myave-output://image/<内容哈希>`，它读不到盘上任何别的文件。
   */
  workbenchFetchOutputs: (
    input: { promptId: string }
  ): Promise<{ ok: true; result: WorkbenchOutputsResult } | { ok: false; error: string }> =>
    ipcRenderer.invoke(IpcChannel.WorkbenchFetchOutputs, input),

  /** 模型 / 工作流目录在哪、有没有（P5-T06 剩余）：只读一层，不递归不下载 */
  workbenchResources: (): Promise<
    { ok: true; resources: import('@shared/workbench').WorkbenchResources } | { ok: false; error: string }
  > => ipcRenderer.invoke(IpcChannel.WorkbenchResources),

  /**
   * 可选 checkpoint 清单（工作流设计要用）。
   * 结论自带 `source` 与 `note`：**空清单不是失败**，界面照样要显示得出来。
   */
  workbenchModels: (): Promise<import('@shared/workbench').CheckpointListResult> =>
    ipcRenderer.invoke(IpcChannel.WorkbenchModels),

  /*
   * 进程管理（P5-T07）：四条语义化方法，**没有一条收路径 / 命令行 / 参数**。
   * 拉起哪个可执行文件、日志写在哪，全由主进程决定；渲染层只能说"启动 / 停止 / 看日志"。
   */
  workbenchProcessStatus: (): Promise<{ ok: true; status: RunnerStatus } | { ok: false; error: string }> =>
    ipcRenderer.invoke(IpcChannel.WorkbenchProcessStatus),
  workbenchProcessStart: (): Promise<RunnerStartResult> => ipcRenderer.invoke(IpcChannel.WorkbenchProcessStart),
  workbenchProcessStop: (): Promise<RunnerStartResult> => ipcRenderer.invoke(IpcChannel.WorkbenchProcessStop),
  workbenchOpenLog: (): Promise<{ ok: true } | { ok: false; error: string }> =>
    ipcRenderer.invoke(IpcChannel.WorkbenchOpenLog)
}

contextBridge.exposeInMainWorld('myave', api)
