import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MAX_AI_CONFIGS,
  MAX_AI_CONFIG_NAME,
  describeConfig,
  isAiConfigId,
  looksLikeSecret,
  makeAiConfigId,
  parseAiConfigs,
  sanitizeBaseUrl,
  sanitizeConfigName,
  sanitizeModel
} from '../../../shared/ai-config'

/**
 * AI 接口配置的**纯逻辑**自检（P2-T10 / T13）。
 *
 * 这一层挡的是"渲染层塞进来的坏东西"：地址不是 http(s)、地址里带用户名密码、
 * 模型名带奇怪字符、配置名带控制字符、库里那段 JSON 被人手改坏。
 * 真正的网络请求在网关自检里验，这里只验"能不接就不接"。
 *
 * 顺带钉住一条隐私红线：**本模块导出的任何函数都不会返回密钥**（签名里就没有这个口子）。
 */

test('Base URL：只认 http/https，并去掉末尾斜杠', () => {
  assert.equal(sanitizeBaseUrl('https://api.example.com/v1'), 'https://api.example.com/v1')
  assert.equal(sanitizeBaseUrl('https://api.example.com/v1/'), 'https://api.example.com/v1')
  assert.equal(sanitizeBaseUrl('http://127.0.0.1:8080'), 'http://127.0.0.1:8080')
  assert.equal(sanitizeBaseUrl('  https://api.example.com  '), 'https://api.example.com', '首尾空白要吃掉')
})

test('Base URL：挡掉非 http(s)、带凭据、带查询串/片段的地址', () => {
  assert.equal(sanitizeBaseUrl('ftp://api.example.com'), null)
  assert.equal(sanitizeBaseUrl('file:///C:/secret.txt'), null, '本地文件路径绝不能被当成接口地址')
  assert.equal(sanitizeBaseUrl('https://user:pass@api.example.com'), null, '凭据不许写进地址')
  assert.equal(sanitizeBaseUrl('https://api.example.com/v1?key=abc'), null, '查询串不许带')
  assert.equal(sanitizeBaseUrl('https://api.example.com/v1#frag'), null, '片段不许带')
  assert.equal(sanitizeBaseUrl(''), null)
  assert.equal(sanitizeBaseUrl(null), null)
  assert.equal(sanitizeBaseUrl(123), null)
  assert.equal(sanitizeBaseUrl('https://' + 'a'.repeat(220) + '.com'), null, '超长要拒')
})

test('模型名：可见 ASCII 与常见分隔符可以，空格/中文/控制字符不行', () => {
  assert.equal(sanitizeModel('deepseek-chat'), 'deepseek-chat')
  assert.equal(sanitizeModel('gpt-4o-mini'), 'gpt-4o-mini')
  assert.equal(sanitizeModel('qwen2.5:7b'), 'qwen2.5:7b', '冒号也允许（本地推理常用）')
  assert.equal(sanitizeModel('  deepseek-chat  '), 'deepseek-chat')
  assert.equal(sanitizeModel('带中文的模型'), null)
  assert.equal(sanitizeModel('a b'), null)
  assert.equal(sanitizeModel('a\nb'), null)
  assert.equal(sanitizeModel(''), null)
  assert.equal(sanitizeModel(42), null)
})

test('配置名：控制字符被抹掉、空名给默认名、超长截断', () => {
  assert.equal(sanitizeConfigName('主力'), '主力')
  assert.equal(sanitizeConfigName('  主力  '), '主力')
  assert.equal(sanitizeConfigName(''), '配置 1')
  assert.equal(sanitizeConfigName(null, 2), '配置 2')
  assert.equal(sanitizeConfigName('a\u0000b\u001fc'), 'abc', '控制字符不许留')
  assert.equal(sanitizeConfigName('长'.repeat(60)).length, MAX_AI_CONFIG_NAME)
})

test('密钥形状：太短/太长/带换行都不算，正常长串才算', () => {
  assert.equal(looksLikeSecret('sk-1234567890abcdef'), true)
  assert.equal(looksLikeSecret('short'), false, '短于 8 个字符直接拒')
  assert.equal(looksLikeSecret('has\nnewline'), false)
  assert.equal(looksLikeSecret('x'.repeat(600)), false, '超长拒')
  assert.equal(looksLikeSecret('   '), false)
  assert.equal(looksLikeSecret(undefined), false)
})

test('配置 id：只认 c- 加 8 位十六进制', () => {
  assert.equal(isAiConfigId('c-1234abcd'), true)
  assert.equal(isAiConfigId('c-1234ABCD'), false, '大写不认（我们只生成小写）')
  assert.equal(isAiConfigId('1234abcd'), false)
  assert.equal(isAiConfigId('c-123'), false)
  assert.equal(isAiConfigId(null), false)
})

test('生成 id：与已占用的不重复，且形状合法', () => {
  const taken: string[] = []
  // 用确定性随机数：前两次都撞上同一个候选值，证明它会重试
  const sequence = [0.5, 0.5, 0.25]
  let index = 0
  const random = (): number => sequence[index++ % sequence.length]
  const first = makeAiConfigId(taken, random)
  taken.push(first)
  const second = makeAiConfigId(taken, random)
  assert.equal(isAiConfigId(first), true)
  assert.equal(isAiConfigId(second), true)
  assert.notEqual(first, second, '撞了就换一个，不许返回重复 id')
})

test('解析库里的 JSON：整段坏掉给空数组，单条坏掉只丢那一条，按更新时间新的在前', () => {
  assert.deepEqual(parseAiConfigs('不是 JSON'), { list: [], dropped: 1 })
  assert.deepEqual(parseAiConfigs('{}'), { list: [], dropped: 1 }, '不是数组也算坏')
  assert.deepEqual(parseAiConfigs(''), { list: [], dropped: 0 })
  assert.deepEqual(parseAiConfigs(null), { list: [], dropped: 0 })

  const raw = JSON.stringify([
    { id: 'c-00000001', name: '旧的', baseUrl: 'https://a.example.com/v1', model: 'm1', updatedAt: '2026-10-01T00:00:00.000Z' },
    { id: 'c-00000002', name: '新的', baseUrl: 'https://b.example.com/v1', model: 'm2', updatedAt: '2026-10-13T00:00:00.000Z' },
    { id: '坏的', baseUrl: 'https://c.example.com/v1', model: 'm3', updatedAt: '2026-10-13T00:00:00.000Z' },
    { id: 'c-00000004', baseUrl: 'ftp://c.example.com', model: 'm4', updatedAt: '2026-10-13T00:00:00.000Z' }
  ])
  const parsed = parseAiConfigs(raw)
  assert.equal(parsed.dropped, 2, '坏 id 与坏地址各丢一条')
  assert.deepEqual(parsed.list.map((item) => item.name), ['新的', '旧的'])
})

test('解析库里的 JSON：条数封顶（多配置是备用接口，不是配置仓库）', () => {
  const many = Array.from({ length: MAX_AI_CONFIGS + 5 }, (_, i) => ({
    id: `c-${i.toString(16).padStart(8, '0')}`,
    name: `第 ${i} 份`,
    baseUrl: 'https://api.example.com/v1',
    model: 'm',
    updatedAt: new Date(1_700_000_000_000 + i * 1000).toISOString()
  }))
  const parsed = parseAiConfigs(JSON.stringify(many))
  assert.equal(parsed.list.length, MAX_AI_CONFIGS)
  assert.equal(parsed.list[0].name, `第 ${MAX_AI_CONFIGS + 4} 份`, '留下来的是最新的那几份')
})

test('给人看的一行摘要里只有名字/地址/模型，没有密钥的位置', () => {
  const line = describeConfig({
    id: 'c-00000001',
    name: '主力',
    baseUrl: 'https://api.example.com/v1',
    model: 'deepseek-chat',
    updatedAt: '2026-10-13T00:00:00.000Z'
  })
  assert.equal(line, '主力（https://api.example.com/v1 · deepseek-chat）')
  assert.equal(/sk-|[A-Za-z0-9]{32,}/.test(line), false, '摘要里不能出现像密钥的串')
})
