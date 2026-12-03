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

进入工作台，在「我的记忆库」点「写入记忆」，写下一条具体事实。标题可选，默认使用正文首行。提交后点「搜回这条记忆」。Graphiti 完成抽取后即可核对命中事实和来源片段，也可以回首页用自己的问题检索。模型下载失败可从服务中心再次启动。

已有实例可在服务中心选择「使用已有记忆库」。它直接启动独立的 4188 控制台，复用原桌面的设置与回执，无需下载模型。默认 MCP 在本机 8765，其他本机地址通过工作台「状态」修改。进入「旧库导入」，分别填写来源及目标 MCP 地址和分组。「识别实例」显示可用工具与服务返回的分组。需要授权的实例可分别填写访问令牌。

点击「读取并预览」查看两侧原文。相同内容自动跳过，同名或相似的差异须人工勾选。确认后从「打开已有批次」可以恢复，点击「核对目标回执」查看提交记录和目标 UUID。服务只返回部分片段时，预览会标明读取范围。导入的单位是片段，目标 Graphiti 从片段重新抽取事实。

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

## Mac mini 工程验收

测试环境为 M4 Mac mini、16 GB、macOS 27.0.1。验收从空的托管目录开始，测试控制器挂载发行 DMG 并把应用复制到用户的应用程序目录，随后通过真实 Electron 窗口点击安装、写入、查询和查看原文。安装器使用随包提供的运行时和本地模型。系统本身已有其他软件。

| 操作 | 实测结果 |
| --- | --- |
| 安装并启动 | 从按下按钮到控制台就绪约 4 分 23 秒，含一次主动暂停与恢复。两个模型的清单文件层合计 5,322,238,190 字节。完成首写后托管目录约 5.74 GiB |
| 暂停和继续 | 主模型在界面显示 24% 时暂停，再次启动从 25% 继续。通过清单及文件摘要核验后启动真实引擎 |
| 写入和检索 | 在 `main` 写入「青瓷项目的评审日是周四。」。用「青瓷项目哪天评审？」查到该事实，从图谱展开同一来源原文。提交入队至后台处理完成约 27 秒 |
| 回执和重启 | 退出 Electron 后，控制台仍可核对回执。停止模型、引擎和控制台进程，通过服务中心重新启动并检索，回执、来源和事实 UUID 与重启前一致，原文只有一条 |
| 已有实例 | 在第二个控制台图形界面填写已经运行的 MCP 地址，读回同一事实，原引擎 PID 保持一致。此用例复用了上一步的测试引擎 |

preview.2 已通过 ad hoc 应用签名检查和 DMG 校验。该轮只重启了后台进程。新版工程包的独立系统测试见下文。16 GB 是此次实测配置，最低内存尚待测定。

[下载 preview.2 DMG、SHA-256 与图谱来源截图](https://github.com/a523959108-rgb/graphiti-UI/releases/tag/v0.1.0-mac-preview.2)

## 旧库分组导入验收

在同一台 Mac mini 启动两个各自使用独立 Relate 数据文件的 Graphiti 实例。来源有两个分组，分别包含 3 条和 1 条合成片段。目标分组已有 2 条。通过浏览器选择第一个来源分组，得到 1 条新增、1 条重复和 1 条差异。手动保留差异、提交两条，随后中断浏览器请求，从历史批次恢复。核对后两条均有目标原文 UUID。相同批次再次预览显示 3 条重复、0 条新增。

独立 MCP 客户端复查来源两个分组和目标四条原文，核对了所有源目标映射。检索「铜铃项目哪天评审？」所得事实关联到导入片段。

在真实源库前加入只读测试网关，将返回窗口限制为 1 条。界面提示只能预览部分数据。向独立可写分组导入后读回了目标 UUID，选择只读目标时界面阻止写入。独立客户端复查了来源和其他分组。

## 正式发行

维护者在具备 Developer ID Application 身份的钥匙串中配置 notarytool 凭据配置名，再运行以下命令。环境变量均使用钥匙串中的名称。

```bash
export GRAPHITI_SIGN_IDENTITY="Developer ID Application: Example (TEAMID)"
export GRAPHITI_NOTARY_PROFILE="graphiti-notary"
npm run pack:mac:release
```

脚本验证发布身份与公证配置，对内置原生运行时和应用签名，向 Apple 提交应用及 DMG。收到 Accepted 后装订票据、校验 Gatekeeper 评估并输出最终 DMG 摘要。当前工程预览采用 ad hoc 签名。正式发行仍需具备发布凭据的维护者完成公证与浏览器下载验收。

## preview.3 独立 macOS 验收

测试在无显示器的 M4 Mac mini 上通过屏幕共享进行。独立的 macOS 26.6.2 虚拟机分配了 4 个 CPU 核心和 10 GiB 内存。开始前确认没有 Homebrew、Node、Docker、Ollama、已选择的开发工具或 Graphiti 用户目录。

- Safari 从公开 GitHub Release 下载了 338,206,670 字节的 DMG。其 SHA-256 与发布资产一致，DMG 与 Finder 拖入「应用程序」的副本均保留了下载隔离属性。
- 在真实服务中心点击「安装并启动」，首次下载并校验两个模型，236 秒后本机服务就绪。首写后托管目录约 5.74 GiB。
- 写入「银杏项目的评审日是周二。」后约 4 分 48 秒，用「银杏项目哪天评审？」查到了事实，在图谱中展开了原文。首轮模型加载和索引期间，查询可能需要等待。
- 重启测试 macOS 并重新登录后，模型、引擎和控制台三个后台服务均已自动启动。独立客户端核对了重启前后的写入回执、事实和来源片段，三项 UUID 均一致，原文只有一条。再次从桌面用同一个问题检索，点「在图谱中查看」和「查看原文」读回了同一句话。
- 通过 3 秒间隔采样，工程包自身进程及托管服务的合计 RSS 最高约 7.0 GiB。此值包含共享页，未计入宿主机开销。此次虚拟机配置仅代表已测环境。
- 同一工程包另外更新到物理 Mac mini，已有工作台能打开批次接口，升级前的回执、事实和来源标识均可读回。

测试镜像预设关闭 Gatekeeper 评估。Apple 的预分发检查报告 ad hoc 签名和缺少公证票据。默认策略下的公开安装验收仍需正式签名、公证及独立复测。

[下载 preview.3 工程包、校验和与本次图谱原文截图](https://github.com/a523959108-rgb/graphiti-UI/releases/tag/v0.1.0-mac-preview.3)

## 在 Mac 服务中心选择模型

「工作台」可以打开或接入现有 Graphiti。「模型设置」配置由本应用启动的新库。选择模型来源后，界面显示 Base URL、抽取模型 ID、向量模型 ID 和密码格式的 API Key 栏。

| 来源 | 适用场景 | 预设连接地址 | 抽取 / 向量 |
| --- | --- | --- | --- |
| 本机托管 | 在 Mac 上处理记忆，首次自动下载约 5.4 GB | 应用管理的本机 Ollama | Qwen2.5 7B / Qwen3 Embedding 0.6B |
| 自建兼容服务 | 已部署 Ollama 或兼容的推理服务 | `http://127.0.0.1:11434/v1`，可修改 | 填写实际部署的两个模型 ID。[Ollama 接口说明](https://docs.ollama.com/api/openai-compatibility) |
| OpenAI | 已有 OpenAI API 账户，希望一个端点承担两项工作 | `https://api.openai.com/v1` | [gpt-4.1-mini](https://developers.openai.com/api/docs/models/gpt-4.1-mini) / [text-embedding-3-small](https://developers.openai.com/api/docs/models/text-embedding-3-small) |
| 阿里云百炼 | 使用中文千问模型和百炼按量付费 Key | 北京预设 `https://dashscope.aliyuncs.com/compatible-mode/v1`，也可填写所属地域的业务空间端点 | qwen-plus / text-embedding-v4。[北京公共端点](https://help.aliyun.com/zh/model-studio/use-chat-client-or-development-tool/) · [业务空间端点](https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope) · [向量模型](https://help.aliyun.com/zh/model-studio/text-embedding-synchronous-api) |

「测试连接」发送固定测试文本，分别验证结构化抽取和向量响应，显示实际返回的维度。第三方按账户规则计费。点击「应用并打开工作台」才保存模型设置并启动对应记忆库。API Key 保存在当前 macOS 用户的登录钥匙串，服务重启时重新读取。更换向量模型、维度或端点时使用独立库和回执目录，切回原配置可以继续使用原库。已有 Graphiti 的模型仍由其原服务配置。

### preview.4 本机界面验收

在 Apple Silicon Mac 的「应用程序」中启动桌面版，用自建端点通过了结构化抽取和 1024 维向量测试。在独立测试库写入「杏林项目的例会在星期三举行」，随后用自然语言搜回事实，并在图谱展开原文。通过服务中心切换端点、再切回原配置后，仍能读回同一来源。

另用需要鉴权的本机测试端点验证了 API Key 输入、保存和复用。重启托管引擎后，用钥匙串凭据完成了向量检索。OpenAI 和百炼预设通过接口契约测试和缺少密钥的界面测试，真实云账户调用仍待验收。

重新普通启动桌面版后，已有 Graphiti 的六项健康检查通过。Codync 2.56.0 的任务页显示本机已连接，派单页可列出三个 Bot。本轮未发送真实任务。

[下载 preview.4 工程包、校验和与界面截图](https://github.com/a523959108-rgb/graphiti-UI/releases/tag/v0.1.0-mac-preview.4)

### preview.5 界面验收

服务中心会根据状态显示安装入口或「打开工作台」。模型设置在同一窗口展示提供方、地址、密钥栏和测试反馈。工作台首页可以直接搜索、写入、打开最近记忆。正文是写入表单的唯一必填项；同一窗口切换页面会保留草稿。

本机从 DMG 安装后验证了已有服务恢复、打开工作台和模型测试。自建端点返回 1024 维向量，OpenAI 留空密钥时显示可操作的错误提示。在本机托管模型的独立验收分组写入「燕麦灯塔项目的例会固定在每星期二举行」，用不同问法找回事实，并在图谱中核对了原文。样例工作台另验证了快捷键、写入回执跳转以及 375、768、1280 像素下的页面导航。

[下载 preview.5 工程包和界面截图](https://github.com/a523959108-rgb/graphiti-UI/releases/tag/v0.1.0-mac-preview.5)

### preview.6 连接设置

在工作台打开「系统 → 设置 → 连接设置」，可以切换工作模式、修改 MCP 地址和默认分组。「状态」页也有直达按钮。「高级设置」包含外部日志路径、多行启动命令和模型备注。模型备注用于状态页展示。要更改托管模型、第三方提供方或 API Key，在 Mac 工作台点击「打开模型设置」。接入已有 Graphiti 的用户在原服务中管理该库的模型。

本机 Mac 和无显示器的 Mac mini 均验证了从已安装的桌面工作台打开模型设置、重新打开已关闭的服务中心，以及切换窗口后保留连接表单草稿。独立环境验证了保存、错误恢复、重新载入、多行启动参数和 375、768、1280、1440 像素宽度的布局。

[下载 preview.6 工程包、校验和与连接设置截图](https://github.com/a523959108-rgb/graphiti-UI/releases/tag/v0.1.0-mac-preview.6)

### preview.7 Agent 接入

在本机与无显示器的 Apple Silicon Mac mini 上安装同一工程预览，服务中心打开的新工作台均能进入「设置 → 接入 Agent」。浏览器在 390 像素宽度下完成布局检查。

| 操作 | 真机结果 |
| --- | --- |
| 在 Mac mini 桌面创建授权并安装到 Codex | Codex 0.171.0 的 app-server 从新注册的 MCP 发现写入工具，将一条测试记忆提交到独立分组 |
| 用本机 Claude Code 读取 Mac mini 的同组记忆 | Claude Code 2.1.309 通过测试用 SSH stdio 连接使用只读授权。它用 Mac mini 上已有的 Qwen2.5 7B 搜到了例会时间，再读取原文，返回了片段 UUID、原文、写入方授权 UUID 和提交标识 |
| 拒绝只读凭据写入或自行改组 | 服务拒绝两次请求，调用记录可查看结果 |
| 单独撤销 Codex | 已打开的连接在下一次请求时被拒绝，另一份只读凭据仍可读回同一条原文。验收后撤销测试授权并移除测试用的 Codex 注册 |

自然语言概述可能误述来源，验收按读取原文字段的结果核对。Claude Code 原先配置的第三方模型网关在测试时返回 HTTP 401；本地模型验收使用临时配置。SSH 用于两台测试机之间的验收，发行包的图形注册面向同一台 Mac 上的客户端。Claude 桌面版的既有配置保留及并发合并通过自动化测试，本轮真实读写验收使用 Codex 与 Claude Code。

本机 234 项测试、类型检查、构建及两台 Mac 的应用签名完整性校验通过。该工程预览采用 ad-hoc 签名，仍待 Apple Developer ID 签名、公证及对应的 Gatekeeper 全新下载验收。

[下载 preview.7 工程包、SHA-256 校验和及界面截图](https://github.com/a523959108-rgb/graphiti-UI/releases/tag/v0.1.0-mac-preview.7)

### preview.8 多 Agent 成员工作台

在本机 Mac 和无显示器的 Apple Silicon Mac mini 安装此版本后，通过服务中心打开「协作 → Agent 成员」。旧版「设置 → 接入 Agent」仍可进入同一页面。

| 验收操作 | 结果 |
| --- | --- |
| 从一位可写成员添加同组成员 | 自动沿用分组，新成员默认只读。详情能查看同组其他成员并切换。 |
| Mac mini 中注册两份手动配置 | 两个独立的 MCP 进程从同一个专用空分组读到空列表，工具列表分别符合读写和只读授权。 |
| 在同组继续「添加并安装」到 Codex | 刷新后仍显示「待验证」。Codex 0.171.0 新会话按工作台中的服务名发现只读工具并完成读取，工作台更新为「已验证」。 |
| 在隔离环境模拟安装失败 | 保留已建成员，重试和复制配置均复用原授权。已撤销成员仍可查看最近调用。 |
| 桌面、键盘与窄窗口 | 375、768、1280、1440 像素宽度均无横向溢出。窄窗口在名单与详情间切换，返回后焦点回到成员。 |

本轮在测试分组中核对 MCP 和实际 Codex 客户端调用。示例界面截图采用隔离数据。桌面应用使用 ad-hoc 签名。Developer ID 签名、公证及全新下载后的 Gatekeeper 验收仍待 Apple 发布凭据。

[下载 preview.8 工程包、SHA-256 校验和及界面截图](https://github.com/a523959108-rgb/graphiti-UI/releases/tag/v0.1.0-mac-preview.8)

### preview.9 多 Agent 与终端接入

个人用户可直接从「客户端接入」选择客户端。Codex、Claude Code、Claude 桌面版、Cursor、Gemini CLI 和 GitHub Copilot CLI 提供配置安装。OpenCode v2 提供专用配置，其他支持本机 stdio MCP 的 Agent 可按名称分别添加。默认共用当前记忆分组，每份授权默认只读。展开「从终端接入」即可在本机或通过 SSH 管理这些连接，多角色管理可按需开启。

| 验收项 | 结果 |
| --- | --- |
| 本机与 Mac mini | 两台 Apple Silicon Mac 都已安装并校验本版应用。桌面默认个人模式，Mac mini 上通过图形界面创建的只读授权在开启、关闭多角色后仍能读取原文。 |
| 无显示器的 Mac mini | 用安装包自带的终端工具建立两个不同名称的自定义连接。一个通过 MCP 将样例写入隔离分组，另一个以只读权限取回相同原文。两份授权均产生成功调用记录，验收后分别撤销。 |
| Cursor | 本机 Cursor CLI 在隔离项目中启用连接后，列出了事实检索和原文读取两项只读工具。 |
| 图形工作台 | 四种窗口宽度通过布局检查。个人模式下可分别添加两个自定义 Agent，再次添加同名 Agent 会打开已有连接。 |
| 自动化检查 | 240 项测试、类型检查和生产构建通过。Gemini CLI、GitHub Copilot CLI 和 OpenCode v2 的原生会话仍待逐项真机验证。 |

本版为 Apple Silicon 工程预览，采用 ad-hoc 签名。Developer ID 签名和 Apple 公证仍待发布凭据就绪。

[下载 preview.9 工程包、SHA-256 校验和及界面截图](https://github.com/a523959108-rgb/graphiti-UI/releases/tag/v0.1.0-mac-preview.9)

### preview.10 Agent 目录与 MCP 状态

在「客户端接入」中搜索 Agent。默认只读。原生接入写入所选客户端配置。给单个 Bot 授权时，创建专用启动器，在该 Bot 的设置中粘贴启动命令。先查看首次握手，再用详情中的验证指令读取一条记忆。终端的 `list`、`status <连接 ID>` 和桌面共用状态。

| 验收项目 | 结果 |
| --- | --- |
| 原生注册 | 本机 Google Antigravity CLI 列出通过图形界面写入的 MCP。Cursor CLI 从隔离工程发现检索和读取工具。 |
| 单个 Bot | 通过专用启动器启动已安装的 Claude ACP 适配器，创建真实会话后收到 MCP 握手。 |
| 工作台 | 检查 51 个入口、搜索、单 Bot 授权及 375 像素宽度。读取测试分组后显示成功记录，客户端退出后显示离线。 |
| 自动化 | 243 项测试通过，覆盖并发会话、超时、重启后重新握手、定向写入、同类 Bot 独立授权以及撤销。 |

目录按 2026-12-03 的 Codync 命名 Agent 和 ACP 注册表快照维护。逐客户端实机覆盖范围见上表。工程包使用 ad-hoc 签名，正式分发仍需 Developer ID 签名和 Apple 公证。[下载 preview.10 工程包及校验和](https://github.com/a523959108-rgb/graphiti-UI/releases/tag/v0.1.0-mac-preview.10)
