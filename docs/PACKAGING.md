# Mac 图形安装候选包

首版在 Apple Silicon 上验证。将 DMG 中的「Graphiti 共享记忆」拖入应用程序目录，推出磁盘映像，再打开应用。在本机服务中心点「安装并启动」。首次使用需要联网下载模型，之后可用桌面窗口或默认浏览器打开同一个工作台。用户端无需安装 Node、Python、Docker、Homebrew 或填写云 API Key。

## 安装内容与数据

| 组件 | 位置与用途 |
| --- | --- |
| 桌面和网页 | 应用自带 Electron、控制台服务和同版本 Web 资源 |
| Graphiti 引擎 | 内置 Python 3.12.13、Graphiti 0.32.1 MCP 和 Relate 数据库驱动 |
| 本地模型 | 内置 Ollama 0.40.19；从官方仓库下载 Qwen2.5 7B 和 Qwen3 Embedding 0.6B，约 5.4 GB。向导按模型清单摘要核验后启动引擎 |
| 存储 | 应用的用户数据目录下，`managed` 保存数据库、模型、设置、回执和日志。服务中心可打开这个目录 |

模型、引擎及控制台分别监听本机回环端口 11445、8775、4187。三个用户级 LaunchAgent 独立于窗口运行。安装程序核对监听进程归属，端口冲突时提示处理。关闭桌面后可继续用浏览器访问。开发环境使用的默认端口为 4177 和 8765。

进入工作台，选择「写入」，填写名称和一条具体事实。提交后保留回执。待 Graphiti 完成抽取，在「查询 → 事实」用自己的问题检索，核对命中事实和来源片段。模型下载失败可从服务中心再次启动。

已有实例可在服务中心选择「使用已有记忆库」。它直接启动独立的 4188 控制台，复用原桌面的设置与回执，无需下载模型。默认 MCP 在本机 8765，其他本机地址通过工作台「状态」修改。批次导入与冲突预览在同一首版里程碑跟踪。

## 维护者构建

准备 Apple Silicon Mac、Node.js 22、npm、Git、uv 和 macOS 命令行工具，在仓库根目录运行：

```bash
npm ci
npm test
npm run typecheck
npm run pack:mac
```

打包脚本按固定上游提交取 Graphiti MCP，应用仓库内的 Relate 适配补丁，按哈希安装 Python 依赖，并校验 Ollama 归档。运行时压缩包、服务和网页作为应用资源进入 DMG，产物在 `release/`。构建缓存默认位于 `~/Library/Caches/graphiti-console-build`，可用 `GRAPHITI_BUILD_CACHE` 改到其他位置。

工程测试包与面向公众的正式发行包分别标注。正式发行须有 Developer ID 签名、公证及公开校验和。首版验证项目和状态见 [Mac 首写](https://github.com/a523959108-rgb/graphiti-UI/issues/53) 和 [已有实例接入与导入](https://github.com/a523959108-rgb/graphiti-UI/issues/54)。
