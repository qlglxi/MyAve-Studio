/**
 * 探针入口（只给 scripts/subtitles-probe.cjs 用）
 *
 * 这里不写任何逻辑，只把「字幕解析 + 季/集推断 + 入库 + 检索」四件事原样导出去，
 * 让探针在 Electron 的 node 里跑**真代码**（而不是在探针里重写一份假的）。
 *
 * 为什么需要这个中转：主进程的 out/ 产物是打成一整包的，外部 require 不到里面的函数；
 * 用 esbuild 把这一份入口单独打一遍，就能在真库上验「重复导入不翻倍」「外键不为空」这类事。
 */
export { importSubtitleCues, countSubtitleLines, subtitleExtIdPrefix } from '../../src/main/data/lines-import'
export { parseSubtitle } from '../../src/main/subtitles/parse'
export { guessEpisode } from '../../src/main/subtitles/episode'
export { searchLines } from '../../src/main/data/lines'
export { collectExportRows, toExportRow, EXPORT_MAX_ROWS } from '../../src/main/data/lines-export'
export { buildCsv, buildTxt, serializeExport, exportFileName } from '../../src/shared/lines-export'
export {
  readLinesOverview,
  writeEpisodeTitle,
  writeLineImportance,
  writeLineCharacter
} from '../../src/main/data/lines-browse'
export { listLines } from '../../src/main/data/lines'
export { pickQuote, readPetCharacterSlug, readQuietHours, resetRecentQuotes, recentQuoteCount } from '../../src/main/pet/quotes'
export { readSetting, writeSetting } from '../../src/main/data/settings'
export { readPetSettings, writePetSettings, resetPetSettings } from '../../src/main/data/pet-settings'
export { resolvePetChatTarget } from '../../src/main/pet/actions'
export { reminderMessage, isReminderDue } from '../../src/shared/pet-companion'
export { candidateInstallPaths, detectComfyUiInstallation } from '../../src/main/workbench/detect'
export { toWorkbenchProbe } from '../../src/main/ipc/workbench'
export { createComfyClient } from '../../src/main/gateway/comfy'
export { gpuTier, describeDevice } from '../../src/shared/workbench'
export { defaultTransport } from '../../src/main/gateway'
export {
  CharacterFieldError,
  deleteCharacter,
  exportCharacterCards,
  importCharacterCards,
  listCharacterRows,
  readCharacterRecord,
  saveCharacter
} from '../../src/main/data/characters'
export {
  appendChatMessage,
  createChatSession,
  deleteChatSession,
  listChatCharacters,
  listChatSessions,
  readCharacterCard,
  readChatMessages,
  updateChatSessionTitle
} from '../../src/main/data/chat'
export { refreshDefaultCharacters } from '../../src/main/data/seed'
