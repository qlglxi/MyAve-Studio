import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classifyFailure } from '../service'

/**
 * 连通性测试（P2-T12）失败分类的自检。
 *
 * 钉住一条**说真话**的底线：超时文案必须分阶段 ——
 * 拉模型列表是 GET，走默认重试策略（1 + 2 次）；发最小对话是付费 POST，
 * 网关侧写死 maxAttempts=1 不重发（丢响应不能证明对方没扣费）。
 * 早先两种阶段都写「已自动重试 2 次」，对聊天阶段是假话（2026-10-20 修）。
 */
test('classifyFailure：超时文案分阶段——拉列表说重试过，发对话说没重试', () => {
  const err = { kind: 'timeout', message: '请求超时' }
  const target = 'https://api.example.com/v1 · gpt-4o'
  const models = classifyFailure(err, target, 1200, 'models')
  assert.equal(models.kind, 'timeout')
  assert.match(models.message, /已自动重试 2 次/, '拉模型列表确实重试了 2 次，文案要照实说')

  const chat = classifyFailure(err, target, 1200, 'chat')
  assert.equal(chat.kind, 'timeout')
  assert.doesNotMatch(chat.message, /已自动重试/, '付费对话不重发，文案不许谎称重试过')
  assert.match(chat.message, /没有自动重试/, '要如实告诉主人为什么没有重试')
})

test('classifyFailure：四类错误各归各位，模型不存在单独识别', () => {
  const auth = classifyFailure({ kind: 'auth', status: 401, message: 'bad key' }, 'x', 10, 'models')
  assert.equal(auth.kind, 'auth')

  const net = classifyFailure({ kind: 'network', message: 'connect ECONNREFUSED' }, 'x', 10, 'chat')
  assert.equal(net.kind, 'unreachable')

  const missing = classifyFailure(
    { kind: 'protocol', status: 404, message: 'model gpt-4o does not exist' },
    'x',
    10,
    'chat'
  )
  assert.equal(missing.kind, 'model', '对方说模型不认识时要单独归类，引导去换模型名')

  const wrongUrl = classifyFailure({ kind: 'protocol', status: 404, message: 'page not found' }, 'x', 10, 'chat')
  assert.equal(wrongUrl.kind, 'protocol', '其它 4xx 归协议类（多半是地址少了 /v1）')
})
