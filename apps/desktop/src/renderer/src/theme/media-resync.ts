/**
 * "媒体状态可能变了，去重读一次"的小广播（P2-T08）
 *
 * 为什么需要它：切主题会让**主进程**顺手把背景图/音乐也换掉（三合一联动），
 * 而渲染层的背景图/音乐状态是各自单例的响应式镜像 —— 它们不会自己知道这件事。
 *
 * 为什么不用 Vue 的 provide/inject 或事件总线库：
 *   - 挂载点不同（背景图状态在主题页用、播放器元素在壳层），层级上够不着；
 *   - 只有一件事要广播，一个 Set 的回调表就够了，不值得引入依赖。
 *
 * 触发时机（都在"改动已经落库之后"）：
 *   1. 主题切换成功（useTheme 的 changed 回调）；
 *   2. 改联动开关（主题页点了"恢复跟随主题"，主进程会立刻套用一次）。
 */
type Listener = () => void

const listeners = new Set<Listener>()

/** 订阅；返回退订函数（组件卸载要调，否则重复订阅会重读多次）。 */
export function onMediaResync(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 广播一次。监听器抛错不影响别人（一个坏了不该拖垮全部）。 */
export function notifyMediaResync(): void {
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch {
      // 单读一次失败不影响别的订阅者
    }
  }
}

/** 测试用：清空订阅 */
export function resetMediaResyncForTest(): void {
  listeners.clear()
}
