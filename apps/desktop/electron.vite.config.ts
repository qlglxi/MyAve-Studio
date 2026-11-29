import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import vue from '@vitejs/plugin-vue'

/**
 * electron-vite 构建配置（P2-T01 建立，P2-T02 加了第二个 main 侧入口）。
 *
 * 四份产物：
 *   main/index       -> out/main/index.js        （CJS，应用入口）
 *   main/data-layer  -> out/main/data-layer.cjs  （CJS，**数据层单独一份**：
 *                        给 scripts/fk-probe.mjs 这种「不启窗口、纯 Node 跑数据层」的自检用。
 *                        它【不】import electron，所以能直接被 node.exe require。）
 *   preload -> out/preload/index.js   （CJS，sandbox: true 下要的就是 CJS）
 *   renderer-> out/renderer/index.html + assets
 *
 * 别名三边对齐（见 tsconfig.node.json / tsconfig.web.json）：
 *   @main  -> src/main      （只有 node 侧有）
 *   @shared-> src/shared    （三边共用类型与通道常量）
 *   @renderer -> src/renderer/src
 */
/*
 * 本机坑（实测）：某些会话（例如从 DSH 里起的子进程）会继承 ELECTRON_RUN_AS_NODE=1，
 * 这个变量让 electron.exe 退化成纯 Node —— `npm run dev` 起不了窗口，
 * `electron --version` 打印的是 Node 版本而不是 Electron 版本。
 * electron-vite 是从当前进程 fork electron 的，所以在配置里删掉最省事，而且跨平台。
 * （绕过 electron-vite 直接 `electron .` 的场景见 README：先 Remove-Item Env:\ELECTRON_RUN_AS_NODE）
 */
delete process.env.ELECTRON_RUN_AS_NODE

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        // electron-vite 自己会把 main 侧产物命名成 .js（CJS），这里只加第二个入口，
        // 输出名交给 electron-vite 定，免得 package.json 的 main 字段对不上。
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          'data-layer': resolve(__dirname, 'src/main/data/index.ts')
        }
      }
    },
    resolve: {
      alias: {
        '@main': resolve('src/main'),
        '@shared': resolve('src/shared')
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    }
  },
  renderer: {
    plugins: [vue()],
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src'),
        '@shared': resolve('src/shared')
      }
    },
    build: {
      rollupOptions: {
        // 渲染层两个入口（DP-01 加的第二个，写法照 main 侧那份多入口）：
        //   index.html -> out/renderer/index.html   主窗口（Vue3 + 五条路由）
        //   pet.html   -> out/renderer/pet.html     桌宠窗口（透明置顶不抢焦点，只放占位块）
        // 桌宠刻意不并进主窗口那套 Vue：窗口参数全在主进程侧，渲染层这一版只用原生 DOM。
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          pet: resolve(__dirname, 'src/renderer/pet.html')
        }
      }
    }
  }
})
