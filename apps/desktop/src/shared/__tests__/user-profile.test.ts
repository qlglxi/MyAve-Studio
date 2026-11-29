import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFAULT_USER_PROFILE,
  RELATION_LABELS,
  USER_PROFILE_LIMITS,
  buildUserFrame,
  coerceUserProfile,
  validateUserProfile
} from '../user-profile'
import type { UserProfile } from '../user-profile'

/**
 * 用户设定框架的自检。
 *
 * 钉住四件事：
 *   1. 昵称必填、自定义关系必须写清楚是什么关系；
 *   2. **网友关系下 noAction 强制为 true** —— 隔着屏幕看不见人，写动作就是穿越；
 *   3. 拼出来的段落必须带上「网友」「没见过面」「不要提上次见面」这些硬约束；
 *   4. 空字段不写空行（宁可少说，也不给模型留自由发挥的空地）。
 */

const profile = (patch: Partial<UserProfile>): UserProfile => ({ ...DEFAULT_USER_PROFILE, ...patch })

test('校验：昵称必填且不超长', () => {
  const empty = validateUserProfile({ ...DEFAULT_USER_PROFILE, nickname: '  ' })
  assert.equal(empty.ok, false)
  if (empty.ok) return
  assert.equal(empty.field, 'nickname')

  const long = validateUserProfile({ ...DEFAULT_USER_PROFILE, nickname: '名'.repeat(USER_PROFILE_LIMITS.nickname + 1) })
  assert.equal(long.ok, false)
  if (long.ok) return
  assert.equal(long.field, 'nickname')
})

test('校验：callMe 留空就跟着昵称走', () => {
  const result = validateUserProfile({ ...DEFAULT_USER_PROFILE, nickname: '曦曦', callMe: '  ' })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.value.callMe, '曦曦')
})

test('校验：自定义关系必须写一句说明', () => {
  const result = validateUserProfile({ ...DEFAULT_USER_PROFILE, relation: 'custom', relationNote: '' })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.field, 'relationNote')

  const ok = validateUserProfile({ ...DEFAULT_USER_PROFILE, relation: 'custom', relationNote: '同一个社团的前辈' })
  assert.equal(ok.ok, true)
})

test('校验：网友关系强制禁动作描写，别的类型可关', () => {
  const online = validateUserProfile({ ...DEFAULT_USER_PROFILE, relation: 'online-friend', noAction: false })
  assert.equal(online.ok, true)
  if (!online.ok) return
  assert.equal(online.value.noAction, true)

  const classmate = validateUserProfile({ ...DEFAULT_USER_PROFILE, relation: 'classmate', noAction: false })
  assert.equal(classmate.ok, true)
  if (!classmate.ok) return
  assert.equal(classmate.value.noAction, false)
})

test('校验：话题与雷点去重、限量、单条截断', () => {
  const result = validateUserProfile({
    ...DEFAULT_USER_PROFILE,
    topics: ['音乐', '音乐', '', 5, '名'.repeat(40)],
    avoid: ['恐怖', '恐怖']
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.value.topics, ['音乐', '名'.repeat(USER_PROFILE_LIMITS.topicLength)])
  assert.deepEqual(result.value.avoid, ['恐怖'])
})

test('段落：网友关系要写清「没见过面」和「不要提上次见面」', () => {
  const text = buildUserFrame(profile({ nickname: '曦', callMe: '曦', identity: '在念书，晚上写代码' }))
  assert.ok(text.includes('【关于对面这个人（使用者本人）】'))
  assert.ok(text.includes('「曦」'))
  assert.ok(text.includes('在念书，晚上写代码'))
  assert.ok(text.includes(RELATION_LABELS['online-friend']))
  assert.ok(text.includes('从来没在线下见过面'))
  assert.ok(text.includes('不要'))
  assert.ok(text.includes('上次见面'))
  assert.ok(text.includes('不要**描写对方的动作、表情'))
})

test('段落：noAction 为 false 时不出现禁动作那一条', () => {
  const text = buildUserFrame(profile({ relation: 'bandmate', noAction: false }))
  assert.ok(!text.includes('不要**描写对方的动作、表情'))
  assert.ok(text.includes(RELATION_LABELS.bandmate))
})

test('段落：空字段不留空行', () => {
  const text = buildUserFrame(profile({ identity: '', topics: [], avoid: [], textStyle: '' }))
  assert.ok(!text.includes('身份与近况：'))
  assert.ok(!text.includes('常聊的话题：'))
  assert.ok(!text.includes('雷点'))
  assert.ok(!text.includes('对方打字的样子：'))
})

test('容错：坏数据退回默认，不让聊天停摆', () => {
  assert.equal(coerceUserProfile(null).nickname, DEFAULT_USER_PROFILE.nickname)
  assert.equal(coerceUserProfile({ nickname: '' }).relation, 'online-friend')
  assert.equal(coerceUserProfile({ nickname: '小满' }).nickname, '小满')
})
