<script setup lang="ts">
/**
 * 模块占位页的公共排版壳（P2-T03 建立，P2-T04 换成主题令牌 + 开一个内容插槽）。
 *
 * 五条路由各有【自己的】视图组件（ThemeView / SettingsView / ChatView / WorkbenchView / LinesView），
 * 每个视图把自己的模块名、将来做什么、出处、后续任务传进来；这里只负责排版，
 * 既不持有任何模块内容，也【不会】被路由直接挂载 —— 免得又退回"五条路由共用一个空白页"。
 *
 * P2-T04 新增默认插槽：主题定制页要放"两套主题切换按钮 + 色板"这类真控件，
 * 公共壳不该知道那些内容；其余四页不传插槽，外观与 P2-T03 一致。
 *
 * 配色全走 --myave-* 令牌（src/renderer/src/theme/tokens.css），本文件内没有字面色值。
 */

const props = withDefaults(
  defineProps<{
    /** 模块名，与左侧导航项的文字一致 */
    title: string
    /** 这个模块将来干什么 —— 一句话，抄自 PRD 或任务标题，不许自己编 */
    future: string
    /** 上面那句话的出处 */
    source: string
    /** 落地这个模块的后续任务（编号 + 标题） */
    tasks: string[]
    /**
     * 这一页当前实现到什么程度（徽章文字）。
     * 默认是「框架占位，功能未实现」——**已经能用的页面必须自己传真实状态**，
     * 不许挂着"未实现"的假徽章（路由探针会逐页断言这里的文字）。
     */
    status?: string
  }>(),
  { status: '框架占位，功能未实现' }
)
</script>

<template>
  <article class="module">
    <!-- 这行是"这一页做到哪了"的状态徽章：路由探针逐页断言它的文字，别删别改字 -->
    <p class="module__badge" :data-status="props.status">{{ props.status }}</p>
    <h1 class="module__title">{{ title }}</h1>
    <p class="module__future">{{ future }}</p>
    <p class="module__source">出处：{{ source }}</p>

    <!-- 模块自己的内容；不传插槽时这里什么都不渲染 -->
    <div v-if="$slots.default" class="module__slot">
      <slot />
    </div>

    <section class="module__tasks">
      <h2 class="module__tasks-title">后续落地任务</h2>
      <ul class="module__task-list">
        <li v-for="task in tasks" :key="task" class="module__task">{{ task }}</li>
      </ul>
    </section>
  </article>
</template>

<style scoped>
/* 颜色 / 字号 / 间距全走令牌，本文件没有字面色值 */
.module {
  padding: var(--myave-space-6);
  max-width: 760px;
}

.module__badge {
  display: inline-block;
  margin: 0 0 var(--myave-space-3);
  padding: 2px var(--myave-space-2);
  border: 1px solid var(--myave-line);
  border-radius: var(--myave-radius-sm);
  background: var(--myave-surface-2);
  font-size: var(--myave-text-xs);
  color: var(--myave-text-soft);
}

.module__title {
  margin: 0 0 var(--myave-space-3);
  /* 页面大标题走标题字体（主人圈定的方案 C：M PLUS Rounded 1c），正文走正文字体 */
  font-family: var(--myave-font-display);
  font-size: var(--myave-text-xl);
  font-weight: var(--myave-font-weight-medium);
  color: var(--myave-text);
}

.module__future {
  margin: 0 0 var(--myave-space-2);
  font-size: var(--myave-text-base);
  line-height: var(--myave-leading-body);
  color: var(--myave-text);
}

.module__source {
  margin: 0 0 var(--myave-space-5);
  font-size: var(--myave-text-xs);
  line-height: var(--myave-leading-body);
  color: var(--myave-text-soft);
}

.module__slot {
  margin: 0 0 var(--myave-space-5);
}

.module__tasks-title {
  margin: 0 0 var(--myave-space-2);
  font-size: var(--myave-text-sm);
  font-weight: var(--myave-font-weight-medium);
  color: var(--myave-text-soft);
}

.module__task-list {
  margin: 0;
  padding-left: 18px;
}

.module__task {
  font-size: var(--myave-text-sm);
  line-height: var(--myave-leading-body);
  color: var(--myave-text-soft);
}
</style>
