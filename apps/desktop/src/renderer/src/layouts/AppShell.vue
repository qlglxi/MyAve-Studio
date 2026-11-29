<script setup lang="ts">
import { RouterLink, RouterView } from 'vue-router'
import StatusBar from '@renderer/components/StatusBar.vue'
import BackgroundMusic from '@renderer/components/BackgroundMusic.vue'
import { moduleNavItems, APP_TITLE } from '@renderer/router'

/**
 * 壳层骨架（P2-T01 建立，P2-T03 做成正式导航，P2-T04 换成主题令牌）。
 *
 * 左侧五项导航 + 右侧主显示区 + 底部版本/状态条：
 *   - 五项的顺序与模块名来自 router 的 moduleNavItems（与路由共用一份清单，避免两处对不上）；
 *   - 选中态用 --myave-accent（暖粉 / 玫红）填充 + 主色文字，未选中态用 --myave-text-soft：
 *     两套主题下都靠同一组令牌自动换色，组件里【没有】任何字面颜色（P2-T04 红线）；
 *   - 导航项是真 <a href="#/...">：Tab 能聚焦、Enter 能切页，选中项带 aria-current="page"；
 *   - 切主题只改 <html data-theme>（见 theme/index.ts），本组件不会被重建。
 */

/**
 * 极简内联图标（16x16 线框，stroke 走 currentColor）。
 * 只是"这格是干什么的"的提示，不含任何品牌元素；主人定稿视觉后可整套替换。
 */
const navIcons: Record<string, string[]> = {
  // 月亮：双主题切换
  '/theme': ['M11.5 8.5A4.5 4.5 0 0 1 5.5 2.5a4.5 4.5 0 1 0 6 6Z'],
  // 滑杆：设置
  '/settings': ['M2.5 4.5h11', 'M2.5 9.5h11', 'M6 2.8v3.4', 'M10 7.8v3.4'],
  // 对话气泡：聊天
  '/chat': ['M2.5 3.5h11v7h-6.2l-2.8 2.6V10.5H2.5z'],
  // 四宫格：工作台
  '/workbench': ['M2.5 2.5h5v5h-5z', 'M8.5 2.5h5v5h-5z', 'M2.5 8.5h5v5h-5z', 'M8.5 8.5h5v5h-5z'],
  // 放大镜：台词检索
  '/lines': ['M7 2.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9Z', 'M10.4 10.4 14 14']
}
</script>

<template>
  <div class="shell">
    <div class="shell__body">
      <nav class="nav" aria-label="主导航">
        <p class="nav__brand"><span class="nav__brand-text">{{ APP_TITLE }}</span></p>
        <ul class="nav__list">
          <li v-for="item in moduleNavItems" :key="item.path" class="nav__item">
            <RouterLink v-slot="{ href, navigate, isExactActive }" :to="item.path" custom>
              <a
                class="nav__link"
                :class="{ 'nav__link--active': isExactActive }"
                :href="href"
                :aria-current="isExactActive ? 'page' : undefined"
                @click="navigate"
              >
                <svg class="nav__icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                  <path
                    v-for="d in navIcons[item.path] ?? []"
                    :key="d"
                    :d="d"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                </svg>
                <span class="nav__label">{{ item.title }}</span>
              </a>
            </RouterLink>
          </li>
        </ul>
        <p class="nav__note">双主题令牌 · 主题定制 / 台词检索已实现，其余页占位</p>
      </nav>

      <main class="main">
        <RouterView />
      </main>
    </div>

    <StatusBar />

    <!-- 全局背景音乐（P2-T07）：只放一个隐藏的 <audio>，挂在壳层才不会切页面就断 -->
    <BackgroundMusic />
  </div>
</template>

<style scoped>
/*
 * 本文件里【没有】任何字面颜色：全部走 --myave-* 令牌（定义在 src/renderer/src/theme/tokens.css）。
 * 想改外观请改令牌，别在这里加色值。
 */
.shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  margin: 0;
  background: var(--myave-bg);
  color: var(--myave-text);
  font-family: var(--myave-font-body);
  font-size: var(--myave-text-base);
  line-height: var(--myave-leading-body);
}

.shell__body {
  display: flex;
  flex: 1;
  min-height: 0;
}

.nav {
  display: flex;
  flex-direction: column;
  width: 200px;
  padding: var(--myave-space-4) var(--myave-space-3);
  border-right: 1px solid var(--myave-line);
  background: var(--myave-surface);
}

/*
 * 品牌区 = 导航的"头部"：极淡品牌色底 + 1px 分隔线，让它跟下面的导航项明显分层，
 * 而不是一片白里挂一行字。底色是 --myave-primary 6% 的极淡混色（颜色仍来自令牌）。
 * 负外边距把这块底一直铺到导航左右边缘与顶边（导航自身有 16px / 12px 内边距）。
 * 注意：这里【不能】再写 background-clip: text —— 那会把这块底色一起裁进字里，
 * 等于底色没写（第一版就踩了这个坑）。渐变文字挪到内层 .nav__brand-text 上。
 */
.nav__brand {
  margin: calc(-1 * var(--myave-space-4)) calc(-1 * var(--myave-space-3)) var(--myave-space-4);
  padding: var(--myave-space-4) var(--myave-space-3) var(--myave-space-3);
  border-bottom: 1px solid var(--myave-line);
  background: color-mix(in srgb, var(--myave-primary) 6%, transparent);
  font-family: var(--myave-font-display);
  /* 比导航项（--myave-text-base）大一号，坐实"这是标题" */
  font-size: var(--myave-text-lg);
  /* 嵌入的子集只有 400 一档，这里的粗体由浏览器合成 —— 够看出"这是标题" */
  font-weight: 700;
  letter-spacing: 1px;
}

/*
 * 渐变文字：主色 -> 强调色（Mujica 那套在下面覆盖成 金色 -> 强调色）。
 * color 先给主色兜底：万一 background-clip: text 不被支持，也只是没有渐变，不会透明到看不见。
 */
.nav__brand-text {
  color: var(--myave-primary);
  background-image: linear-gradient(100deg, var(--myave-primary), var(--myave-accent));
  -webkit-background-clip: text;
  background-clip: text;
  -webkit-text-fill-color: transparent;
}

/* Ave Mujica（暗黑）那套：品牌字改成 金色 -> 强调色（--myave-gold 是这套专属令牌） */
[data-theme='mujica'] .nav__brand-text {
  background-image: linear-gradient(100deg, var(--myave-gold), var(--myave-accent));
}

.nav__list {
  display: flex;
  flex-direction: column;
  gap: var(--myave-space-1);
  margin: 0;
  padding: 0;
  list-style: none;
}

.nav__item {
  margin: 0;
}

/*
 * 未选中：次级文字色。上下留白比原先宽松一格，圆角走 --myave-radius-sm。
 * position: relative 是给选中态的左侧竖条留的定位参照。
 */
.nav__link {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--myave-space-2);
  padding: 10px var(--myave-space-3);
  border-radius: var(--myave-radius-sm);
  color: var(--myave-text-soft);
  font-size: var(--myave-text-base);
  text-decoration: none;
  /* 悬停 / 选中的换色都走 0.15s 过渡，不要生硬跳变 */
  transition:
    background-color 0.15s ease,
    color 0.15s ease;
}

/* 悬停：底抬起一层 + 文字转主色；图标走 currentColor，自动跟着变 */
.nav__link:hover {
  background: var(--myave-surface-2);
  color: var(--myave-primary);
}

/*
 * 选中态：左侧一根 4px 圆角竖条 + 面板底色抬起 + 主色文字。
 * 为什么不整块涂强调色：主人给的暖粉 / 玫红都偏亮，白字压上去对比度只有 2.3:1，读不清；
 * 竖条既看得见品牌色，正文又是 --myave-primary（亮底 / 暗底各有一档），两套主题都跟着令牌走。
 * 竖条用伪元素而不是 box-shadow，是为了让它自带圆角、上下留一点缩进，像一根"指示条"。
 */
.nav__link--active {
  background: var(--myave-surface-2);
  color: var(--myave-primary);
  font-weight: var(--myave-font-weight-medium);
}

.nav__link--active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 50%;
  transform: translateY(-50%);
  width: 4px;
  height: calc(100% - var(--myave-space-2));
  border-radius: var(--myave-radius-sm);
  background: var(--myave-accent);
}

/* 选中项的图标单独上强调色（文字是主色，图标要跟文字区分开才看得出选中） */
.nav__link--active .nav__icon {
  color: var(--myave-accent);
}

/* Ave Mujica（暗黑）那套：竖条与图标改金色，暗底上的存在感比玫红强 */
[data-theme='mujica'] .nav__link--active::before {
  background: var(--myave-gold);
}

[data-theme='mujica'] .nav__link--active .nav__icon {
  color: var(--myave-gold);
}

/*
 * Ave Mujica（暗黑）那套：选中项【文字】改用 --myave-text（= #eaeaf0，亮）。
 * 原因：暗紫主色 #6b4f8c 压在选中项底 --myave-surface-2 (#2a2438) 上对比度只有约 2.2:1，字看着发糊
 * （主人已同意改）。改成正文亮色后，底色仍是 --myave-surface-2，对比度上到十几比一。
 *
 * 只动这一个属性：金色竖条（上面那条 ::before）与金色图标（.nav__icon）一个字没动，
 * 悬停态 / 过渡 / 圆角 / 布局 / aria-current / Tab 可达性也一律没动。
 * MyGO（明亮）那套不写覆盖，继续走 --myave-primary（原样）。
 */
[data-theme='mujica'] .nav__link--active {
  color: var(--myave-text);
}

/*
 * 键盘可达（P2-T03 的 Tab 能力一个都没动）：聚焦时给一圈焦点环。
 * 用 --myave-focus-ring 而不是写死主色 —— MyGO 下它就等于 --myave-primary，
 * Mujica 下它是金色（主色紫在暗底上太糊，这就是这个令牌存在的理由）。
 */
.nav__link:focus-visible {
  outline: 2px solid var(--myave-focus-ring);
  outline-offset: 2px;
}

.nav__icon {
  flex: none;
  width: 16px;
  height: 16px;
}

.nav__label {
  white-space: nowrap;
}

.nav__note {
  margin: auto 0 0;
  font-size: var(--myave-text-xs);
  line-height: var(--myave-leading-body);
  color: var(--myave-text-soft);
}

.main {
  flex: 1;
  min-width: 0;
  overflow: auto;
  background: var(--myave-bg);
}
</style>
