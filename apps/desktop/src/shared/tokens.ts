/**
 * token 估算（shared 版，纯函数）
 *
 * 为什么要单独一份：世界书 / 用户设定 / 语料都要在**拼提示词之前**先算预算，
 * 而 `main/gateway/chat.ts` 里那个 `estimateTokens` 属于主进程的网关层（渲染层不能 import）。
 * 口径与网关层保持一致，免得两边算出来的数差一倍：
 *   · CJK 字符 1 token / 字；
 *   · 其余字符 4 字符 ≈ 1 token（向上取整）。
 *
 * 这**是估算**，调用方一律按估算处理，别当账单。
 */

/** 粗略判断一个字符算不算 CJK（含全角标点） */
function isCjk(ch: string): boolean {
  return /[\u3000-\u9fff\uff00-\uffef]/.test(ch)
}

/** 估算一段文本的 token 数（空串 = 0） */
export function estimateTokens(text: string): number {
  if (!text) return 0
  let cjk = 0
  let other = 0
  for (const ch of text) {
    if (isCjk(ch)) cjk += 1
    else other += 1
  }
  return cjk + Math.ceil(other / 4)
}

/** 一组文本合计多少 token */
export function estimateTokensOfAll(texts: readonly string[]): number {
  let total = 0
  for (const text of texts) total += estimateTokens(text)
  return total
}
