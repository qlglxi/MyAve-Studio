# MyAve Studio

MyAve Studio 是一个 Windows 桌面应用，包含台词检索与帧图、角色聊天和 ComfyUI 出图工作台。随发布包提供的 Web 控制台可浏览本机台词库，并保存收藏和笔记。

## Windows x64 下载

1. 在 GitHub 的 **Releases** 下载 **MyAve-Studio-Windows-x64.zip**，完整解压到可写目录，例如文档文件夹。
2. 双击 `Start-Desktop.cmd` 打开桌面端，或双击 `Start-Web-Console.cmd` 打开本机 Web 控制台。两者共用解压目录下的 `data/myave.db`。
3. 如有已获许可的台词和帧图包，把它的 `catalog` 文件夹解压到同一个目录，和两个启动文件并排。再次启动时会导入此前未收录的台词。桌面端也支持自行导入字幕。
4. AI 聊天需要你自己的 OpenAI 兼容服务地址、模型名和密钥。ComfyUI 出图需要本机安装 ComfyUI 及适用的模型和工作流，在桌面端设置中心选择安装目录。服务默认使用 `127.0.0.1:8188`。

移动或升级便携版时保留 `data` 文件夹。Web 控制台只监听本机地址。

## 从源码构建

环境为 Windows x64、Node.js 22 和 npm。数据库维护脚本另需 Python 3.11 或兼容版本。

```powershell
cd apps/desktop
npm ci
npm run typecheck
npm test
npm run build
npm run dist:dir
```

测试依赖从 Git 仓库根定位数据库 schema，请先把源码放进 Git 仓库。使用下载的源码包时，可以先在根目录执行 `git init`。Windows 便携发布模板位于 `release/windows`。

生成供 Releases 下载的完整 Windows ZIP 时，从 [Python Windows 下载页](https://www.python.org/downloads/windows/) 获取 x64 embeddable ZIP，然后在仓库根目录执行：

```powershell
python release/windows/build_portable.py --python-zip C:\Downloads\python-embed-amd64.zip
```

## 素材和代码使用

MyAve Studio 是粉丝项目。当前源码未授予开源许可。发布者应先核对姓名、头像、贴图、背景等内置素材的分发条件。完整台词数据源为 Its-MyPicDB，帧图来自番剧画面。将这些数据包公开前，请核对数据与画面的再分发授权。[Its-MyPicDB 上游说明](https://github.com/Its-MyPic/Its-MyPicDB)
