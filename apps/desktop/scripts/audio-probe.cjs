/**
 * 背景音乐 · 真机端到端探针（P2-T07 · 验收证据）
 *
 * 单元自检（`npm test` 里的 audio/*.test.ts）跑的是纯逻辑：假 db、直接调运行时。
 * 下面这些只有在真 electron 里才验得了，所以单独一个探针：
 *   1. **曲子真的放得出来**：点"播放"之后 <audio> 不暂停、currentTime 真的在往前走
 *      （这是"三格式可播"里最硬的一条证据 —— 主进程能取到字节 ≠ 浏览器能播）；
 *   2. **协议真的通、穿越真的被拒**：`myave-audio://track/<标识>` 200 + 真字节 + 正确 content-type；
 *      `..%2F..%2Fdb%2Fmyave.db` 只能拿到 404；
 *   3. **三个控件真的生效**：音量条 → element.volume、静音 → element.muted、循环 → element.loop，
 *      并且都写进了库（重启后还在）；
 *   4. **坏文件有提示且不阻断**：导入一个"名字像音频、内容是文本"的文件 → 界面上出现错误文案，
 *      而这一页继续能用（后面还能正常选曲、播放）；
 *   5. **重启保持**：换一个进程再打开，上次选的曲子 + 音量/静音/循环都还在。
 *
 * 跑法（普通 node 当驱动，脚本自己找 electron）：
 *   cd <工作区>\apps\desktop
 *   npm run build
 *   & '<盘符>:\toolchain\node\node.exe' scripts\audio-probe.cjs
 *   （或 npm run probe:audio）
 *
 * 隔离承诺：库、userData、内置音乐目录、导入目录**全落在临时目录**里，跑完删掉；
 * 一个字节都不写主人的 assets/audio，也不碰主人的真库。
 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawnSync } = require('node:child_process')

const DESKTOP = path.resolve(__dirname, '..')
const OUT_MAIN = path.join(DESKTOP, 'out', 'main', 'index.js')
const FIXTURE_DIR = path.join(__dirname, '__fixtures__', 'audio')

/** 当前是不是跑在真 electron 里（不是就说明是驱动进程）。 */
function inElectron() {
  try {
    const electron = require('electron')
    return typeof electron === 'object' && electron !== null && typeof electron.app === 'object'
  } catch {
    return false
  }
}

/** 三份测试音频（生成脚本见同目录 make-fixtures.py，重造一次即可）。 */
function fixtures() {
  return {
    wav: path.join(FIXTURE_DIR, 'tone-1s.wav'),
    mp3: path.join(FIXTURE_DIR, 'silence.mp3'),
    flac: path.join(FIXTURE_DIR, 'silence.flac'),
    /** 名字像音频、内容是文本 —— 用来验"坏文件有提示且不阻断" */
    bogus: path.join(FIXTURE_DIR, 'broken.mp3')
  }
}

/** 准备临时目录：内置位只放 mygo 一首（mujica 故意空着 = "曲子还没到位"）。 */
function prepare(root) {
  const files = fixtures()
  const builtinDir = path.join(root, 'builtin')
  const userData = path.join(root, 'userData')
  fs.mkdirSync(builtinDir, { recursive: true })
  fs.mkdirSync(userData, { recursive: true })
  fs.copyFileSync(files.wav, path.join(builtinDir, 'theme-mygo.wav'))
  return { files, builtinDir, userData }
}

// ---------------------------------------------------------------------------
// 驱动：普通 node 进程，依次起两个 electron 阶段
// ---------------------------------------------------------------------------
function drive() {
  const electronPath = require('electron') // 普通 node 下这就是 electron 可执行文件路径
  if (typeof electronPath !== 'string') {
    console.error('FAIL 拿不到 electron 可执行文件路径（是不是误在 electron 里跑了驱动？）')
    process.exit(2)
  }
  if (!fs.existsSync(OUT_MAIN)) {
    console.error('FAIL 找不到构建产物 ' + OUT_MAIN + '，先跑 npm run build')
    process.exit(2)
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'myave-audio-probe-'))
  try {
    // 坏文件：内容是纯文本，后缀写成 .mp3（主进程必须当场拒掉）
    fs.writeFileSync(fixtures().bogus, '这不是音频，只是一段文字。\n')
    prepare(root)

    for (const phase of ['1', '2']) {
      const env = { ...process.env }
      delete env.ELECTRON_RUN_AS_NODE
      delete env.MYAVE_SMOKE
      delete env.MYAVE_AUDIO_IMPORT_FILE
      env.MYAVE_AUDIO_PROBE_CHILD = '1'

      const result = spawnSync(electronPath, [__filename, '--phase=' + phase, root], {
        stdio: 'inherit',
        env,
        timeout: 180000
      })
      if (result.status !== 0) {
        console.error(`FAIL 阶段 ${phase} 没通过（exit=${String(result.status)}）`)
        process.exit(1)
      }
    }
    console.log('AUDIO_PROBE_OK 播放真的出声(进度在走) / 协议取字节 / 穿越 404 / 三格式导入 / 三个控件生效 / 坏文件有提示不阻断 / 重启保持 —— 全部通过')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// 阶段：真 electron（真 main → 真 preload → 真渲染层）
// ---------------------------------------------------------------------------
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function phase(name, root) {
  const electron = require('electron')
  const { app, BrowserWindow } = electron
  if (!app || typeof app.whenReady !== 'function') {
    console.error('FAIL 必须在真 electron 里跑（ELECTRON_RUN_AS_NODE 要删掉）')
    process.exit(2)
  }

  const { files, builtinDir, userData } = prepare(root)
  app.setPath('userData', userData)
  process.env.MYAVE_DB = path.join(root, 'myave.db')
  process.env.MYAVE_AUDIO_BUILTIN_DIR = builtinDir
  delete process.env.MYAVE_AUDIO_IMPORT_FILE

  // 【顺序不能动】必须在 app ready 之前 require 真 main（它在模块加载时就注册协议特权）
  require(OUT_MAIN)
  await app.whenReady()

  const win = await mainWindow()
  await win.webContents.executeJavaScript("location.hash = '#/theme'", true)
  await delay(1200)

  const page = (expr) => win.webContents.executeJavaScript(expr, true)

  const checks = []
  const check = (cond, label, extra) => {
    checks.push({ ok: !!cond, label })
    const tail = extra === undefined || extra === null ? '' : '   -> ' + String(extra)
    console.log((cond ? '  ok   ' : '  FAIL ') + label + tail)
  }

  const shotDir = (process.env.MYAVE_AUDIO_PROBE_SHOTS || '').trim()
  async function capture(file) {
    if (shotDir === '') return
    fs.mkdirSync(shotDir, { recursive: true })
    const image = await win.webContents.capturePage()
    fs.writeFileSync(path.join(shotDir, file), image.toPNG())
    console.log('  SHOT ' + file)
  }
  async function scrollTo(selector) {
    await page(`(function () { var el = document.querySelector(${JSON.stringify(selector)}); if (el) el.scrollIntoView({ block: 'center' }); return !!el; })()`)
    await delay(250)
  }

  /** 播放器元素的真实状态（这是"能不能播"的权威来源） */
  const player = () =>
    page(`(function () {
      var el = document.querySelector('[data-audio-element]');
      var clock = document.querySelector('[data-audio-clock]');
      var err = document.querySelector('[data-audio-error]');
      var line = document.querySelector('[data-audio-line]');
      return {
        exists: !!el,
        src: el ? (el.currentSrc || el.getAttribute('src') || '') : '',
        paused: el ? el.paused : null,
        currentTime: el ? Number(el.currentTime.toFixed(3)) : null,
        duration: el && Number.isFinite(el.duration) ? Number(el.duration.toFixed(3)) : 0,
        volume: el ? Number(el.volume.toFixed(3)) : null,
        muted: el ? el.muted : null,
        loop: el ? el.loop : null,
        errorCode: el && el.error ? el.error.code : 0,
        clock: clock ? clock.textContent.trim() : '',
        errorText: err ? err.textContent.trim() : '',
        lineText: line ? line.textContent.trim() : ''
      };
    })()`)

  const api = (expr) => page(`window.myave.${expr}`)
  const clickBy = (selector, ref) =>
    page(`(function () {
      var list = document.querySelectorAll(${JSON.stringify(selector)});
      var want = ${ref === undefined ? 'null' : JSON.stringify(ref)};
      for (var i = 0; i < list.length; i++) {
        var el = list[i];
        if (want === null) { el.click(); return true; }
        var item = el.closest('[data-audio-item]');
        if (item && item.dataset.audioRef === want) { el.click(); return true; }
      }
      return false;
    })()`)

  const domList = () =>
    page(`(function () {
      var out = [];
      var items = document.querySelectorAll('[data-audio-item]');
      for (var i = 0; i < items.length; i++) {
        var label = items[i].querySelector('[data-audio-item-label]');
        out.push({
          ref: items[i].dataset.audioRef,
          label: label ? label.textContent : '',
          on: items[i].className.indexOf('bg-item--on') >= 0
        });
      }
      return out;
    })()`)

  const { net } = electron
  async function netFetch(url) {
    try {
      const res = await net.fetch(url)
      const buf = Buffer.from(await res.arrayBuffer())
      return { status: res.status, bytes: buf.length, type: res.headers.get('content-type') || '' }
    } catch (err) {
      return { status: 0, bytes: 0, type: '', error: String((err && err.message) || err) }
    }
  }

  /** 点播放并等一会儿，返回播放器状态（"真的在放"= 不暂停且进度 > 0） */
  async function playAndObserve(ms = 800) {
    await clickBy('[data-audio-toggle]')
    await delay(ms)
    return player()
  }

  /**
   * 确保处于"正在播放"再观察 —— **不能盲点 toggle**：
   * 导入一首曲子之后 useAudio 会自动开始播（主人的意图就是"导入即听"），
   * 这时再点一下 toggle 反而把它暂停了，观察到的就是 paused=true
   * （第一版探针就是这么误判了三种格式"不能播"）。
   */
  async function ensurePlaying(ms = 900) {
    const before = await player()
    if (before.paused) await clickBy('[data-audio-toggle]')
    await delay(ms)
    return player()
  }

  /** 确保暂停（同样不盲点） */
  async function ensurePaused() {
    const before = await player()
    if (!before.paused) await clickBy('[data-audio-toggle]')
    await delay(200)
    return player()
  }

  // ======================= 阶段 1 =======================
  if (name === '1') {
    console.log('---- 阶段 1：清单 / 协议 / 播放 / 三格式导入 / 三个控件 / 坏文件 ----')

    const list = await api('listAudio()')
    check(list && list.ok === true, '渲染层能通过 IPC 读到音乐清单', list && list.error)
    const state = list.state
    const refs = state.slots.map((s) => s.ref)
    check(refs[0] === 'builtin:mygo' && refs[1] === 'builtin:mujica', '两套内置音乐位恒在清单最前', refs.join(', '))
    const mygo = state.slots.find((s) => s.ref === 'builtin:mygo')
    const mujica = state.slots.find((s) => s.ref === 'builtin:mujica')
    check(
      mygo && mygo.available === true && mygo.format === 'wav' && mygo.bytes > 0,
      '内置 mygo 有曲子、格式取自文件内容',
      JSON.stringify({ available: mygo && mygo.available, format: mygo && mygo.format, bytes: mygo && mygo.bytes })
    )
    check(
      mujica && mujica.available === false && mujica.url === null,
      '没放曲子的内置位如实报"取不到"且不给地址（不给地址就不会去试）',
      JSON.stringify({ available: mujica && mujica.available, url: mujica && mujica.url })
    )
    check(
      state.stored === 'builtin:mygo' && state.effective === 'builtin:mygo',
      '首次启动：**主题自带的默认曲子被三合一联动选中了**（P2-T08 的启动默认；它也是写进库的一次正常选择）',
      JSON.stringify({ stored: state.stored, effective: state.effective })
    )
    check(
      state.prefs.volume === 0.6 && state.prefs.muted === false && state.prefs.loop === false,
      '首次启动的默认偏好：音量 0.6 / 不静音 / 不循环',
      JSON.stringify(state.prefs)
    )

    const initial = await player()
    check(initial.exists === true, '壳层里挂着播放器元素（切页面音乐不会断）')
    check(
      initial.paused === true && initial.src.endsWith('builtin%3Amygo'),
      '启动时元素指向主题默认那一首，但**不会自动播放**（点一下才放）',
      JSON.stringify({ src: initial.src, paused: initial.paused })
    )

    // 协议：取字节 + 穿越被拒（主进程侧 net.fetch 走同一处理器）
    const hit = await netFetch(mygo.url)
    check(hit.status === 200 && hit.bytes === mygo.bytes, '协议按标识取到真字节（200，字节数与磁盘一致）', JSON.stringify(hit))
    check(hit.type === 'audio/wav', '协议给了正确的 content-type（音频按文件类型给）', hit.type)
    const traversal = await netFetch('myave-audio://track/..%2F..%2Fdb%2Fmyave.db')
    const bare = await netFetch('myave-audio://track/theme-mygo.wav')
    const missing = await netFetch('myave-audio://track/' + encodeURIComponent('custom:' + 'a'.repeat(64) + '.mp3'))
    check(traversal.status === 404, '目录穿越地址拿到 404（不吐主人的库文件）', JSON.stringify(traversal))
    check(bare.status === 404, '裸文件名不是标识，同样 404', JSON.stringify(bare))
    check(missing.status === 404, '不存在的曲子也是 404', JSON.stringify(missing))

    // 选内置曲（点界面上的"用它"）
    const clicked = await clickBy('[data-audio-use]', 'builtin:mygo')
    check(clicked === true, '界面上点得到内置 mygo 的"用它"')
    await delay(600)
    const afterSelect = await api('listAudio()')
    check(afterSelect.state.effective === 'builtin:mygo', '点完之后生效值就是内置 mygo', afterSelect.state.effective)
    const loaded = await player()
    check(loaded.src.endsWith('builtin%3Amygo'), '播放器元素拿到了协议地址', loaded.src)
    check(loaded.duration > 0.5 && loaded.duration < 2, '浏览器真把这首解码出来了（时长 ≈1 秒，来自文件本身）', String(loaded.duration))
    check(/0:0\d \/ 0:0\d/.test(loaded.clock), '界面上显示出了播放进度', loaded.clock)

    // 播放：这一条是"三格式可播"的核心证据
    const playing = await playAndObserve(900)
    check(playing.paused === false, '点"播放"之后元素真的处于播放态', JSON.stringify({ paused: playing.paused, errorCode: playing.errorCode }))
    check(playing.currentTime > 0.2, '播放进度真的在往前走（currenTime > 0.2s）', String(playing.currentTime))
    check(playing.errorText === '', '没有报错文案', playing.errorText)

    // 暂停：进度要停住
    await clickBy('[data-audio-toggle]')
    await delay(150)
    const paused1 = await player()
    await delay(400)
    const paused2 = await player()
    check(paused1.paused === true, '再点一下就是暂停')
    check(Math.abs(paused2.currentTime - paused1.currentTime) < 0.05, '暂停之后进度不再走', `${paused1.currentTime} → ${paused2.currentTime}`)

    // 三个控件：音量 / 静音 / 循环
    await page(`(function () {
      var el = document.querySelector('[data-audio-volume]');
      el.value = '20';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`)
    await delay(400)
    const afterVolume = await player()
    const volumeState = await api('listAudio()')
    check(Math.abs(afterVolume.volume - 0.2) < 0.01, '拖音量条 → 元素音量真的变成 0.2', String(afterVolume.volume))
    check(Math.abs(volumeState.state.prefs.volume - 0.2) < 0.01, '音量写进了库（重启后还在）', String(volumeState.state.prefs.volume))

    await clickBy('[data-audio-mute]')
    await delay(300)
    const afterMute = await player()
    check(afterMute.muted === true, '点"静音" → 元素静音', JSON.stringify({ muted: afterMute.muted }))
    await clickBy('[data-audio-mute]')
    await delay(300)
    check((await player()).muted === false, '再点一下取消静音')

    await clickBy('[data-audio-loop]')
    await delay(300)
    const afterLoop = await player()
    const loopState = await api('listAudio()')
    check(afterLoop.loop === true, '点"循环" → 元素开启循环')
    check(loopState.state.prefs.loop === true, '循环开关也写进了库')

    // 三格式导入：每次用 MYAVE_AUDIO_IMPORT_FILE 顶替系统对话框，然后点界面的按钮。
    // 注意：显示名是**真实文件名**（主进程用 basename，界面上让主人认得出是哪首），
    // 所以这里的期望值要跟夹具文件的文件名一致，别自己编一个。
    const formats = [
      { key: 'mp3', file: files.mp3, label: path.basename(files.mp3), ext: 'mp3', format: 'mp3' },
      { key: 'flac', file: files.flac, label: path.basename(files.flac), ext: 'flac', format: 'flac' },
      { key: 'wav', file: files.wav, label: path.basename(files.wav), ext: 'wav', format: 'wav' }
    ]
    const imported = {}
    const playable = {}
    for (const item of formats) {
      process.env.MYAVE_AUDIO_IMPORT_FILE = item.file
      const hitButton = await clickBy('[data-audio-import]')
      check(hitButton === true, `界面上点得到"添加本地音乐"（${item.ext}）`)
      await delay(700)
      const res = await api('listAudio()')
      const slot = res.state.slots.find((s) => s.kind === 'custom' && s.label === item.label)
      imported[item.key] = slot && slot.ref
      check(Boolean(slot), `导入 ${item.ext} 之后清单里多了这一首`, res && res.error)
      check(slot && new RegExp('^custom:[0-9a-f]{64}\\.' + item.ext + '$').test(slot.ref), `${item.ext} 的落盘名是内容哈希`, slot && slot.ref)
      check(slot && slot.format === item.format, `${item.ext} 的格式从内容认出来了`, slot && slot.format)
      const dom = await domList()
      check(dom.some((it) => it.ref === imported[item.key] && it.label === item.label), `界面上显示主人原来的文件名（${item.label}）`)

      // 导入后会自动选中并开始播：这里只观察"进度有没有在走"
      const observed = await ensurePlaying(900)
      playable[item.key] = observed.paused === false && observed.currentTime > 0.1
      check(
        playable[item.key],
        `导入的 ${item.ext} 真的能播（进度在走）`,
        JSON.stringify({ paused: observed.paused, currentTime: observed.currentTime, duration: observed.duration, errorCode: observed.errorCode, errorText: observed.errorText })
      )
      await ensurePaused() // 免得几首同时在放
    }

    // 去重
    process.env.MYAVE_AUDIO_IMPORT_FILE = files.mp3
    await clickBy('[data-audio-import]')
    await delay(700)
    const again = await api('listAudio()')
    check(again.state.effective === imported.mp3, '同一首再导入一次 = 同一个标识（内容寻址去重）', again.state.effective)
    check(again.state.slots.filter((s) => s.kind === 'custom').length === 3, '去重后仍然只有 3 首导入曲', String(again.state.slots.filter((s) => s.kind === 'custom').length))
    await scrollTo('[data-audio-player]')
    await capture('audio-01-player.png')

    // 删除
    await clickBy('[data-audio-remove]', imported.mp3)
    await delay(500)
    const afterRemove = await api('listAudio()')
    check(afterRemove.state.slots.some((s) => s.ref === imported.mp3) === false, '删掉之后那首就不在清单里了')

    // 坏文件：给出提示 + 且不阻断
    process.env.MYAVE_AUDIO_IMPORT_FILE = files.bogus
    await clickBy('[data-audio-import]')
    await delay(700)
    const badState = await api('listAudio()')
    check(badState.ok === true, '坏文件之后接口仍然正常（这一页没被拖下水）', badState.error)
    const badPlayer = await player()
    check(/内容不是有效的 mp3 \/ wav \/ flac/.test(badPlayer.errorText), '界面上给出了"文件内容不是音频"的提示', badPlayer.errorText)
    check(badState.state.slots.filter((s) => s.kind === 'custom').length === 2, '坏文件没有被记进清单（3 首导入 → 删 1 首 → 仍是 2 首）', String(badState.state.slots.filter((s) => s.kind === 'custom').length))

    // 提示出现之后页面照常可用：再选一首、再播一次
    await clickBy('[data-audio-use]', imported.wav)
    await delay(500)
    const recovered = await ensurePlaying(800)
    check(recovered.paused === false && recovered.currentTime > 0.1, '坏文件提示之后这一页照常能选曲、能播放（不阻断）', JSON.stringify({ currentTime: recovered.currentTime }))
    await ensurePaused()
    await capture('audio-02-after-bad-file.png')

    // 留给阶段 2：选中 flac 那首 + 把音量调到 0.35、静音开、循环开
    const picked = await clickBy('[data-audio-use]', imported.flac)
    check(picked === true, '能点中刚导入的 flac 那首', String(imported.flac))
    await delay(500)
    await ensurePaused()
    await page(`(function () {
      var el = document.querySelector('[data-audio-volume]');
      el.value = '35';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`)
    await delay(300)
    await clickBy('[data-audio-mute]')
    await delay(200)
    const final = await api('listAudio()')
    check(
      final.state.effective === imported.flac && Math.abs(final.state.prefs.volume - 0.35) < 0.01 && final.state.prefs.muted === true && final.state.prefs.loop === true,
      '把"选中的曲子 + 音量 0.35 + 静音 + 循环"留给阶段 2 验重启',
      JSON.stringify({ effective: final.state.effective, prefs: final.state.prefs })
    )
    fs.writeFileSync(path.join(root, 'phase1-expect.json'), JSON.stringify({ effective: imported.flac, volume: 0.35 }))
  }

  // ======================= 阶段 2 =======================
  if (name === '2') {
    console.log('---- 阶段 2：换一个进程再打开（重启保持 + 仍然能播）----')
    const expect = JSON.parse(fs.readFileSync(path.join(root, 'phase1-expect.json'), 'utf8'))

    const list = await api('listAudio()')
    check(list && list.ok === true, '新进程里也能读到音乐清单', list && list.error)
    const state = list.state
    check(state.stored === expect.effective, '库里存的还是阶段 1 最后选的那首（重启保持）', `${state.stored}`)
    check(state.effective === expect.effective, '生效值也是它（没被回落掉）', state.effective)
    check(Math.abs(state.prefs.volume - expect.volume) < 0.01, '音量保持 0.35', String(state.prefs.volume))
    check(state.prefs.muted === true, '静音状态保持')
    check(state.prefs.loop === true, '循环状态保持')
    check(
      state.slots.find((s) => s.ref === 'builtin:mygo')?.available === true &&
        state.slots.find((s) => s.ref === 'builtin:mujica')?.available === false,
      '内置两位的状态同样保持（mygo 有曲 / mujica 仍空着）'
    )
    const slot = state.slots.find((s) => s.ref === expect.effective)
    check(slot && slot.format === 'flac', '导入的那首 flac 还在，格式仍然认得出来', slot && slot.format)
    check(/^导入的曲子（[0-9a-f]{8}）$/.test(String(slot && slot.label)), '重启后显示名回落到哈希代号（原始文件名不落盘）', slot && slot.label)

    const initial = await player()
    check(initial.src.endsWith(encodeURIComponent(expect.effective)), '播放器元素直接指向上次那首（不用主人再选一次）', initial.src)
    check(initial.paused === true, '重启后不会自己开始放音乐（点一下才放）', JSON.stringify({ paused: initial.paused }))
    check(Math.abs(initial.volume - 0.35) < 0.01 && initial.muted === true && initial.loop === true, '元素上的音量/静音/循环也按库里的值恢复', JSON.stringify({ volume: initial.volume, muted: initial.muted, loop: initial.loop }))

    // 静音开着也能验"播放"：看进度而不是看声音
    const playing = await playAndObserve(900)
    check(playing.paused === false && playing.currentTime > 0.1, '重启之后点播放仍然能放（进度在走）', JSON.stringify({ currentTime: playing.currentTime, errorCode: playing.errorCode }))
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
if (inElectron() && process.env.MYAVE_AUDIO_PROBE_CHILD === '1') {
  const phaseArg = process.argv.find((a) => a.startsWith('--phase='))
  const phaseName = phaseArg ? phaseArg.slice('--phase='.length) : ''
  const root = process.argv[process.argv.indexOf(phaseArg) + 1]
  if (!phaseName || !root) {
    console.error('用法：electron <cli.js> scripts/audio-probe.cjs --phase=<1|2> <临时目录>')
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
