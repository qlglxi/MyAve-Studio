/**
 * IPC 通道名白名单（P2-T01 建立，P2-T02 扩了三条数据通道）。
 *
 * 规矩：所有通道名集中在这里，main / preload / renderer 三边只引用常量，不写裸字符串；
 * 新增通道 = 在这里加一行 + 在 `src/main/ipc/` 下按约定注册同名 handler。
 *
 * 命名：`<域>:<语义化动作>`。**禁止** `db:query` / `db:run` 这类能带 SQL 进来的通道名。
 */
export const IpcChannel = {
  /** renderer -> main：取应用基础信息，返回 AppInfo */
  AppInfo: 'app:info',

  /** renderer -> main：取库状态（schema 版本 + 表清单 + 行数 + 探针结论），返回 DbStatus */
  DbStatus: 'db:status',

  /** renderer -> main：取角色列表（只读投影），返回 CharacterSummary[] */
  ListCharacters: 'db:list-characters',

  /** renderer -> main：取剧集列表（只读投影），返回 EpisodeSummary[] */
  ListEpisodes: 'db:list-episodes',
  GetTheme: 'theme:get',
  SetTheme: 'theme:set',
  ThemeShortcutStatus: 'theme:shortcut-status',
  ThemeToggle: 'theme:toggle',

  // 背景图（P2-T06）：全部语义化，**没有一条接收路径参数**。
  /** renderer -> main：取背景图清单 + 当前选择，返回 BackgroundResult */
  BackgroundList: 'background:list',
  /** renderer -> main：选一个背景（只传"标识"，如 builtin:mygo），返回 BackgroundResult */
  BackgroundSet: 'background:set',
  /** renderer -> main：导入一张本地图片（**文件由主进程自己开对话框挑**），返回 BackgroundResult */
  BackgroundImport: 'background:import',
  /** renderer -> main：删掉一张导入的图（显式删除），返回 BackgroundResult */
  BackgroundRemove: 'background:remove',

  // 背景音乐（P2-T07）：同样语义化，**没有一条接收路径参数**。
  /** renderer -> main：取音乐清单 + 当前选择 + 播放器偏好，返回 AudioResult */
  AudioList: 'audio:list',
  /** renderer -> main：选一首曲子（只传"标识"），返回 AudioResult */
  AudioSet: 'audio:set',
  /** renderer -> main：导入一个本地音频（**文件由主进程自己开对话框挑**），返回 AudioResult */
  AudioImport: 'audio:import',
  /** renderer -> main：删掉一首导入的曲子，返回 AudioResult */
  AudioRemove: 'audio:remove',
  /** renderer -> main：改播放器偏好（音量 0~1 / 静音 / 循环），返回 AudioResult */
  AudioPrefs: 'audio:prefs',

  // 三合一联动（P2-T08）：配色永远跟主题走，背景图与音乐各有一个"是否跟随主题"的开关。
  /** renderer -> main：读两项的联动开关，返回 ThemeLinkageResult */
  ThemeLinkage: 'theme:linkage',
  /** renderer -> main：改一项的联动开关（恢复联动时立刻套用当前主题），返回 ThemeLinkageResult */
  ThemeSetLinkage: 'theme:set-linkage',

  // 自定义配色方案（P2-T09）：只能存/取/删"名字 + 颜色"，且颜色值过白名单才可能写进样式。
  /** renderer -> main：列出已保存方案 + 当前生效的那套，返回 CustomThemeResult */
  CustomThemeList: 'theme:custom-list',
  /** renderer -> main：存一套方案（新建或按 id 覆盖），返回 CustomThemeResult */
  CustomThemeSave: 'theme:custom-save',
  /** renderer -> main：删一套方案（只认自定义方案 id，内置两套不在这个列表里） */
  CustomThemeDelete: 'theme:custom-delete',
  /** renderer -> main：选用 / 停用（传 none 即回到内置主题） */
  CustomThemeApply: 'theme:custom-apply',

  // 设置中心 · AI 接口配置（P2-T10~T14）：全部语义化，**没有任何一条能带路径、SQL 或密钥回显**。
  /** renderer -> main：取配置列表 + 生效项 + 每条有没有密钥（不含密钥），返回 AiConfigResult */
  AiState: 'ai:state',
  /** renderer -> main：存一条配置（可选同时存密钥 —— 密钥只会写进加密存储，不回显） */
  AiSave: 'ai:save',
  /** renderer -> main：删一条配置（连密钥一起删） */
  AiRemove: 'ai:remove',
  /** renderer -> main：切换生效配置（立刻重建网关） */
  AiActivate: 'ai:activate',
  /** renderer -> main：只删密钥、保留配置 */
  AiForgetKey: 'ai:forget-key',
  /** renderer -> main：一键连通性测试（/models + 一次最小对话） */
  AiTest: 'ai:test',
  /** renderer -> main：取用量（总次数 / token，按配置与按日） */
  AiUsage: 'ai:usage',

  // 台词检索（P3-T02 界面半）：语义化，只收"查询条件"这种结构化对象。
  /** renderer -> main：按关键词 + 季 / 集 / 角色 + 翻页查台词，返回 LineSearchResult */
  LinesSearch: 'lines:search',
  /** renderer -> main：打开字幕文件选择器，解析后**只回统计、不写库**（P3-T01 预读） */
  LinesPickSubtitles: 'lines:pick-subtitles',
  /** renderer -> main：拿预读时发的 token 确认入库（路径只留在主进程，渲染层递不了路径） */
  LinesImportSubtitles: 'lines:import-subtitles',
  /** renderer -> main：画面预览现在能不能看（帧图目录在不在、里面有没有帧）· P3-T03 */
  LinesShotState: 'lines:shot-state',
  /** renderer -> main：弹**目录**选择框选帧图目录（渲染层递不了路径，只能说要选） */
  LinesPickShotDir: 'lines:pick-shot-dir',
  /** renderer -> main：取某条台词的主帧 + 前后各 2 张（越界 / 缺图照常回，由 notice 说明） */
  LinesShotFrames: 'lines:shot-frames',
  /** renderer -> main：把**当前筛选**的台词导出成 txt / csv（保存对话框在主进程弹） */
  LinesExport: 'lines:export',
  /** renderer -> main：取剧情浏览的四份概览（每集 / 每角色 / 未标注 / 名场面）· P3-T06 */
  LinesOverview: 'lines:overview',
  /** renderer -> main：补录集标题（空串 = 清空） */
  LinesSetEpisodeTitle: 'lines:set-episode-title',
  /** renderer -> main：标记 / 取消名场面（改 importance，1~5） */
  LinesSetImportance: 'lines:set-importance',
  /** renderer -> main：分页列出某一集 / 某个角色 / 未标注的台词（浏览用，不带关键词） */
  LinesListPage: 'lines:list-page',
  /** renderer -> main：人工标注 —— 把一条台词标给某个角色，或清回未标注 · P3-T04 */
  LinesAssignCharacter: 'lines:assign-character',
  /** renderer -> main：说话人轮转提示（同集上一条是谁）—— 只是候选，不写库 · P3-T04 */
  LinesSpeakerHints: 'lines:speaker-hints',
  /** renderer -> main：随机抽 N 条已标注台词供复核 · P3-T04 */
  LinesSampleLabeled: 'lines:sample-labeled',
  /** renderer -> main：AI 剧情分析 —— 看这个范围要跑多少条、大概多少 token（P3-T05） */
  LinesAnalysisPreview: 'lines:analysis-preview',
  /** renderer -> main：开跑（界面必须先让主人点确认） */
  LinesAnalysisStart: 'lines:analysis-start',
  /** renderer -> main：读批处理进度 / 失败清单 */
  LinesAnalysisStatus: 'lines:analysis-status',
  /** renderer -> main：取消（已写回的不回滚） */
  LinesAnalysisCancel: 'lines:analysis-cancel',

  // 异常上报（第 7 周辅助功能）：只有"发出去就忘"这一条 send，没有返回值。
  /** renderer -> main：渲染层未捕获的异常 / 未处理的 Promise 拒绝（写进 app-YYYYMMDD.log） */
  DiagRendererError: 'diag:renderer-error',

  // AI 聊天（P4-T02 / T03）：会话与消息都落库；system prompt 由主进程按角色卡拼，界面改不了。
  /** renderer -> main：能聊的角色 + 网关配没配好 */
  ChatCharacters: 'chat:characters',
  /** renderer -> main：会话列表（按最近更新排序） */
  ChatSessions: 'chat:sessions',
  /** renderer -> main：新建会话（挂在某个角色上） */
  ChatCreate: 'chat:create',
  /** renderer -> main：删会话（消息级联删除） */
  ChatDelete: 'chat:delete',
  /** renderer -> main：读某个会话的消息（最近若干条，升序） */
  ChatMessages: 'chat:messages',
  /** renderer -> main：发一句话（先落库 → 调网关 → 助手回复落库） */
  ChatSend: 'chat:send',

  // 角色扮演的三块配置（P4-T08）：世界书 / 用户设定框架 / 表情包。
  // 都是"读整份 → 改一改 → 存整份"，校验在主进程做，字段错误原样回给界面。
  /** renderer -> main：读世界书（没存过就回默认背景） */
  RoleplayWorldbook: 'roleplay:worldbook',
  /** renderer -> main：存世界书（校验失败回 `entries[i].xxx` 字段路径） */
  RoleplayWorldbookSave: 'roleplay:worldbook-save',
  /** renderer -> main：恢复默认背景世界书 */
  RoleplayWorldbookReset: 'roleplay:worldbook-reset',
  /** renderer -> main：读用户设定（对面是谁 + 什么关系） */
  RoleplayProfile: 'roleplay:profile',
  /** renderer -> main：存用户设定（网友关系下 noAction 强制为 true） */
  RoleplayProfileSave: 'roleplay:profile-save',
  /** renderer -> main：读表情包整套 */
  RoleplayStickers: 'roleplay:stickers',
  /** renderer -> main：存表情包整套（非法条目丢掉，不整体报错） */
  RoleplayStickersSave: 'roleplay:stickers-save',
  /** renderer -> main：这个角色有多少条台词语料可用（界面上显示"语料吃到多少"） */
  RoleplayVoice: 'roleplay:voice',

  // 角色管理（P4-T04 自建表单 / P4-T06 导入导出）：两个文件对话框都由主进程弹。
  /** renderer -> main：角色列表（不含人设全文） */
  CharactersList: 'characters:list',
  /** renderer -> main：读一条完整角色记录（编辑表单用） */
  CharactersRead: 'characters:read',
  /** renderer -> main：建 / 改一个角色（校验失败回具体字段） */
  CharactersSave: 'characters:save',
  /** renderer -> main：删自建角色（内置的不许删） */
  CharactersDelete: 'characters:delete',
  /** renderer -> main：导入角色卡 JSON（选文件 → 解析 → 逐张入库） */
  CharactersImport: 'characters:import',
  /** renderer -> main：导出角色卡 JSON（单卡或全部） */
  CharactersExport: 'characters:export',
  /** renderer -> main：角色制造站的 AI 辅助（补人设 / 语气 / 开场白 / 示例对话，结果只回文本不落库） */
  CharactersAiDraft: 'characters:ai-draft',

  // 桌宠台词气泡（DP-04）：抽台词与"点击跳到那一条"
  /** renderer(桌宠) -> main：抽一句这只桌宠自己的台词（免打扰时段返回 null） */
  PetQuote: 'pet:quote',
  /** renderer(桌宠) -> main：点击气泡 → 主窗口切到台词库并定位那一条 */
  PetReveal: 'pet:reveal',
  /** main -> renderer(主窗口)：定位到某条台词（把关键词与筛选带过去） */
  LinesReveal: 'lines:reveal',

  // 桌宠拖拽 / 右键菜单 / 穿透（DP-05）
  /** renderer(桌宠) -> main：拖拽（start / move / end，带鼠标屏幕坐标） */
  PetDrag: 'pet:drag',
  /** renderer(桌宠) -> main：打开主窗口的某一页（白名单：chat / lines / theme / workbench / settings） */
  PetOpenPage: 'pet:open-page',
  /** renderer(桌宠) -> main：隐藏桌宠（恢复用全局快捷键 Ctrl+Shift+Alt+P） */
  PetHide: 'pet:hide',
  /** renderer(桌宠) -> main：穿透模式开关（开启后鼠标事件穿到下层） */
  PetClickThrough: 'pet:click-through',
  /** main -> renderer(主窗口)：切到某一页（白名单同上） */
  Navigate: 'app:navigate',

  // 桌宠设置（DP-08）：读 / 存 / 恢复默认，全部落在 settings 的 pet.* 键
  /** renderer -> main：读桌宠设置 */
  PetGetSettings: 'pet:get-settings',
  /** renderer -> main：存桌宠设置（只认白名单键，值先规范化） */
  PetSaveSettings: 'pet:save-settings',
  /** renderer -> main：恢复桌宠默认设置（删掉行为键，不动窗口位置） */
  PetResetSettings: 'pet:reset-settings',

  // 桌宠点击（DP-06）：点本体 → 打开这只桌宠对应角色的会话
  /** renderer(桌宠) -> main：点一下 → 主窗口前台 + 聊天页 + 该角色的会话（没有就新建） */
  PetOpenChat: 'pet:open-chat',
  /** renderer(桌宠) -> main：桌宠内聊天框要聊的那个会话（只算库、不开主窗口） */
  PetChatTarget: 'pet:chat-target',
  /** renderer(桌宠) -> main：桌宠内聊天框聚焦开关（点输入框才允许抢焦点，平时不抢） */
  PetChatFocusable: 'pet:chat-focusable',
  /** main -> renderer(主窗口)：把聊天页切到某个会话 */
  ChatFocus: 'chat:focus-session',

  // 桌面陪伴（DP-07）：提醒只通过桌宠气泡出现
  /** main -> renderer(桌宠)：到点了，弹一条提醒（久坐 / 喝水） */
  PetCompanion: 'pet:companion',
  /** renderer(桌宠) -> main：用户点了气泡 = 知道了，这条重新计时 */
  PetCompanionAck: 'pet:companion-ack',
  /** main -> renderer(桌宠)：两只互相吐槽（先冒一句，再接一句）· DP-09 */
  PetBanter: 'pet:banter',
  /**
   * main -> renderer(桌宠)：设置变了，立刻按新设置重画一遍。
   * 存在的理由：applyPetSettings() 只管窗口属性，管不到"画哪张立绘"。
   * 没有这条通道时，设置页切成祥子要等下一轮 60 秒轮询才换图，
   * 而 enabled=false 时轮询根本不跑 —— 表现就是"切了没反应，永远只有爱音"。
   */
  PetSettingsChanged: 'pet:settings-changed',

  // AI 工作台（P5-T01 / T02）：检测与官方下载引导
  /** renderer -> main：探一次 ComfyUI（未安装 / 未启动 / 就绪 / 异常） */
  WorkbenchInstallDirectory: 'workbench:install-directory',
  WorkbenchProbe: 'workbench:probe',
  /** renderer -> main：用系统浏览器打开**官方**下载页（白名单） */
  WorkbenchOpenDownload: 'workbench:open-download',

  // 出图任务（P5-T05）：用主人自己导出的工作流，不自带模型与提示词
  /** renderer -> main：选一份工作流 JSON（API 格式）→ 校验 → 只回文件名与节点数 */
  WorkbenchPickWorkflow: 'workbench:pick-workflow',
  /** renderer -> main：用预读 token 提交任务 */
  WorkbenchSubmit: 'workbench:submit',
  /** renderer -> main：读任务状态与输出文件名 */
  WorkbenchHistory: 'workbench:history',
  /** renderer -> main：读 GPU 设备与档位（P5-T06） */
  WorkbenchGpu: 'workbench:gpu',
  /** renderer -> main：把这次任务的输出图取回来落盘，回可直接显示的协议地址（P5-T03） */
  WorkbenchFetchOutputs: 'workbench:fetch-outputs',
  /** renderer -> main：模型 / 工作流目录在哪、有没有（P5-T06 剩余） */
  WorkbenchResources: 'workbench:resources',
  /** renderer -> main：可供选择的 checkpoint 清单（先问内核，再退到扫目录） */
  WorkbenchModels: 'workbench:models',

  // ComfyUI 进程管理（P5-T07）：壳侧启停，不自带内核
  /** renderer -> main：读进程状态（六种状态如实回报） */
  WorkbenchProcessStatus: 'workbench:process-status',
  /** renderer -> main：启动已安装的 ComfyUI（找不到可执行文件就回 unsupported） */
  WorkbenchProcessStart: 'workbench:process-start',
  /** renderer -> main：停止本应用拉起的 ComfyUI（先 TERM 后 KILL） */
  WorkbenchProcessStop: 'workbench:process-stop',
  /** renderer -> main：在文件管理器里定位今天的日志（路径由主进程算） */
  WorkbenchOpenLog: 'workbench:open-log'
} as const

export type IpcChannelName = (typeof IpcChannel)[keyof typeof IpcChannel]
