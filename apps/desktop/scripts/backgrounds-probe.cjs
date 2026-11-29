/**
 * 背景图 · 真机端到端探针（P2-T06 · 验收证据）
 *
 * 单元自检（`npm test` 里的 backgrounds/*.test.ts）跑的是**纯逻辑**：假 db、直接调运行时。
 * 下面这几件事只有在真 electron 里才能验，所以单独一个探针：
 *   1. **自定义协议真的通**：`myave-bg://image/<标识>` 能被渲染层的 fetch 取到（200 + 真字节）；
 *   2. **穿越真的被拒**：`myave-bg://image/..%2F..%2Fdb%2Fmyave.db` 只能拿到 404；
 *   3. **preload + IPC 那条链真的接上了**：渲染层调 window.myave.* 能读清单、导入、选中、删除；
 *   4. **缺图真的画占位**：内置两位现在就是空的，界面上不许出现破图或空白；
 *   5. **显示不变形**：放一张 1:66.7 的极端比例图，预览框的尺寸仍与原图比例一致（±1px 取整）；
 *   6. **重启真的保持**：同一个 userData / 同一个库，**换一个进程**再打开，上次选的那张还在。
 *
 * 为什么两个阶段要跑两个 electron 进程：第 6 条要的就是"新进程"。同一个进程里重建对象不算重启。
 * （这条经验是从密钥探针那儿来的：只有真起进程才验得出"重启后还在"。）
 *
 * 跑法（普通 node 当驱动，脚本自己找 electron）：
 *   cd <工作区>\apps\desktop
 *   npm run build                       # 探针跑的是 out/main/index.js
 *   & '<盘符>:\toolchain\node\node.exe' scripts\backgrounds-probe.cjs
 *   （或 npm run probe:backgrounds）
 *
 * 隔离承诺：库、userData、内置图目录、导入目录**全落在临时目录**里，跑完删掉；
 * 一张真图都不碰主人的 `assets/theme`，也不碰主人的真库。
 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawnSync } = require('node:child_process')
const FIXTURES = require('./backgrounds-probe-fixtures.cjs')

const DESKTOP = path.resolve(__dirname, '..')
const OUT_MAIN = path.join(DESKTOP, 'out', 'main', 'index.js')

/** 当前是不是跑在真 electron 里（不是就说明是驱动进程）。 */
function inElectron() {
  try {
    const electron = require('electron')
    return typeof electron === 'object' && electron !== null && typeof electron.app === 'object'
  } catch {
    return false
  }
}

/** 三张测试图落盘（两个阶段都调一次；同名覆盖，内容一样）。 */
function writeFixtures(root) {
  const dir = path.join(root, 'fixtures')
  fs.mkdirSync(dir, { recursive: true })
  const files = {
    png: path.join(dir, '爱音的壁纸.png'),
    jpg: path.join(dir, 'sakiko.jpg'),
    webp: path.join(dir, '极端比例.webp')
  }
  fs.writeFileSync(files.png, Buffer.from(FIXTURES.png, 'base64'))
  fs.writeFileSync(files.jpg, Buffer.from(FIXTURES.jpg, 'base64'))
  fs.writeFileSync(files.webp, Buffer.from(FIXTURES.webp, 'base64'))
  return files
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

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'myave-bg-probe-'))
  try {
    for (const phase of ['1', '2']) {
      // ELECTRON_RUN_AS_NODE 必须**真删掉**：设成空串不算未设置，子进程会退化成纯 Node
      // 再把驱动跑一遍（无限自我派生）。同款护栏见 scripts/secrets-dpapi-probe.cjs。
      const env = { ...process.env }
      delete env.ELECTRON_RUN_AS_NODE
      delete env.MYAVE_SMOKE
      env.MYAVE_BG_PROBE_CHILD = '1'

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
    console.log(
      'BACKGROUNDS_PROBE_OK 协议取字节 / 穿越拒绝 / 三格式导入 / 去重 / 删除回落 / 缺图占位 / 极端比例不变形 / 重启保持 —— 全部通过'
    )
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

  const files = writeFixtures(root)
  const userData = path.join(root, 'userData')
  const builtinDir = path.join(root, 'builtin')
  fs.mkdirSync(userData, { recursive: true })
  fs.mkdirSync(builtinDir, { recursive: true })
  // 内置两位：只放 mygo 的图，mujica 那位**故意空着** —— 一次跑同时出现"有图"和"缺图占位"两种状态
  fs.copyFileSync(files.png, path.join(builtinDir, 'bg-mygo.png'))

  app.setPath('userData', userData)
  process.env.MYAVE_DB = path.join(root, 'myave.db')
  process.env.MYAVE_BG_BUILTIN_DIR = builtinDir
  delete process.env.MYAVE_BG_IMPORT_FILE // 每步自己设，避免上一步的残留影响

  // 【顺序不能动】必须在 app ready **之前** require 真 main：
  // 它在模块加载时就调 protocol.registerSchemesAsPrivileged，ready 之后再调会抛
  // "protocol.registerSchemesAsPrivileged should be called before app is ready"（踩过一次）。
  require(OUT_MAIN) // 真 main：开库 + 注册协议 + 注册 IPC + 开窗（它自己会等 ready）
  await app.whenReady()

  const win = await mainWindow()
  await win.webContents.executeJavaScript("location.hash = '#/theme'", true)
  await delay(1200)

  /** 在渲染层里求值（preload 暴露的 window.myave 就是被测对象） */
  const page = (expr) => win.webContents.executeJavaScript(expr, true)

  // 图片加载事件日志：<img> 到底 load 成功还是 error 了，比看 naturalWidth=0 有用得多。
  // （2026-10-13 就是靠它把"预览图加载失败"从"可能是时序问题"里区分出来的。）
  await page(`(function () {
    window.__bgImgLog = [];
    document.addEventListener('error', function (e) {
      var t = e.target || {};
      window.__bgImgLog.push('error ' + t.tagName + ' ' + (t.currentSrc || t.src || '?'));
    }, true);
    document.addEventListener('load', function (e) {
      var t = e.target || {};
      if (t.tagName === 'IMG') window.__bgImgLog.push('load ' + (t.currentSrc || t.src || '?'));
    }, true);
    return true;
  })()`)
  const imgLog = () => page('window.__bgImgLog.slice()')

  // CDP 网络日志：<img> 加载失败时，只有这里能看到真正的错（net::ERR_xxx / blockedReason）。
  // Electron 自带的 webContents.debugger 就是 CDP 客户端，不用另开端口。
  const netLog = []
  const netUrls = new Map()
  try {
    win.webContents.debugger.attach('1.3')
    win.webContents.debugger.sendCommand('Network.enable')
    win.webContents.debugger.on('message', (_event, method, params) => {
      // loadingFailed 只带 requestId（不带 url），所以先把 requestId → url 记下来
      if (method === 'Network.requestWillBeSent') {
        const url = String(params.request.url)
        if (!url.startsWith('myave-bg:')) return
        netUrls.set(params.requestId, url)
        netLog.push('REQ  ' + url)
      } else if (method === 'Network.responseReceived') {
        const url = String(params.response.url)
        if (!url.startsWith('myave-bg:')) return
        netLog.push('RES  ' + params.response.status + ' ' + params.response.mimeType + ' ' + url)
      } else if (method === 'Network.loadingFailed') {
        const url = netUrls.get(params.requestId) || '(未知 requestId)'
        if (!String(url).startsWith('myave-bg:')) return
        netLog.push('FAIL ' + params.errorText + (params.blockedReason ? ' blocked=' + params.blockedReason : '') + ' ' + url)
      }
    })
  } catch (err) {
    netLog.push('CDP 挂不上：' + String((err && err.message) || err))
  }

  const checks = []
  const check = (cond, label, extra) => {
    checks.push({ ok: !!cond, label })
    const tail = extra === undefined || extra === null ? '' : '   -> ' + String(extra)
    console.log((cond ? '  ok   ' : '  FAIL ') + label + tail)
  }

  // 可选的实图截屏：设 MYAVE_BG_PROBE_SHOTS=<目录> 时，把背景图区拍下来。
  // 为什么值得留：背景图区这一整块 CSS 曾经是**完全没有**的（模板写了类名、样式里没有），
  // 逻辑自检全绿也看不出"排版是散的" —— 这类事只能看图。
  const shotDir = (process.env.MYAVE_BG_PROBE_SHOTS || '').trim()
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

  /** 预览区当前状态：有没有真图、数据属性是什么、占位文案是什么 */
  const preview = () =>
    page(`(function () {
      var img = document.querySelector('[data-bg-img]');
      var ph = document.querySelector('[data-bg-placeholder]');
      return {
        hasImg: !!img,
        fit: img ? (img.dataset.bgFit || '') : '',
        natural: img ? (img.dataset.bgNatural || '') : '',
        naturalSize: img ? [img.naturalWidth, img.naturalHeight] : null,
        complete: img ? img.complete : null,
        src: img ? (img.currentSrc || img.getAttribute('src') || '') : '',
        placeholderText: ph ? ph.textContent.trim() : '',
        errorText: (document.querySelector('[data-bg-error]') || {}).textContent || ''
      };
    })()`)

  /** 等预览里的图真的解码出来（协议取字节是异步的） */
  async function waitImage() {
    for (let i = 0; i < 30; i += 1) {
      const info = await preview()
      if (info.hasImg && info.complete && info.naturalSize && info.naturalSize[0] > 0) return info
      await delay(100)
    }
    return preview()
  }

  /** 比例是否一致（±1px 取整）。fit 形如 "4x240"。 */
  function ratioOk(fit, natural) {
    const [w, h] = String(fit).split('x').map(Number)
    const [nw, nh] = natural
    if (!w || !h || !nw || !nh) return false
    const byWidth = Math.abs(w - (nw * h) / nh)
    const byHeight = Math.abs(h - (nh * w) / nw)
    return byWidth <= 1 || byHeight <= 1
  }

  /** 点页面上真实的按钮（带 data-bg-* 的那几个）。
   *  为什么必须点按钮而不是直接调 window.myave.*：直接调 API 绕过了页面的状态层，
   *  界面根本不会更新 —— 第一版探针就踩了这个，图明明是选中的，预览区却还是占位。 */
  const clickBy = (selector, ref) =>
    page(`(function () {
      var list = document.querySelectorAll(${JSON.stringify(selector)});
      var want = ${ref === undefined ? 'null' : JSON.stringify(ref)};
      for (var i = 0; i < list.length; i++) {
        var el = list[i];
        if (want === null) { el.click(); return true; }
        var item = el.closest('[data-bg-item]');
        if (item && item.dataset.bgRef === want) { el.click(); return true; }
      }
      return false;
    })()`)

  /** 界面上那份清单长什么样（条目、显示名、哪条标着"正在用"、缩略图是图还是占位） */
  const domList = () =>
    page(`(function () {
      var out = [];
      var items = document.querySelectorAll('[data-bg-item]');
      for (var i = 0; i < items.length; i++) {
        var label = items[i].querySelector('[data-bg-item-label]');
        out.push({
          ref: items[i].dataset.bgRef,
          label: label ? label.textContent : '',
          on: items[i].className.indexOf('bg-item--on') >= 0,
          hasThumb: !!items[i].querySelector('.bg-item__img'),
          thumbEmpty: !!items[i].querySelector('.bg-item__thumb-empty')
        });
      }
      return out;
    })()`)

  // ======================= 阶段 1 =======================
  if (name === '1') {
    console.log('---- 阶段 1：清单 / 协议 / 导入 / 占位 / 不变形 ----')

    const list = await page('window.myave.listBackgrounds()')
    check(list && list.ok === true, '渲染层能通过 IPC 读到背景图清单', list && list.error)
    const state = list.state
    const refs = state.slots.map((s) => s.ref)
    check(
      refs[0] === 'builtin:mygo' && refs[1] === 'builtin:mujica',
      '两套内置图位恒在清单最前（界面顺序的真相源）',
      refs.join(', ')
    )
    const mygo = state.slots.find((s) => s.ref === 'builtin:mygo')
    const mujica = state.slots.find((s) => s.ref === 'builtin:mujica')
    check(
      mygo && mygo.available === true && mygo.naturalWidth === 400 && mygo.naturalHeight === 225,
      '内置 mygo 有图，尺寸来自文件头（不是渲染层猜的）',
      JSON.stringify({ available: mygo && mygo.available, size: [mygo && mygo.naturalWidth, mygo && mygo.naturalHeight] })
    )
    check(
      mujica && mujica.available === false && mujica.url === null,
      '缺图的内置位如实报"取不到"、并且不给地址（不给地址就不会去试，也就不会有破图）',
      JSON.stringify({ available: mujica && mujica.available, url: mujica && mujica.url })
    )
    check(
      state.stored === 'builtin:mygo' && state.effective === 'builtin:mygo',
      '首次启动：**主题自带的默认图被三合一联动选中了**（P2-T08 的启动默认；它也是写进库的一次正常选择）',
      JSON.stringify({ stored: state.stored, effective: state.effective })
    )

    const first = await preview()
    check(first.hasImg === true, '启动时预览区显示的就是主题默认那张图（联动填的）', JSON.stringify({ fit: first.fit, src: first.src }))

    // 协议取字节 + 穿越被拒。
    // 【为什么这段走主进程的 net.fetch 而不是渲染层的 fetch】2026-10-13 实测：
    // 渲染层页面是 file:// 源（不透明源），对它发起跨源 fetch 会被 CORS 挡下（"Failed to fetch"），
    // 而 <img> 不受 CORS 限制 —— 所以"渲染层能取到图"这条证据由下面的 <img> 解码检查给出，
    // 协议本身的状态码/字节/穿越拒绝则由主进程的 net.fetch 真跑（走的是同一个处理器、同一套网络栈）。
    // 刻意**不**给协议响应加 access-control-allow-origin: 渲染层根本不需要它。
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

    const hit = await netFetch(mygo.url)
    check(hit.status === 200 && hit.bytes === 822, '协议按标识取到真字节（200 / 822B，与磁盘上一模一样）', JSON.stringify(hit))
    check(hit.type === 'image/png', '协议给了正确的 content-type（给错会变成下载而不是显示）', hit.type)

    const traversal = await netFetch('myave-bg://image/..%2F..%2Fdb%2Fmyave.db')
    const missing = await netFetch('myave-bg://image/' + encodeURIComponent('custom:' + 'a'.repeat(64) + '.png'))
    const bare = await netFetch('myave-bg://image/bg-mygo.png')
    check(traversal.status === 404, '目录穿越地址拿到 404（不吐主人的库文件）', JSON.stringify(traversal))
    check(missing.status === 404, '不存在的图也是 404', JSON.stringify(missing))
    check(bare.status === 404, '裸文件名不是标识，同样 404（白名单只认 ref）', JSON.stringify(bare))

    // 点界面上的"用它"选内置图 → 预览出现真图，且比例与原图一致
    const clicked = await clickBy('[data-bg-use]', 'builtin:mygo')
    check(clicked === true, '界面上点得到内置 mygo 的"用它"按钮')
    await delay(400)
    const afterBuiltin = await page('window.myave.listBackgrounds()')
    check(afterBuiltin && afterBuiltin.state.effective === 'builtin:mygo', '点完之后生效值就是内置 mygo', afterBuiltin && afterBuiltin.state.effective)
    const shown = await waitImage()
    check(
      shown.hasImg === true,
      '选中后预览区出现 <img>（不再是占位）',
      JSON.stringify({ src: shown.src, naturalSize: shown.naturalSize, errorText: shown.errorText })
    )
    check(
      shown.naturalSize && shown.naturalSize[0] === 400 && shown.naturalSize[1] === 225,
      '渲染层真的把这张图解码出来了（naturalWidth 来自文件本身，说明协议那条链通了）',
      JSON.stringify({ naturalSize: shown.naturalSize, src: shown.src, imgEvents: await imgLog(), net: netLog.slice(0, 6) })
    )
    check(ratioOk(shown.fit, [400, 225]), '预览框尺寸 = 原图比例（不裁切、不拉伸）', shown.fit)
    const listAfterBuiltin = await domList()
    check(
      listAfterBuiltin.length === 2 && listAfterBuiltin.filter((it) => it.on).map((it) => it.ref).join() === 'builtin:mygo',
      '清单里两条（两套内置位），"正在用"标在 mygo 上',
      JSON.stringify(listAfterBuiltin.map((it) => [it.ref, it.on]))
    )
    check(
      listAfterBuiltin.some((it) => it.ref === 'builtin:mujica' && it.thumbEmpty === true),
      '缺图的那条缩略图位画的是"占位"（不是破图、也不是空白）'
    )
    await scrollTo('[data-bg-preview]')
    await capture('bg-01-builtin-selected.png')

    // 三种格式：**点"添加本地图片"**走真界面那条路（主进程用 MYAVE_BG_IMPORT_FILE 顶替系统对话框）
    const cases = [
      { key: 'png', file: files.png, label: '爱音的壁纸.png', ext: 'png', size: [400, 225] },
      { key: 'jpg', file: files.jpg, label: 'sakiko.jpg', ext: 'jpg', size: [96, 54] },
      { key: 'webp', file: files.webp, label: '极端比例.webp', ext: 'webp', size: [60, 4000] }
    ]
    const imported = {}
    let domCount = 2
    for (const item of cases) {
      process.env.MYAVE_BG_IMPORT_FILE = item.file
      const hitButton = await clickBy('[data-bg-import]')
      check(hitButton === true, `界面上点得到"添加本地图片"（${item.ext}）`)
      await delay(600)
      const res = await page('window.myave.listBackgrounds()')
      const slot = res && res.state.slots.find((s) => s.kind === 'custom' && s.label === item.label)
      imported[item.key] = slot && slot.ref
      check(Boolean(slot), `导入 ${item.ext} 之后清单里多了这一张（${item.label}）`, res && res.error)
      check(
        slot && new RegExp('^custom:[0-9a-f]{64}\\.' + item.ext + '$').test(slot.ref),
        `${item.ext} 的落盘名是内容哈希（不看原文件名）`,
        slot && slot.ref
      )
      check(
        slot && slot.naturalWidth === item.size[0] && slot.naturalHeight === item.size[1],
        `${item.ext} 解出的尺寸正确`,
        slot && `${slot.naturalWidth}x${slot.naturalHeight}`
      )
      check(
        res && res.state.effective === (slot && slot.ref),
        `导入 ${item.ext} 后自动选中它（不用主人再点一下）`
      )
      const dom = await domList()
      domCount += 1
      check(dom.length === domCount, `界面清单跟着多了一条（现在是 ${domCount} 条）`, String(dom.length))
      check(
        dom.some((it) => it.ref === imported[item.key] && it.label === item.label),
        `界面上显示的是主人原来的文件名（${item.label}）`
      )
      check(
        dom.some((it) => it.ref === imported[item.key] && it.hasThumb === true),
        `导入成功的那条缩略图真的画出来了（${item.ext}）`
      )
      // 预览区应当已经换成刚导入的这张，且尺寸/比例对得上
      const view = await waitImage()
      check(
        view.hasImg === true && view.naturalSize && view.naturalSize[0] === item.size[0] && view.naturalSize[1] === item.size[1],
        `预览区显示的就是刚导入的 ${item.ext}（naturalWidth 正确）`,
        JSON.stringify(view.naturalSize)
      )
      check(ratioOk(view.fit, item.size), `${item.ext} 的显示比例与原图一致（极端比例也不会变形）`, view.fit)
    }

    // 去重：同一张图再点一次导入，还是同一个标识、清单不多一条
    process.env.MYAVE_BG_IMPORT_FILE = files.png
    await clickBy('[data-bg-import]')
    await delay(600)
    const again = await page('window.myave.listBackgrounds()')
    check(again && again.state.effective === imported.png, '同一张图再导入一次 = 同一个标识（内容寻址去重）', again && again.state.effective)
    check(
      again && again.state.slots.filter((s) => s.kind === 'custom').length === 3,
      '去重之后清单里仍然只有 3 张导入图（没堆垃圾）',
      again && String(again.state.slots.filter((s) => s.kind === 'custom').length)
    )
    const domAfterDup = await domList()
    check(domAfterDup.length === 5, '界面清单也没多出条目（2 内置 + 3 导入）', String(domAfterDup.length))
    await scrollTo('[data-bg-list]')
    await capture('bg-02-three-imports.png')

    // 点"删除"删掉 jpg 那张
    const removed = await clickBy('[data-bg-remove]', imported.jpg)
    check(removed === true, '界面上点得到 jpg 那条的"删除"按钮')
    await delay(500)
    const afterRemove = await page('window.myave.listBackgrounds()')
    check(
      afterRemove && afterRemove.state.slots.some((s) => s.ref === imported.jpg) === false,
      '删掉之后它就不在清单里了'
    )
    const domAfterRemove = await domList()
    check(
      domAfterRemove.length === 4 && domAfterRemove.some((it) => it.ref === imported.jpg) === false,
      '界面清单也跟着少了一条（现在是 4 条）',
      String(domAfterRemove.length)
    )

    // 点"不用背景图" → 回到占位（这条钉住 2026-10-13 修掉的那个 bug：
    // 以前 select('none') 会被当成"图丢了"，界面立刻回落内置默认并弹一句"找不到文件了"）
    await clickBy('[data-bg-none]')
    await delay(400)
    const none = await page('window.myave.listBackgrounds()')
    check(none && none.state.effective === 'none', '点"不用背景图"后生效值就是 none', none && none.state.effective)
    check(none && none.state.notice === null, '点"不用背景图"不该冒出一句"找不到文件了"', none && none.state.notice)
    const back = await preview()
    check(back.hasImg === false && back.placeholderText !== '', '"不用背景图"之后预览区回到占位', back.placeholderText)

    // 最后点回极端比例那张，留给阶段 2 验重启
    await clickBy('[data-bg-use]', imported.webp)
    await delay(400)
    const leave = await page('window.myave.listBackgrounds()')
    check(leave && leave.state.effective === imported.webp, '把极端比例那张选中，留给阶段 2 验重启', leave && leave.state.effective)
    const leaveView = await waitImage()
    check(
      leaveView.hasImg === true && leaveView.naturalSize && leaveView.naturalSize[1] === 4000,
      '极端比例图（60x4000）再次出现在预览里',
      JSON.stringify(leaveView.naturalSize)
    )
    fs.writeFileSync(path.join(root, 'phase1-expect.json'), JSON.stringify({ effective: imported.webp }))
  }

  // ======================= 阶段 2 =======================
  if (name === '2') {
    console.log('---- 阶段 2：换一个进程再打开（重启保持）----')
    const expect = JSON.parse(fs.readFileSync(path.join(root, 'phase1-expect.json'), 'utf8'))

    const list = await page('window.myave.listBackgrounds()')
    check(list && list.ok === true, '新进程里也能读到清单（库 + 目录都就绪）', list && list.error)
    const state = list.state
    check(state.stored === expect.effective, '库里存的还是阶段 1 最后选的那张（重启保持）', `${state.stored} vs ${expect.effective}`)
    check(state.effective === expect.effective, '生效值也是它（没有被回落掉）', state.effective)
    const slot = state.slots.find((s) => s.ref === expect.effective)
    check(slot && slot.available === true && slot.naturalWidth === 60 && slot.naturalHeight === 4000, '那张图的文件与尺寸都还在', JSON.stringify(slot && [slot.naturalWidth, slot.naturalHeight]))
    check(
      slot && /^导入的图（[0-9a-f]{8}）$/.test(slot.label),
      '重启后显示名回落到哈希代号（原始文件名属于隐私，刻意不落盘）',
      slot && slot.label
    )
    check(
      state.slots.find((s) => s.ref === 'builtin:mygo')?.available === true &&
        state.slots.find((s) => s.ref === 'builtin:mujica')?.available === false,
      '内置两位的状态同样保持（mygo 有图 / mujica 仍空着）'
    )

    const shown = await waitImage()
    check(shown.hasImg === true, '重启后预览区直接就是那张图（不是占位）')
    check(
      shown.naturalSize && shown.naturalSize[0] === 60 && shown.naturalSize[1] === 4000,
      '重启后这张图仍然能被解码（协议在，字节在）',
      JSON.stringify(shown.naturalSize)
    )
    check(ratioOk(shown.fit, [60, 4000]), '重启后显示比例依旧正确', shown.fit)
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
if (inElectron() && process.env.MYAVE_BG_PROBE_CHILD === '1') {
  const phaseArg = process.argv.find((a) => a.startsWith('--phase='))
  const phaseName = phaseArg ? phaseArg.slice('--phase='.length) : ''
  const root = process.argv[process.argv.indexOf(phaseArg) + 1]
  if (!phaseName || !root) {
    console.error('用法：electron <cli.js> scripts/backgrounds-probe.cjs --phase=<1|2> <临时目录>')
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
