import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MAX_SPEAK_CHARS, speakableText } from '../useSpeech'

/**
 * 语音朗读（P4-T07）的文本清洗。
 *
 * 为什么单独测它：这层是把"屏幕上看到的"变成"嘴里念出来的"，
 * 弄错了就是念一堆星号和代码块 —— 而 TTS 失败不该让对话失败，
 * 所以这里只钉纯函数，不碰 window.speechSynthesis。
 */

test('去掉 markdown 记号（星号 / 井号 / 反引号 / 方括号），别把符号念出来', () => {
  assert.equal(speakableText('**今天**很_开心_'), '今天很开心')
  assert.equal(speakableText('### 标题'), '标题')
  assert.equal(speakableText('[链接]文字'), '链接文字')
})

test('代码块整块换成一句"代码省略"（不该把代码念出来）', () => {
  const text = '看这个：\n```js\nconst a = 1\n```\n就这样'
  const spoken = speakableText(text)
  assert.ok(spoken.includes('（代码省略）'))
  assert.ok(!spoken.includes('const a = 1'))
})

test('连续空白折成一个空格，首尾清干净', () => {
  assert.equal(speakableText('  你好   呀 \n\n  '), '你好 呀')
})

test('超长文本截到上限并带省略号（避免念三分钟停不下来）', () => {
  const long = '啊'.repeat(MAX_SPEAK_CHARS + 50)
  const spoken = speakableText(long)
  assert.equal(spoken.length, MAX_SPEAK_CHARS + 2, '上限 + 两个省略号字符')
  assert.ok(spoken.endsWith('……'))
})

test('刚好到上限不截断', () => {
  const exact = '啊'.repeat(MAX_SPEAK_CHARS)
  assert.equal(speakableText(exact), exact)
})

test('纯空白 / 纯记号 → 空串（调用方据此判"没内容可念"）', () => {
  assert.equal(speakableText('   '), '')
  assert.equal(speakableText('***'), '')
})
