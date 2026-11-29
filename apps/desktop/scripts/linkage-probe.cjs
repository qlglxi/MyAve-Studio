/**
 * 三合一联动 · 真机端到端探针（P2-T08 · 验收证据）
 *
 * 单元自检（`npm test` 里的 theme/__tests__/linkage.test.ts）用的是注入的假依赖；
 * 下面这些只有真机才验得了，所以单独一个探针：
 *   1. **默认联动真的发生**：切主题 → 背景图与音乐跟着换成那一套的位（配色本来就跟着换）；
 *   2. **解耦项不被覆盖**：点"固定住"之后切主题，那一项一动不动；
 *   3. **可恢复联动**：点"恢复跟随主题"**立刻**套用当前主题那一套（不用等下次切主题）；
 *   4. **手动挑选即解耦**：主人自己点"用它"之后，那一项自动变成"固定"，切主题不再改它；
 *   5. **切换不打断进行中任务**：音乐正在放的时候切主题，曲子换了但**没停**（不是暂停再播）；
 *   6. **素材没到位时不硬套**：把那一套的背景图删掉，切主题时不会去套一个取不到的位；
 *   7. **重启保持**：换一个进程再打开，两个联动开关还是上次那样。
 *
 * 跑法（普通 node 当驱动，脚本自己找 electron）：
 *   cd <工作区>\apps\desktop
 *   npm run build
 *   & '<盘符>:\toolchain\node\node.exe' scripts/linkage-probe.cjs
 *   （或 npm run probe:linkage）
 *
 * 隔离承诺：库、userData、内置图目录、内置音乐目录、导入目录**全落在临时目录**里，跑完删掉；
 * 一张图 / 一个音频字节都不写主人的 assets/。
 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawnSync } = require('node:child_process')
const IMAGE_FIXTURES = require('./backgrounds-probe-fixtures.cjs')

const DESKTOP = path.resolve(__dirname, '..')
const OUT_MAIN = path.join(DESKTOP, 'out', 'main', 'index.js')
const AUDIO_DIR = path.join(__dirname, '__fixtures__', 'audio')

/** 当前是不是跑在真 electron 里（不是就说明是驱动进程）。 */
function inElectron() {
  try {
    const electron = require('electron')
    return typeof electron === 'object' && electron !== null && typeof electron.app === 'object'
  } catch {
    return false
  }
}

/**
 * 准备临时目录：**两套内置位都要有素材**，否则联动没法"跟着换"（现在仓库里背景图位是空的，
 * 游戏/音乐那边则是静音占位 wav）。
 */
function prepare(root) {
  const bgDir = path.join(root, 'assets-theme')
  const audioDir = path.join(root, 'assets-audio')
  const userData = path.join(root, 'userData')
  fs.mkdirSync(bgDir, { recursive: true })
  fs.mkdirSync(audioDir, { recursive: true })
  fs.mkdirSync(userData, { recursive: true })

  const png = Buffer.from(IMAGE_FIXTURES.png, 'base64')
  fs.writeFileSync(path.join(bgDir, 'bg-mygo.png'), png)
  fs.writeFileSync(path.join(bgDir, 'bg-mujica.png'), png)
  fs.copyFileSync(path.join(AUDIO_DIR, 'tone-1s.wav'), path.join(audioDir, 'theme-mygo.wav'))
  fs.copyFileSync(path.join(AUDIO_DIR, 'tone-1s.wav'), path.join(audioDir, 'theme-mujica.wav'))

  return { bgDir, audioDir, userData }
}

// ---------------------------------------------------------------------------
// 驱动：普通 node 进程，依次起两个 electron 阶段
// ---------------------------------------------------------------------------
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

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'myave-linkage-probe-'))
  try {
    prepare(root)
    for (const phase of ['1', '2']) {
      const env = { ...process.env }
      delete env.ELECTRON_RUN_AS_NODE
      delete env.MYAVE_SMOKE
      env.MYAVE_LINKAGE_PROBE_CHILD = '1'
      const result = spawnSync(electronPath, [__filename, '--phase=' + phase, root], { stdio: 'inherit', env, timeout: 180000 })
      if (result.status !== 0) {
        console.error(`FAIL 阶段 ${phase} 没通过（exit=${String(result.status)}）`)
        process.exit(1)
      }
    }
    console.log('LINKAGE_PROBE_OK 启动默认 / 切主题同步 / 解耦不被覆盖 / 恢复联动立刻生效 / 手动挑选即解耦 / 切主题不打断播放 / 缺素材不硬套 / 重启保持 —— 全部通过')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function phase(name, root) {
  const electron = require('electron')
  const { app, BrowserWindow } = electron
  if (!app || typeof app.whenReady !== 'function') {
    console.error('FAIL 必须在真 electron 里跑（ELECTRON_RUN_AS_NODE 要删掉）')
    process.exit(2)
  }

  const { bgDir, audioDir, userData } = prepare(root)
  app.setPath('userData', userData)
  process.env.MYAVE_DB = path.join(root, 'myave.db')
  process.env.MYAVE_BG_BUILTIN_DIR = bgDir
  process.env.MYAVE_AUDIO_BUILTIN_DIR = audioDir

  // 顺序不能动：真 main 在模块加载时就注册协议特权，必须早于 app ready
  require(OUT_MAIN)
  await app.whenReady()

  const win = await mainWindow()
  await win.webContents.executeJavaScript("location.hash = '#/theme'", true)
  await delay(1500)

  const page = (expr) => win.webContents.executeJavaScript(expr, true)
  const checks = []
  const check = (cond, label, extra) => {
    checks.push({ ok: !!cond, label })
    const tail = extra === undefined || extra === null ? '' : '   -> ' + String(extra)
    console.log((cond ? '  ok   ' : '  FAIL ') + label + tail)
  }

  const state = () =>
    page(`(async function () {
      var bg = await window.myave.listBackgrounds();
      var au = await window.myave.listAudio();
      var lk = await window.myave.getThemeLinkage();
      var th = await window.myave.getTheme();
      var el = document.querySelector('[data-audio-element]');
      return {
        theme: th.ok ? th.theme : null,
        background: bg.ok ? bg.state.effective : 'ERR',
        /** 库里存的那个值（原样）：验"启动默认不会覆盖主人的固定选择"要看它 */
        storedBackground: bg.ok ? bg.state.stored : null,
        audio: au.ok ? au.state.effective : 'ERR',
        storedAudio: au.ok ? au.state.stored : null,
        linkage: lk.ok ? lk.linkage : null,
        playing: el ? !el.paused : null,
        audioSrc: el ? (el.currentSrc || el.getAttribute('src') || '') : '',
        line: (document.querySelector('[data-linkage-line]') || {}).textContent || ''
      };
    })()`)

  const clickTheme = (theme) =>
    page(`(function () {
      var list = document.querySelectorAll('[data-theme-btn]');
      for (var i = 0; i < list.length; i++) {
        if (list[i].textContent.indexOf(${theme === 'mygo' ? "'MyGO'" : "'Ave Mujica'"}) >= 0) { list[i].click(); return true; }
      }
      return false;
    })()`)

  const clickLinkage = (item) =>
    page(`(function () {
      var el = document.querySelector('[data-linkage-toggle="' + ${JSON.stringify(item)} + '"]');
      if (!el) return false;
      el.click();
      return true;
    })()`)

  const clickAudioUse = (needle) =>
    page(`(function () {
      var items = document.querySelectorAll('[data-audio-item]');
      for (var i = 0; i < items.length; i++) {
        if (items[i].dataset.audioRef.indexOf(${JSON.stringify(needle)}) >= 0) {
          var btn = items[i].querySelector('[data-audio-use]');
          if (btn) { btn.click(); return true; }
        }
      }
      return false;
    })()`)

  const clickBgUse = (needle) =>
    page(`(function () {
      var items = document.querySelectorAll('[data-bg-item]');
      for (var i = 0; i < items.length; i++) {
        if (items[i].dataset.bgRef.indexOf(${JSON.stringify(needle)}) >= 0) {
          var btn = items[i].querySelector('[data-bg-use]');
          if (btn) { btn.click(); return true; }
        }
      }
      return false;
    })()`)

  if (name === '1') {
    console.log('---- 阶段 1：启动默认 / 切主题同步 / 解耦 / 恢复 / 手动挑选 / 不打断播放 ----')

    const start = await state()
    check(start.theme === 'mygo', '初始主题是 mygo（默认）', String(start.theme))
    check(
      start.background === 'builtin:mygo' && start.audio === 'builtin:mygo',
      '启动时主题自带的背景图与音乐被填上了（从来没选过 + 跟随主题）',
      JSON.stringify({ background: start.background, audio: start.audio })
    )
    check(start.linkage && start.linkage.background === true && start.linkage.audio === true, '两个联动开关默认都是"跟随主题"', JSON.stringify(start.linkage))
    check(/跟随主题/.test(start.line), '界面上写出了联动状态', start.line)

    // 让音乐先放起来，再切主题 —— 验"切换不打断进行中任务"。
    // **必须先开循环**：夹具只有 1 秒，不开循环的话 1.5 秒后它是"自然放完了"，
    // 会被误判成"切主题把音乐切停了"（第一版探针就是这么冤枉了自己）。
    const loopOn = await page(`(function () {
      var el = document.querySelector('[data-audio-loop]');
      if (!el) return null;
      if (el.getAttribute('aria-pressed') !== 'true') el.click();
      return el.getAttribute('aria-pressed');
    })()`)
    await delay(500)
    check(loopOn !== null, '界面上有循环开关')
    const beforePlay = await page(`(async function () {
      var el = document.querySelector('[data-audio-element]');
      if (el.paused) document.querySelector('[data-audio-toggle]').click();
      await new Promise(function (r) { setTimeout(r, 800) });
      return { playing: !el.paused, t: el.currentTime, loop: el.loop };
    })()`)
    check(
      beforePlay.playing === true && beforePlay.t > 0.1 && beforePlay.loop === true,
      '先把音乐放起来并开着循环（切主题前的基线）',
      JSON.stringify(beforePlay)
    )

    const switched = await clickTheme('mujica')
    check(switched === true, '界面上点得到 Ave Mujica 那个主题按钮')
    await delay(1500)
    const afterSwitch = await state()
    check(afterSwitch.theme === 'mujica', '主题切成 mujica 了', String(afterSwitch.theme))
    check(afterSwitch.background === 'builtin:mujica', '背景图跟着换成了 mujica 那一套（三合一联动的背景图那一项）', String(afterSwitch.background))
    check(afterSwitch.audio === 'builtin:mujica', '音乐也跟着换成了 mujica 那一首', String(afterSwitch.audio))
    check(
      afterSwitch.playing === true && /mujica/.test(afterSwitch.audioSrc),
      '换曲过程中音乐**没有被打断**：元素仍处于播放态，而且已经指向新那一首',
      JSON.stringify({ playing: afterSwitch.playing, src: afterSwitch.audioSrc })
    )

    // 解耦：固定住背景图，再切主题
    const pinnedClick = await clickLinkage('background')
    check(pinnedClick === true, '界面上点得到背景图的"固定住"')
    await delay(600)
    const afterPin = await state()
    check(afterPin.linkage.background === false, '背景图的联动开关变成了"已固定"', JSON.stringify(afterPin.linkage))

    await clickTheme('mygo')
    await delay(1500)
    const afterSecondSwitch = await state()
    check(afterSecondSwitch.theme === 'mygo', '主题切回 mygo')
    check(afterSecondSwitch.background === 'builtin:mujica', '**固定住的背景图没被覆盖**（还是 mujica 那张）', String(afterSecondSwitch.background))
    check(afterSecondSwitch.audio === 'builtin:mygo', '音乐照旧跟着换成 mygo 那一首（它没被固定）', String(afterSecondSwitch.audio))

    // 恢复联动：应当**立刻**套用当前主题（mygo）那一套
    const resumeClick = await clickLinkage('background')
    check(resumeClick === true, '界面上点得到"恢复跟随主题"')
    await delay(700)
    const afterResume = await state()
    check(afterResume.linkage.background === true, '开关恢复成"跟随主题"')
    check(afterResume.background === 'builtin:mygo', '恢复联动**立刻**套用了当前主题（mygo）那一套，不用等下次切主题', String(afterResume.background))

    // 手动挑选即解耦：主人自己去点"用它"
    const manual = await clickBgUse('builtin:mujica')
    check(manual === true, '界面上点得到 mujica 那一条的"用它"')
    await delay(600)
    const afterManual = await state()
    check(afterManual.background === 'builtin:mujica', '手动选中的图生效了', String(afterManual.background))
    check(afterManual.linkage.background === false, '**手动挑选之后自动变成"固定住"**（以后切主题不再改它）', JSON.stringify(afterManual.linkage))

    await clickTheme('mujica')
    await delay(1200)
    const afterManualSwitch = await state()
    check(afterManualSwitch.background === 'builtin:mujica', '再切主题也不会动主人手动挑的那张')

    // 素材没到位时不硬套：把 mygo 那套的背景图删掉，然后切到 mygo
    // —— 联动**不应该**去套一个取不到的位，主人现在这张要保住。
    fs.rmSync(path.join(bgDir, 'bg-mygo.png'))
    await clickTheme('mygo')
    await delay(1500)
    const afterMissing = await state()
    check(
      afterMissing.theme === 'mygo' && afterMissing.background === 'builtin:mujica',
      '主题那一套的图文件不在时：不硬套取不到的位（保持主人现在这张，也不报错）',
      JSON.stringify({ theme: afterMissing.theme, background: afterMissing.background, linkage: afterMissing.linkage })
    )

    // 留给阶段 2：把 mygo 那张图放回来 → 切到 mujica（联动会把背景换成 mujica）
    // → 再**手动挑回 mygo**（与当前主题不同）。这样"重启后没被启动默认值覆盖"才有意义。
    fs.copyFileSync(path.join(root, 'assets-theme', 'bg-mujica.png'), path.join(bgDir, 'bg-mygo.png'))
    await clickTheme('mujica')
    await delay(1500)
    const pickMygo = await clickBgUse('builtin:mygo')
    check(pickMygo === true, '手动挑一张与主题不同的背景图（主题 mujica、图 mygo）')
    await delay(700)
    const leave = await state()
    check(
      leave.background === 'builtin:mygo' && leave.storedBackground === 'builtin:mygo' && leave.linkage.background === false,
      '留状态：背景图手动固定成 mygo（与主题 mujica 不同）、音乐跟随主题',
      JSON.stringify({ background: leave.background, stored: leave.storedBackground, linkage: leave.linkage })
    )
    fs.writeFileSync(
      path.join(root, 'phase1-expect.json'),
      JSON.stringify({ linkage: leave.linkage, storedBackground: leave.storedBackground, storedAudio: leave.storedAudio, theme: leave.theme })
    )
  }

  if (name === '2') {
    console.log('---- 阶段 2：换一个进程再打开（开关与选择都保持）----')
    const expect = JSON.parse(fs.readFileSync(path.join(root, 'phase1-expect.json'), 'utf8'))
    const now = await state()
    check(now.theme === expect.theme, '主题保持', `${now.theme} vs ${expect.theme}`)
    check(
      now.linkage.background === expect.linkage.background && now.linkage.audio === expect.linkage.audio,
      '两个联动开关都保持（背景图固定 / 音乐跟随）',
      JSON.stringify(now.linkage)
    )
    check(
      now.storedBackground === expect.storedBackground && now.background === expect.storedBackground,
      '重启后背景图还是主人手动固定的那张（**没有被主题的启动默认值覆盖**）',
      `${now.background} vs ${expect.storedBackground}（主题是 ${now.theme}）`
    )
    check(now.storedAudio === expect.storedAudio, '重启后音乐也还是上次那首', `${now.audio}`)
    check(now.line.indexOf('已固定') >= 0, '界面上如实显示"已固定"', now.line)
  }

  const failed = checks.filter((c) => !c.ok)
  console.log(
    `---- 阶段 ${name}：${checks.length - failed.length}/${checks.length} 项通过` +
      (failed.length ? '，失败：' + failed.map((c) => c.label).join('；') : '') +
      ' ----'
  )
  app.exit(failed.length ? 1 : 0)
}

/** 等主窗口（桌宠窗口的标题是 MyAvePet，要排除） */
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

// ---------------------------------------------------------------------------
if (inElectron() && process.env.MYAVE_LINKAGE_PROBE_CHILD === '1') {
  const phaseArg = process.argv.find((a) => a.startsWith('--phase='))
  const phaseName = phaseArg ? phaseArg.slice('--phase='.length) : ''
  const root = process.argv[process.argv.indexOf(phaseArg) + 1]
  if (!phaseName || !root) {
    console.error('用法：electron <cli.js> scripts/linkage-probe.cjs --phase=<1|2> <临时目录>')
    process.exit(2)
  }
  phase(phaseName, root).catch((err) => {
    console.error('FAIL 阶段 ' + phaseName + ' 抛错：' + (err && err.stack ? err.stack : String(err)))
    try {
      require('electron').app.exit(1)
    } catch {
      process.exit(1)
    }
  })
} else {
  drive()
}
