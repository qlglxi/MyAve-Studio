/**
 * 自定义配色方案 · 真机端到端探针（P2-T09 · 验收证据）
 *
 * 单元自检（`npm test` 里的 custom-theme.test.ts，17 条）跑的是纯逻辑 + 假库；
 * 这一层验的是"真写到页面上、真能持久、真删得掉"：
 *   1. **可存可取**：在界面上调两个颜色 → 存 → 页面上的 CSS 变量真的跟着变；
 *   2. **刷新之后还在**：页面 reload 一次，自定义颜色仍然生效（行内变量被重新贴回来）；
 *   3. **选内置主题 = 退出自定义**：点「MyGO 白天」之后颜色回到内置值，不会"点了没反应"；
 *   4. **删除**：删掉之后颜色还原、列表清空、选择落地；
 *   5. **内置两套删不到**：拿 `mygo` 当方案 id 去删，主进程必须拒绝；
 *   6. **颜色白名单**：给一个 `url(...)` 之类的值必须被拒（那是样式注入），页面上也不留痕迹。
 *
 * 跑法（普通 node 当驱动，脚本自己找 electron）：
 *   cd <工作区>\apps\desktop
 *   npm run build
 *   & '<盘符>:\toolchain\node\node.exe' scripts\custom-theme-probe.cjs
 *   （或 npm run probe:custom-theme）
 *
 * 隔离承诺：库与 userData 落在临时目录，跑完删掉。
 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawnSync } = require('node:child_process')

const DESKTOP = path.resolve(__dirname, '..')
const OUT_MAIN = path.join(DESKTOP, 'out', 'main', 'index.js')

function inElectron() {
  try {
    const electron = require('electron')
    return typeof electron === 'object' && electron !== null && typeof electron.app === 'object'
  } catch {
    return false
  }
}

function drive() {
  const electronPath = require('electron')
  if (typeof electronPath !== 'string') {
    console.error('FAIL 拿不到 electron 可执行文件路径（是不是误在 electron 里跑了驱动？）')
    process.exit(2)
  }
  if (!fs.existsSync(OUT_MAIN)) {
    console.error('FAIL 找不到构建产物 ' + OUT_MAIN + '，先跑 npm run build')
    process.exit(2)
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'myave-custom-probe-'))
  try {
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.MYAVE_SMOKE
    env.MYAVE_CUSTOM_PROBE_CHILD = '1'
    const result = spawnSync(electronPath, [__filename, '--root=' + root], { stdio: 'inherit', env, timeout: 180000 })
    if (result.status !== 0) {
      console.error(`FAIL 自定义主题探针没通过（exit=${String(result.status)}）`)
      process.exit(1)
    }
    console.log('CUSTOM_THEME_PROBE_OK 存 / 取 / 刷新保持 / 选内置主题自动退出 / 删除还原 / 内置删不到 / 颜色白名单 —— 全部通过')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function probe(root) {
  const electron = require('electron')
  const { app, BrowserWindow } = electron
  if (!app || typeof app.whenReady !== 'function') {
    console.error('FAIL 必须在真 electron 里跑（ELECTRON_RUN_AS_NODE 要删掉）')
    process.exit(2)
  }

  const userData = path.join(root, 'userData')
  fs.mkdirSync(userData, { recursive: true })
  app.setPath('userData', userData)
  process.env.MYAVE_DB = path.join(root, 'myave.db')

  // 顺序不能动：真 main 在模块加载时注册协议特权
  require(OUT_MAIN)
  await app.whenReady()

  const win = await mainWindow()
  await win.webContents.executeJavaScript("location.hash = '#/theme'", true)
  await delay(1500)

  const page = (expr) => win.webContents.executeJavaScript(expr, true)
  const checks = []
  const check = (cond, label, extra) => {
    checks.push({ ok: !!cond, label })
    console.log((cond ? '  ok   ' : '  FAIL ') + label + (extra === undefined || extra === null ? '' : '   -> ' + String(extra)))
  }

  /** 页面上"自定义配色"的真实状态：行内变量 + 列表 + 读数 */
  const state = () =>
    page(`(function () {
      var root = document.documentElement;
      var items = document.querySelectorAll('[data-custom-item]');
      var line = document.querySelector('[data-custom-line]');
      var err = document.querySelector('[data-custom-error]');
      var list = [];
      for (var i = 0; i < items.length; i++) list.push({ id: items[i].dataset.customId, label: (items[i].querySelector('[data-custom-item-label]') || {}).textContent || '' });
      return {
        inlinePrimary: root.style.getPropertyValue('--myave-primary') || '',
        inlineBg: root.style.getPropertyValue('--myave-bg') || '',
        computedPrimary: getComputedStyle(root).getPropertyValue('--myave-primary').trim(),
        list: list,
        line: line ? line.textContent.trim() : '',
        error: err ? err.textContent.trim() : ''
      };
    })()`)

  const setColor = (token, value) =>
    page(`(function () {
      var el = document.querySelector('[data-custom-token="' + ${JSON.stringify(token)} + '"]');
      if (!el) return false;
      el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`)

  const setType = (selector, value) =>
    page(`(function () {
      var el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`)

  const click = (selector) =>
    page(`(function () { var el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`)

  console.log('---- 自定义配色方案：存 / 取 / 刷新 / 退出 / 删除 / 白名单 ----')

  const initial = await state()
  check(initial.list.length === 0, '一开始没有自定义方案', JSON.stringify(initial.list))
  check(/没在用/.test(initial.line), '读数说明现在用的是内置主题', initial.line)

  // 调两个颜色（界面上真点取色器）
  check(await setType('[data-custom-name]', '黄昏 Live'), '界面上填得到方案名')
  check(await setColor('--myave-primary', '#112233'), '界面上改得到 primary 颜色')
  check(await setColor('--myave-bg', '#f0e6d2'), '界面上改得到 bg 颜色')
  await delay(300)
  const drafting = await state()
  check(drafting.inlinePrimary === '#112233' && drafting.inlineBg === '#f0e6d2', '改颜色是**边调边看**（立刻写进 <html> 的行内变量）', JSON.stringify({ primary: drafting.inlinePrimary, bg: drafting.inlineBg }))

  // 存
  check(await click('[data-custom-save]'), '界面上点得到「存为新方案」')
  await delay(700)
  const saved = await state()
  check(saved.list.length === 1, '存完列表里有一套方案', JSON.stringify(saved.list))
  check(saved.list[0].label === '黄昏 Live', '列表里显示主人起的名字', saved.list[0].label)
  check(/正在用/.test(saved.line), '读数说明正在用这套方案', saved.line)
  check(saved.computedPrimary === '#112233', '页面真的按自定义颜色渲染了', saved.computedPrimary)

  // 刷新保持
  await page('location.reload()')
  await delay(2500)
  await page("location.hash = '#/theme'")
  await delay(1200)
  const reloaded = await state()
  check(reloaded.inlinePrimary === '#112233' && reloaded.computedPrimary === '#112233', '刷新之后自定义颜色仍然生效（从库里贴回来）', JSON.stringify({ inline: reloaded.inlinePrimary, computed: reloaded.computedPrimary }))
  check(reloaded.list.length === 1 && /正在用/.test(reloaded.line), '刷新之后列表与"正在用"也对得上', reloaded.line)

  // 选内置主题 → 应当自动退出自定义。
  // 这里点的是**第二个**主题按钮（Ave Mujica），因为点"当前就是它"的那个主题不会真的写库
  // （控制器对"切到自己"有短路），也就验不到"自动退出自定义"这条。
  const clickSecondTheme = () =>
    page(`(function () {
      var list = document.querySelectorAll('[data-theme-btn]');
      if (list.length < 2) return false;
      list[1].click();
      return true;
    })()`)
  check(await clickSecondTheme(), '界面上点得到内置主题按钮（换成另一套）')
  await delay(1500)
  const backToBuiltin = await state()
  check(backToBuiltin.inlinePrimary === '', '选内置主题之后行内自定义颜色被撤掉了（不会"点了没反应"）', JSON.stringify(backToBuiltin.inlinePrimary))
  check(/没在用/.test(backToBuiltin.line), '读数回到"没在用自定义配色"', backToBuiltin.line)

  // 再选回自定义方案
  check(await click('[data-custom-use]'), '界面上点得到方案的「用它」')
  await delay(700)
  const reused = await state()
  check(reused.computedPrimary === '#112233', '再点一次「用它」又能用上那套方案', reused.computedPrimary)

  // 白名单：注入类颜色必须被拒
  const injected = await page(
    `window.myave.saveCustomTheme({ name: '坏方案', tokens: { '--myave-bg': 'url(https://evil.example/x.png)' } })`
  )
  check(injected && injected.ok === false, '用 url(...) 当颜色会被主进程拒绝（样式注入挡在这里）', injected && injected.error)

  // 混了非法令牌：合法的那一项照样能存（逐个丢，不整块拒）
  const injected2 = await page(
    `window.myave.saveCustomTheme({ name: '坏方案 2', tokens: { '--myave-primary': '#123456', '--myave-font-body': 'Comic Sans MS' } })`
  )
  check(injected2 && injected2.ok === true, '混了非法令牌时：合法的那一项照样能存（逐个丢，不整块拒）', injected2 && injected2.error)
  check(injected2.state.list.length === 2, '库里现在有两套方案', String(injected2.state.list.length))
  check(injected2.state.activeId === injected2.state.list[0].id, '存完自动生效（生效的是刚存的那套）', injected2.state.activeId)

  // 上面这两次是**绕过界面直接调 API**的，页面的镜像不会自己知道 —— reload 一次再看。
  await page('location.reload()')
  await delay(2500)
  await page("location.hash = '#/theme'")
  await delay(1200)
  const afterInjected = await state()
  check(afterInjected.list.length === 2, '刷新之后界面上也是两套方案', String(afterInjected.list.length))
  check(afterInjected.inlineBg !== 'url(https://evil.example/x.png)', '页面上没有留下注入值', afterInjected.inlineBg)
  const fontInline = await page("document.documentElement.style.getPropertyValue('--myave-font-body') || ''")
  check(fontInline === '', '非法令牌（字体族）没有被写进样式（它根本不在白名单里）', JSON.stringify(fontInline))
  check(afterInjected.computedPrimary === '#123456', '合法的那一项照样生效', afterInjected.computedPrimary)

  // 内置两套删不到
  const deleteBuiltin = await page("window.myave.deleteCustomTheme('mygo')")
  check(deleteBuiltin && deleteBuiltin.ok === false, '拿 mygo 当方案 id 去删会被拒绝（内置主题删不掉）', deleteBuiltin && deleteBuiltin.error)

  // 删掉**正在用**的那套 → 颜色还原、选择落地
  const activeId = injected2.state.activeId
  const removed = await page(`window.myave.deleteCustomTheme(${JSON.stringify(activeId)})`)
  check(removed && removed.ok === true, '删得掉自定义方案', removed && removed.error)
  check(removed.state.activeId === null, '删的是正在用的那套 → 选择跟着落地', JSON.stringify(removed.state.activeId))
  // 同样：上面是绕过界面调的 API，刷新一次再看页面上的效果
  await page('location.reload()')
  await delay(2500)
  await page("location.hash = '#/theme'")
  await delay(1200)
  const afterDelete = await state()
  check(afterDelete.inlinePrimary === '', '删完之后行内自定义颜色被撤掉（还原成内置主题）', JSON.stringify(afterDelete.inlinePrimary))
  check(afterDelete.list.length === 1, '列表里只剩另一套', String(afterDelete.list.length))

  const failed = checks.filter((c) => !c.ok)
  console.log(`---- 自定义主题：${checks.length - failed.length}/${checks.length} 项通过${failed.length ? '，失败：' + failed.map((c) => c.label).join('；') : ''} ----`)
  app.exit(failed.length ? 1 : 0)
}

function mainWindow() {
  const { BrowserWindow } = require('electron')
  return new Promise((resolve, reject) => {
    const pick = () => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.getTitle() !== 'MyAvePet')
    const found = pick()
    if (found) {
      resolve(found)
      return
    }
    const timer = setTimeout(() => reject(new Error('等主窗口超时')), 30000)
    const onCreated = () => {
      const w = pick()
      if (w) {
        clearTimeout(timer)
        resolve(w)
      }
    }
    require('electron').app.on('browser-window-created', onCreated)
  })
}

if (inElectron() && process.env.MYAVE_CUSTOM_PROBE_CHILD === '1') {
  const rootArg = process.argv.find((a) => a.startsWith('--root='))
  const root = rootArg ? rootArg.slice('--root='.length) : ''
  if (!root) {
    console.error('用法：electron <cli.js> scripts/custom-theme-probe.cjs --root=<临时目录>')
    process.exit(2)
  }
  probe(root).catch((err) => {
    console.error('FAIL 自定义主题探针抛错：' + (err && err.stack ? err.stack : String(err)))
    try {
      require('electron').app.exit(1)
    } catch {
      process.exit(1)
    }
  })
} else {
  drive()
}
