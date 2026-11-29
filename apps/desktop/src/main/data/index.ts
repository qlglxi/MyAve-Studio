/**
 * 数据层对外出口（P2-T02）。
 *
 * 壳层只从 '@main/data' 这一个口子进来，不许绕过它去 import 内部文件。
 * 本层内部：db.ts 开库 / migrate.ts 迁移 / queries.ts 语义化查询 / introspect.ts schema 自省。
 */
export {
  openDatabase,
  readDbStatus,
  describeDbStatus,
  probeFts,
  resolveJournalMode,
  tableCounts,
  tableNames,
  ftsRowCount,
  isFtsShadowTable
} from './db'
export type { DbHandle, OpenDatabaseOptions } from './db'

export {
  SCHEMA_VERSION,
  BUSINESS_TABLES,
  FTS_TABLE,
  migrate,
  currentVersion,
  ensureVersionTable,
  readTokenizer,
  readSchemaSql,
  verifyForeignKeys,
  verifyFtsRoundTrip,
  foreignKeysOn,
  supportsTrigram,
  tableColumns
} from './migrate'
export type { MigrateResult, FtsTokenizer } from './migrate'

export { listCharacters, listEpisodes, countCharacters, countEpisodes } from './queries'

// 主题（P2-T05）+ 三合一联动开关（P2-T08）：语义化读写，**只认固定那几个键**，不给通用 KV 口子。
export { readTheme, writeTheme, THEME_SETTING_KEY } from './theme'
export {
  LINKABLE_ITEMS,
  THEME_LINK_KEYS,
  isLinkableItem,
  readThemeLink,
  writeThemeLink,
  readThemeLinkage
} from './theme'
export type { LinkableItem } from './theme'

// 自定义配色方案（P2-T09）：方案是**数据**，整段存在两个固定键里（list / active），读取时逐条过白名单。
export {
  CUSTOM_THEME_LIST_KEY,
  CUSTOM_THEME_ACTIVE_KEY,
  NO_CUSTOM_THEME,
  readCustomThemes,
  saveCustomTheme,
  deleteCustomTheme,
  setActiveCustomTheme
} from './custom-theme'

// 背景图选择（P2-T06）与音乐选择/偏好（P2-T07）：同样是固定键 + 白名单值。
export { readBackgroundSetting, writeBackgroundSetting, BACKGROUND_SETTING_KEY } from './background'
export {
  readAudioSetting,
  writeAudioSetting,
  readAudioPrefs,
  writeAudioVolume,
  writeAudioFlag,
  AUDIO_SETTING_KEY,
  AUDIO_VOLUME_KEY,
  AUDIO_MUTED_KEY,
  AUDIO_LOOP_KEY
} from './audio'

// 台词检索（P3-T02 数据半）：只读，FTS5 主路径 + 中文短词降级 LIKE。
export { countLines, searchLines, DEFAULT_COUNT_CAP, DEFAULT_LIMIT, MAX_LIMIT, MIN_FTS_LEN, findSpans, ftsExpression, likePattern, snippet, splitTerms } from './lines'
export type { LineSearchItem, LineSearchOptions, LineSearchResult, SearchMode } from './lines'

// 画面窗口（P3-T03）：一条台词前后各 N 条，装配在 main/lines/frames.ts。
export { getLineNeighbors } from './lines'
export type { LineNeighbors, LineNeighborRow } from './lines'

// 帧图目录选择（P3-T03）：固定键 lines.shotsDir，值由主进程的目录选择框给出。
export { readShotsSetting, writeShotsSetting, clearShotsSetting, SHOTS_SETTING_KEY } from './lines-shots'

// 首次启动播种（打包版必需）：同一份 db/seed/*.json，语义与 Python 侧一致。
export {
  seedDefaults,
  seedFilesIn,
  describeSeedResult,
  refreshDefaultCharacters,
  describePersonaRefresh,
  CHARACTER_SEED_VERSION
} from './seed'
export type { SeedOptions, SeedResult, SeedSectionResult, SeedFiles, PersonaRefreshResult } from './seed'

// DP-01：settings 表的语义化读写。**只在主进程内部用**（桌宠位置/大小），
// 一个字都没有暴露给 preload —— 渲染层拿不到"任意 KV"这个口子。
export {
  ALLOWED_SETTING_PREFIXES,
  assertSettingKeyAllowed,
  readSetting,
  writeSetting,
  deleteSetting
} from './settings'

export {
  readTableNames,
  readTableColumns,
  readForeignKeys,
  readIndexNames,
  readTriggerNames,
  readObjectSql,
  hasTable
} from './introspect'
