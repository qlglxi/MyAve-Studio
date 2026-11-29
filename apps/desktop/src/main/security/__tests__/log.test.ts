import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  forgetSecret,
  logSafe,
  rememberSecret,
  resetRedactionForTest,
  safeText,
  secretCount
} from '../log'

/**
 * 全局日志脱敏钩子自检（P2-T11）。
 *
 * 三件事必须成立：
 *   1. **见过的密钥**写进日志/错误文案时变成 `***`（不管哪家的 Key 形状）；
 *   2. 还没见过的 `sk-` 开头也先打码（兜底）；
 *   3. 家目录里的 Windows 用户名打码成 `<用户>` —— 分享日志时不许带出人名。
 *
 * 另外钉住"删除配置就忘掉密钥"：不然后面同一条 Key 再出现时打不打码全看运气。
 */

test('见过的密钥：出现在任何文字里都被打码，且逐字不残留', () => {
  resetRedactionForTest()
  const secret = 'zz9-YmT4pQ2r-Lk8s-vW3x-0123456789'
  rememberSecret(secret)
  assert.equal(secretCount(), 1)

  const line = `请求失败：Authorization: Bearer ${secret} 被拒绝`
  const safe = safeText(line)
  assert.equal(safe.includes(secret), false, '原文里不许残留密钥')
  assert.ok(safe.includes('***'), '要留下打码痕迹，别静默删掉')
  assert.ok(safe.includes('被拒绝'), '打码不能把整句都吃掉')
})

test('太短的「密钥」不记：否则会把正常字词误伤成星号', () => {
  resetRedactionForTest()
  rememberSecret('abc')
  assert.equal(secretCount(), 0)
  assert.equal(safeText('abc 是一个单词'), 'abc 是一个单词')
})

test('忘记密钥之后不再按「见过的」打码（但 sk- 兜底仍然生效）', () => {
  resetRedactionForTest()
  rememberSecret('azure-key-0123456789abcdef')
  assert.ok(safeText('值 = azure-key-0123456789abcdef').includes('***'))
  forgetSecret('azure-key-0123456789abcdef')
  assert.equal(secretCount(), 0)
  assert.equal(safeText('值 = azure-key-0123456789abcdef'), '值 = azure-key-0123456789abcdef')

  // sk- 形状即使没被记住也会打码（兜底正则）
  const sk = 'sk-abcdef123456'
  assert.equal(safeText(`key=${sk}`).includes(sk), false)
})

test('家目录用户名打码：Windows 反斜杠路径、正斜杠路径都认', () => {
  resetRedactionForTest()
  assert.equal(safeText('C:\\Users\\Administrator\\.myave\\secrets.bin'), 'C:\\Users\\<用户>\\.myave\\secrets.bin')
  assert.equal(safeText('/home/wanghancong/.myave/secrets.bin'), '/home/<用户>/.myave/secrets.bin')
  assert.equal(safeText('/Users/wanghc/Library/x'), '/Users/<用户>/Library/x')
  assert.equal(safeText('没有路径的一句话'), '没有路径的一句话')
})

test('logSafe：先脱敏再截断，超长行带省略号与剩余字数', () => {
  resetRedactionForTest()
  const secret = 'very-secret-key-1234'
  rememberSecret(secret)
  const written: string[] = []
  const original = process.stdout.write.bind(process.stdout)
  // 只截获，不真的打屏（自检输出要保持干净）
  ;(process.stdout as unknown as { write: (chunk: string) => boolean }).write = (chunk: string): boolean => {
    written.push(String(chunk))
    return true
  }
  try {
    logSafe('x'.repeat(900) + ' ' + secret, 'test')
  } finally {
    ;(process.stdout as unknown as { write: typeof original }).write = original
  }
  assert.equal(written.length, 1)
  const line = written[0]
  assert.ok(line.startsWith('[test] '), '要有前缀')
  assert.equal(line.includes(secret), false, '截断之前必须先脱敏')
  assert.ok(line.includes('…(+'), '截断要留痕迹')
})

test('safeText 对非字符串也安全（错误对象、null、数字）', () => {
  resetRedactionForTest()
  assert.equal(safeText(null), 'null')
  assert.equal(safeText(404), '404')
  assert.equal(safeText(new Error('boom')), 'Error: boom')
})
