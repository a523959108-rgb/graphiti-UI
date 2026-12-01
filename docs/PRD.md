# Graphiti 本机控制台 — 产品需求文档

实施状态以仓库根目录的 `README.md` 为准。本文是规格，不是进度板。另一位代理接手时：先读 `README.md` 的「当前进度」，再按下面对应阶段的进入/退出标准继续，不要重做已经验收的阶段。

本文描述的是全新桌面控制台。早期网页预览的截图只说明信息架构和交互，不构成实现，也不要抄它的代码。

## 1. 产品目标

志远的 MacBook Air 上已经跑着一套共享的 Graphiti 记忆服务。四个本机 Agent 通过官方 MCP 读写同一张图。本产品是第五个客户端：一个只绑定本机的桌面控制台，用来查看服务是否健康、检索事实/节点/片段、写入一条记忆，以及把「搜索结果 + 近期片段」拼成可交互的子图。

成功看起来是这样的：

- 服务已经在 `127.0.0.1:8765` 上时，控制台探测到它，只作为 MCP 客户端说话，不再启动第二个写入进程。
- 查询、写入、日志、子图都走这一条已有的 MCP，不打开 Relate 数据库文件。
- 界面是中文。
- 密钥、令牌、`.env` 的值不会出现在界面或日志里。
- 在 macOS 上可以按文档打出 DMG。Linux 云主机只负责把打包配置和步骤写好，不假装已经打出 DMG。

## 2. 用户与场景

唯一的操作者是这台 Mac 的主人。他同时跑着若干本地 Agent，它们和本控制台共用默认分组 `main`（可改）。典型场景：

1. 看服务是否还在听 `127.0.0.1:8765`，MCP 能否完成 `initialize`。
2. 用一句话检索事实、节点，或列出最近片段。
3. 把一条明确的记忆手工写入队列，并知道抽取是异步的，不会立刻可搜。
4. 从这次搜索和最近片段拼出子图，点节点或边看详情，区分仍然成立的边和已经失效的边。
5. 写入之后手动刷新子图。抽取没完成时，图可以还是旧的，界面要这么说。

不服务公网用户，不做账号系统，不做多机管理。

## 3. 硬约束

这些条款优先于任何「顺便做一下」的实现冲动。

| 编号 | 约束 |
| --- | --- |
| C1 | 只连接已经在跑的 Graphiti MCP。默认端点 `http://127.0.0.1:8765/mcp`（无尾斜杠）。栈是官方 Graphiti **v0.32.1**，数据库是 **relate-db 1.0.1**。官方 MCP 源码已被打过 Relate 补丁。不要把后端换成 Neo4j 或 FalkorDB，不要在本仓库里再实现一个 Graphiti 服务。 |
| C2 | Relate 对每个数据库文件只允许一个写入进程。本控制台禁止打开图文件，禁止 `import` relate/kuzu 驱动，禁止再拉起一个 `graphiti` / `graphiti_mcp` 进程去碰同一文件。写入只通过现有 MCP 的 `add_memory`。 |
| C3 | 控制台自己的 HTTP 只绑定 `127.0.0.1` 或 `::1`。拒绝 `0.0.0.0`、公网地址和任何非回环的 MCP URL。不要做内网穿透，不要把 UI 或 Graphiti 暴露到公网。 |
| C4 | 不做 Cypher 输入框。MCP 没有安全的只读 Cypher 工具；再开一个查询进程会撞上单写入者规则。官方 `get_status` 内部可能自己跑一条计数查询，那是已经持有连接的那个进程的事。本控制台只调用工具，不新开数据库会话。若 `get_status` 在 Relate 补丁上失败，记下失败，改用 `/health`、`initialize` 和一次只读 `get_episodes` 作为健康信号。 |
| C5 | 真实模式下的图永远是子图：由 `search_nodes`、`search_memory_facts`、`get_episodes`、`get_episode_entities` 装配。不是全图导出。这个限制要写在界面上，不能只写在文档里。 |
| C6 | 不提供「清空整张图」。禁止调用 `clear_graph`。工具白名单里不放它。 |
| C7 | 不展示、不记录密钥、API key、Bearer token、`.env` 赋值。日志先脱敏再显示。不要把 Graphiti 的 `.env` 读进界面。 |
| C8 | 不复制 Brusdeylins/graphiti-ui 或其他未授权社区 UI 的代码。2D/3D、侧栏、边的线型可以独立实现。graphiti-lens（Apache-2.0）只作为「有效/失效边应该能被看出来」的产品参考，不移植它的 Neo4j 查询。 |
| C9 | 不提交密钥、`.env`、证书、API key。许可证保持 MIT。 |
| C10 | 本环境是 Linux。可以准备 Mac 打包脚本，不可以声称生成了可用的 Mac DMG，除非真的在 macOS 上打出来了。 |

## 4. 非目标

- 不替换、不重启、不包装那四个 Agent。
- 不实现账号、权限、多用户、云同步。
- 不提供原生 Cypher、不提供全图浏览、不提供「导出整个数据库」。
- 不在 v1 做 `delete_episode`、`delete_entity_edge`、`clear_graph`、`build_communities`、`summarize_saga`、`add_triplet`。这些要么会级联删除，要么超出运维控制台的第一刀。以后若要做删除，必须单独确认，且仍然不能做清空全图。
- 不读取 Graphiti 的 `config.yaml` / `.env` 来猜测模型名。模型名只有两种合法来源：用户在设置里手填的展示用标签，或日志里已经是非密钥的 `LLM model:` / `embedder model:` 行。没有就显示「MCP 未提供」。
- 不在 Linux 上交叉编译一个假装能用的 DMG。
- 不把样例数据写成真实记忆。样例模式只存在于本进程内存。

## 5. 技术选型

### 5.1 决定

| 层 | 选择 | 理由 |
| --- | --- | --- |
| 语言 | TypeScript，严格模式 | 领域规则（脱敏、边状态、子图装配、MCP 解析）需要单测。UI 和桌面主进程共用同一套规则。 |
| UI | React 19 + Vite | 中文桌面界面，组件边界清楚。开发时用浏览器就能验收。 |
| 图 | `force-graph`（2D）和 `3d-force-graph`（3D），均为 MIT | 直接用命令式 API 画同一份 `graphData`，避免再包一层 React 适配。这是通用力导向库，不是 Graphiti UI 的移植。 |
| 本机服务 | Node 22 上的 Hono，只听回环地址 | 浏览器和 Electron 窗口都只访问这个本机 API。由它去连 MCP，页面拿不到 MCP 的原始密钥，也绕开 MCP 不给网页源站发 CORS 的问题。 |
| 桌面壳 | Electron | 主进程就是 Node，和 API 服务是同一份代码。窗口加载 `http://127.0.0.1:<port>`。`electron-builder` 以后在 macOS 上打 DMG。 |
| 测试 | Vitest | 领域模块和 Hono `app.request` 不需要图形界面。 |
| 包管理 | npm workspaces | 仓库目前没有锁文件偏好，npm 与 Node 22 匹配。 |
| 许可证 | 已有的 MIT | 新仓库已经声明 MIT，保持不变。 |

没有选 Tauri：MCP 客户端、日志脱敏和设置都是 TypeScript，再移植一份到 Rust 会拆成两套行为。Electron 让桌面壳和测试走同一条传输层。Tauri 仍然是以后可以替换的壳，但不是这一版的打包路径。

### 5.2 以后如何打 Mac DMG

DMG 只能在 macOS 上产生（`hdiutil`）。步骤写在阶段 4 的 `docs/PACKAGING.md`，脚本是 `npm run pack:mac`。

- 在 macOS 上：安装 Node 22 与 Xcode Command Line Tools，`npm ci`，`npm test`，`npm run build`，`npm run pack:mac`。产物在 `release/`，文件名形如 `Graphiti 共享记忆-*.dmg`。
- 代码签名和公证是可选项，用本机钥匙串或 `CSC_LINK` / `APPLE_ID` 等环境变量，不写进仓库。
- 在 Linux 上运行 `npm run pack:mac` 必须非零退出，并说明要换到 Mac。不得留下一个 0 字节或假的 `.dmg` 当作成功。

### 5.3 运行形态

```
浏览器或 Electron 窗口
        │  只访问 http://127.0.0.1:4177
        ▼
Hono 本机 API（白名单、脱敏、单写入者守卫）
        │  只访问回环 MCP
        ▼
已在运行的 Graphiti MCP  127.0.0.1:8765/mcp
        │  进程内唯一的 Relate 写入者
        ▼
relate-db 1.0.1 的图文件
```

开发时 Vite 绑在 `127.0.0.1:5173`，把 `/api` 代理到 `127.0.0.1:4177`。生产与 Electron 由 Hono 同时提供静态文件和 `/api`，不再开第二个可被局域网访问的端口。

环境变量 `GRAPHITI_UI_HOST` 只要不是 `127.0.0.1` 或 `::1`，进程拒绝启动。`GRAPHITI_UI_PORT` 默认 `4177`。

## 6. 架构与数据流

### 6.1 目录（实现必须遵守）

```
docs/PRD.md                 本文
docs/PACKAGING.md           阶段 4 才添加
packages/domain             纯函数：类型、脱敏、回环校验、工具白名单、边状态、子图装配、MCP 结果解析、样例数据
apps/server                 Hono API、MCP 客户端、进程探测、设置、日志
apps/web                    React 界面
apps/desktop                Electron 主进程与 electron-builder 配置
```

`packages/domain` 不发起网络请求，不读文件系统。方便单测，也避免 UI 私自打 MCP。

### 6.2 传输

页面只调用相对路径 `/api/*`。服务端持有 MCP 会话：

1. `POST /mcp`（无尾斜杠），`initialize`，协议版本先试 `2025-03-26`，若服务端拒绝再试 `2024-11-05`。实机上 `POST /mcp/` 返回 307，Location 是无尾斜杠的 `/mcp`。客户端在请求前把路径收成 `/mcp`，并且不跟随重定向。已保存的带尾斜杠地址因此不用重填。
2. 保存响应头 `mcp-session-id`（没有则按无状态服务器处理）。
3. 发送通知 `notifications/initialized`。
4. 后续 `tools/call` 串行，避免把同一个会话打乱。
5. 响应可能是 JSON，也可能是 `text/event-stream`。解析 SSE 的 `data:` 行，取 JSON-RPC 结果。
6. 工具结果优先用 `structuredContent`；否则解析 `content[].text` 里的 JSON；再否则保留文本。这两种位置都接受直接 payload，也接受再包一层的 `{ result: payload }`。外层已经带有 `facts`、`nodes`、`episodes`、`edges`、`uuid`、`fact`、`edge` 或 `status` 时不要拆开，避免把直接 payload 误当成信封。解开之后如果对象里有非空字符串 `error`，或者 `isError: true`，或者 JSON-RPC `error`，都当成失败。搜索失败必须返回错误，不能显示成空列表；写入失败不能显示成已入队。没有 `error` 的空 `facts` 数组仍是一次成功的空搜索。

超时：普通工具 20 秒，`add_memory` 20 秒（它入队后应立刻返回），`get_episode_entities` 30 秒。

### 6.3 工具契约（Graphiti MCP v0.32.1）

白名单以及本控制台会传的参数：

| 工具 | 用途 | 参数 |
| --- | --- | --- |
| `get_status` | 健康检查。失败不影响「进程活着」的判断 | 无 |
| `search_nodes` | 节点检索 | `query`（必填，禁止空串）, `group_ids`, `max_nodes`（1–50）, `entity_types`, `center_node_uuid` |
| `search_memory_facts` | 事实检索 | `query`（必填）, `group_ids`, `max_facts`（1–80）, `center_node_uuid` |
| `get_episodes` | 最近片段 | `group_ids`, `max_episodes`（1–30） |
| `get_episode_entities` | 用片段 UUID 取它产生的节点和边，用来补全子图端点名称 | `episode_uuids`（1–8 个）, `group_id` |
| `get_entity_edge` | 侧栏按 UUID 补一条边 | `uuid`, `group_id` |
| `add_memory` | 唯一的写入 | `name`, `episode_body`, `group_id`, `source`（`text`/`json`/`message`）, `source_description`。可选 `reference_time`（ISO-8601） |

`group_ids` 在官方服务端可以是字符串或数组。本客户端统一传字符串（单分组）。

`add_memory` 成功只表示已进入该进程的队列。抽取、消解、嵌入都在后台。同一 `group_id` 在服务端串行处理。界面文案必须是「已入队」，不能是「已写入图谱并可搜索」。

`POST /api/memory` 的可选字段 `referenceTime` 必须是 ISO-8601。服务端把它原样放进 MCP 的 `reference_time`。空字符串表示不传。无法解析的时间返回 400，并且不会调用 MCP。样例模式下，这个时间成为新事实的 `valid_at`，因此可以立刻看出尚未生效、当前有效或已失效。

### 6.7 精确跳转与来源追溯

页面不直接调 MCP。精确跳转走 `POST /api/graph`，在原有 `query`、`groupId`、`centerNodeUuid`、`limit` 之外可以带：

```json
{ "focus": { "kind": "fact", "uuid": "……" } }
```

`kind` 是 `fact`、`node` 或 `episode`。服务端仍用请求里的 `groupId`，不会改去默认分组。

- `fact`：搜索没有带回这条边时，再调 `get_entity_edge`。分组对不上就丢弃。响应里的边带完整 `episodes` 来源 UUID，并带 `temporal`。`focus.hiddenByDefault` 为真表示这条边的线型不是 `active`，默认「显示已失效边」会把它藏起来；结果里仍然有它，前端要按 UUID 打开侧栏并单独把它画出来。
- `node`：搜索和片段溯源都没有这个 UUID 时，样例按分组查找；实时模式在查询词非空时用 `center_node_uuid` 再搜一次。
- `episode`：除了子图默认的最近 8 条，再按这个 UUID 调用 `get_episode_entities`，把关联节点和边并进当前子图。正文只从 `get_episodes` 的可读窗口里找，最多 30 条。找到了放进 `focus.episode`（含原文、`created_at`、`source_description`）。找不到时 `focus.episode` 为 null，`focus.rangeNote` 说明可读范围，UUID 仍留在请求和相关边的 `episodes` 里。

没有 `focus` 时，响应里的 `focus` 为 null。片段溯源失败仍只记一笔说明，不让整张子图失败。

`POST /api/episodes/trace` 做双向追溯。请求 `{ "groupId", "uuids": ["……"] }`，至少 1 个、最多 40 个 UUID。`get_episode_entities` 按 8 个一批调用。

响应：

- `episodes`：这次能读到正文的片段，字段同 `MemoryEpisode`。
- `missing`：读不到正文的 UUID，顺序与请求一致，不丢弃。
- `rangeNote`：当前 MCP 可读范围的说明。
- `facts`：这些 UUID 关联的事实，每条保留全部来源 `episodes`，并带 `temporal`。
- `nodes`：这些事实的端点。
- `provenanceNote`：某一批 `get_episode_entities` 失败时的脱敏说明；成功时为空字符串。

`POST /api/query/facts` 的每条事实同样多一个 `temporal` 字段。事实对象上的 `episodes` 不做截断。

事实对象来自 `EntityEdge.model_dump`，字段至少包括：`uuid`, `name`, `fact`, `source_node_uuid`, `target_node_uuid`, `group_id`, `created_at`, `valid_at`, `invalid_at`, `expired_at`, `episodes`, `attributes`。可能没有端点名称。节点对象是 `NodeResult`：`uuid`, `name`, `labels`, `created_at`, `summary`, `group_id`, `attributes`。片段：`uuid`, `name`, `content`, `created_at`, `source`, `source_description`, `group_id`。

任何键名包含 `embedding`、`api_key`、`apikey`、`token`、`secret`、`password`、`authorization` 的字段，在离开服务端之前删除。

官方 `get_status` 的实现会在 **MCP 进程内部** 执行 `MATCH (n) RETURN count(n)`。Relate 补丁可能让它失败。本控制台调用它，但不依赖它来判断端口。失败时健康检查那一行显示错误摘要（先脱敏），整体状态仍可以是「MCP 已握手」。

### 6.4 启动与停止

默认不做进程管理。

- **探测**：TCP 连接 `127.0.0.1:8765`（端口随设置变化），再请求 `GET /health`。能用 `lsof` 时读监听进程的 pid 和命令名，只用于展示。读不到就空着。
- **启动**：仅当同时满足（1）端口上没有监听者（2）设置里保存了 argv 数组形式的启动命令。使用 `spawn`，`shell: false`。启动前再查一次端口，已占用就放弃。本控制台记下自己拉起的子进程 pid。
- **停止**：只能停止「这次由本控制台启动且 pid 仍匹配」的子进程。已经在跑的共享服务，停止按钮保持禁用，说明四个 Agent 还在用它。不要按端口去 `kill`。
- 启动命令不是必填。不配置时，启动按钮禁用，并写明原因。这是默认状态。

### 6.5 样例模式

设置项 `mode`：`live` 或 `sample`。默认 `live`。

- `live`：所有读写打到 MCP。MCP 不在时，页面是明确的未连接状态，写入按钮禁用。不要悄悄改成样例并假装保存成功。
- `sample`：使用 `packages/domain` 里的内存样例。顶部常驻横幅「样例模式：数据只在本进程内存里，不会写入 Graphiti」。样例写入只改内存，重启即失。样例数据用虚构的产品说明，不要拷贝任何真实个人图谱。

切回 `live` 不会把样例推送到 MCP。

### 6.6 设置

保存在用户数据目录的 `settings.json`（开发时为 `apps/server/data/settings.json`，已 gitignore）。字段：

```json
{
  "mcpUrl": "http://127.0.0.1:8765/mcp",
  "groupId": "main",
  "logFilePath": "",
  "startCommand": [],
  "mode": "live",
  "modelLabel": "",
  "embedderLabel": "",
  "embeddingDimensions": ""
}
```

校验：`mcpUrl` 必须是回环地址；`logFilePath` 若填写，必须是绝对路径，且文件名不能是 `.env` 或以 `.env` 结尾；`startCommand` 是字符串数组，最多 20 项；`mode` 只能是 `live` 或 `sample`。文件里出现密钥样式的值就拒绝保存。

`mcpUrl` 默认是 `http://127.0.0.1:8765/mcp`。保存成 `.../mcp` 或 `.../mcp/` 都可以；读出和发起 MCP 请求前都会收成无尾斜杠。非回环地址仍然拒绝。不要为了吃下 307 而跟随重定向。

## 7. 界面

中文。暖色纸面，不是通用紫蓝后台。左侧五个目的地：状态、查询、写入、日志、图谱。顶栏是产品名、连接状态、样例/实时标记。时间用 `Asia/Shanghai`，标注「北京时间」。

### 7.1 状态

- 服务卡片：是否在监听、pid（可空）、MCP 端点、分组、本控制台是否拥有该进程。
- 模型卡片：只显示已知的展示标签和 `get_status` 消息里能安全读出的数据库描述。未知就是未知。
- 健康检查：端口、`/health`、MCP `initialize`、工具列表是否包含白名单、`get_status`、一次 `get_episodes(max_episodes=1)`。每一行独立成功或失败。
- 若 `tools/list` 里存在 `clear_graph`，用一行字说明「服务端注册了该工具，本控制台不会调用」。
- 刷新按钮重新探测。不要自动轮询得比 15 秒更密；v1 可以只做手动刷新。

### 7.2 查询

三个页签：事实、节点、近期片段。

- 事实和节点：查询词、分组、条数、搜索。空查询不发请求。
- 片段：不需要查询词，按分组取最近 N 条。
- 每条结果可以「在图谱中查看」。这会切到图谱页，带上这次的分组、结果类型（`fact` / `node` / `episode`）和 UUID，调用 `POST /api/graph` 的 `focus`。非默认分组不能被改写成默认分组。事实详情列出全部来源 UUID，点开后走 `POST /api/episodes/trace`。

### 7.3 写入

字段：名称、正文、来源类型（text / json / message）、来源说明、`group_id`，以及可选的「事件发生时间」（北京时间，对应 `referenceTime`，留空则不传）。json 来源要能被 `JSON.parse`，否则在提交前拒绝。提交调用 `add_memory`。成功后按模式提示已入队或已写入样例，并提供「用该名称刷新图谱」的入口。失败要显示失败，不能显示成已入队。样例模式下按钮文案改为「写入样例」。

### 7.4 日志

两个来源，都先脱敏：

1. 本控制台操作日志（环形缓冲，约 400 条）：时间、动作、成功或失败、脱敏后的摘要。
2. 可选的外部日志文件：只读末尾约 200KB，按行脱敏。路径为空时不读。拒绝 `.env`。

界面说明脱敏规则，避免操作者以为原文就是 `[已隐藏]`。

### 7.5 图谱

见第 8 节。此页在阶段 3 之前可以是占位，占位要写明「阶段 3 才提供子图」，不能画一个假的实时全图。

## 8. 子图与视觉编码

### 8.1 装配算法

输入是一次用户意图（查询词可空、分组、可选的中心节点 uuid、要高亮的 uuid）。

1. 查询词非空时调用 `search_nodes` 与 `search_memory_facts`。中心节点 uuid 有值时作为 `center_node_uuid` 传入。这是「围绕该节点再检索」，不是邻居全量展开。
2. 调用 `get_episodes`。
3. 取这些片段的 uuid，最多 8 个，调用 `get_episode_entities`，把其中的节点和边并进来。
4. 合并：节点按 uuid 去重；边按 uuid 去重。边的端点如果还没有节点，放一个占位节点，名称用 uuid 前 8 位，`labels` 含 `Unresolved`，侧栏说明「这次结果里没有该节点的名称」。
5. 丢掉键名像嵌入或密钥的属性。
6. 上限：节点 80、边 120。超出时保留搜索命中，其次保留片段溯源，并在界面写「已截断」。

查询词为空时只做步骤 2–6，并说明这是最近片段带出来的邻域，不是全图。

从查询页跳转时带上分组、结果类型和 UUID，走 `POST /api/graph` 的 `focus`（见 6.7），不要只把高亮 uuid 交给下一次普通搜索。

### 8.2 边的三种线型

Graphiti 维护者对字段的定义（v0.32 讨论，PR 2175）是：

- `valid_at` / `invalid_at`：事实在真实世界里成立的区间。判断「现在是否成立」用 `invalid_at == null || invalid_at > now`。
- `created_at` / `expired_at`：Graphiti 何时记下或改写这条边。`expired_at` **不是**「事实已失效」。带有结束日期的边，哪怕结束日在未来，也可能在写入时就带上 `expired_at`。

因此：

| 状态 | 条件 | 线型 | 默认 |
| --- | --- | --- | --- |
| 仍有效 `active` | `invalid_at` 为空，或晚于现在 | 实线 | 显示 |
| 可能被取代 `superseded` | 已失效，且**当前已经画出来的子图**里还有另一条边：分组相同、方向相同（起点和终点都不对调）、关系类型 `name` 相同，并且它的 `valid_at`（没有则用 `created_at`）不早于这条边的 `invalid_at` | 虚线 | 隐藏，可打开 |
| 已撤回 `retracted` | 已失效，且当前子图里没有满足上一条的边 | 点线 | 隐藏，可打开 |

这只是提示，不是数据库里的「已被取代」或「撤回」标志。反向边、另一分组、另一种关系类型都不算。替代边若没被这次结果留下（搜索没返回，或被节点/边上限截掉），这条边画成点线，不能靠被截掉的边把它标成可能被取代。图例和侧栏要用「可能被取代」，不要写成已经确定被取代。领域模块导出 `EDGE_STATE_LABEL`。

边是否画成失效只看 `invalid_at`。`expired_at` 单独出现不改变线型，也不单独把时间状态标成已失效。

查询结果和图谱边上的 `temporal` 使用同一套规则，文案在 `TEMPORAL_LABEL`：

| `temporal` | 条件 | 文案 |
| --- | --- | --- |
| `pending` | `invalid_at` 还没到，且 `valid_at` 晚于现在 | 尚未生效 |
| `current` | `invalid_at` 为空或晚于现在，且 `valid_at` 为空或不晚于现在 | 当前有效 |
| `expired` | `invalid_at` 已到或已过 | 已失效 |

`valid_at` 在未来时，线型仍可以是实线（因为还没有 `invalid_at`），时间文案是「尚未生效」。

不要用 `expired_at` 单独决定线型。

### 8.3 交互

- 2D 与 3D 使用同一份已装配数据。3D 只在切到 3D 时挂载。
- 点击节点或边打开右侧栏：名称、标签、摘要、时间、事实原文、有效期、`TEMPORAL_LABEL`，以及全部来源 UUID。能读到的来源点开后显示原文、时间和来源说明；读不到的保留 UUID 并显示 `rangeNote`。从查询跳到一条 `focus.hiddenByDefault` 的边时，即使「显示已失效边」关着，也要打开这条边的侧栏并把它留在图上。
- 类型筛选来自当前子图里出现的 `labels`，外加一组稳定配色（Entity、Person、Location、Object、Event、Document、Preference、Procedure、Requirement、Topic、Unresolved）。没出现的类型不必占一排禁用框；出现过的都可开关。关掉某类型时，隐藏该类型节点，以及因此失去端点的边。
- 「显示已失效边」默认关。
- 搜索框在当前子图里定位名称或事实（不重新请求）。回车或「定位」把相机移到命中节点。这和顶栏的「重新检索」不同，后者才打 MCP。
- 侧栏「以此为中心再检索」用该节点 uuid 作为 `center_node_uuid`，查询词用节点名称，把新结果合并进当前子图。
- 写入成功后的刷新入口重新跑装配。抽取未完成时结果可以不变，提示保留。

### 8.4 必须一直可见的限制说明

图谱页有一行固定说明：「这是搜索结果和最近片段拼出来的子图，不是整张 Relate 图。没有只读 Cypher，也不能为了画全图再开一个数据库进程。」

## 9. 安全与脱敏

在写入日志、返回 API、渲染之前，对字符串做替换：

- `KEY`、`TOKEN`、`SECRET`、`PASSWORD`、`CREDENTIAL`、`AUTHORIZATION` 的环境变量赋值（`NAME=value` 或 `NAME: value`）整段值换成 `[已隐藏]`。
- `sk-` 开头的长令牌、`Bearer ` 后的令牌、`api_key=` / `api-key:` 的值。
- 看起来像 PEM 的块。

替换不区分大小写。已经是 `[已隐藏]` 的不再嵌套。单测覆盖这些形式，以及「普通句子里的等号不被误伤」。

操作日志不记录 `episode_body` 全文时可记录长度和名称；若记录正文，也走同一脱敏函数。错误对象若带上了环境变量转储，同样脱敏后再给前端。

本机 API 不做 CORS 反射。不提供代理任意 URL 的接口。`/api/tools/call` 即使被直接请求，也只能打白名单里的工具名。

## 10. 分阶段计划

每个阶段一个 git 提交，提交说明里带阶段号。一个 PR 可以包含多阶段，但提交历史必须能按阶段回看。不要把半成品阶段和完成的阶段揉进同一个提交。做不完就停在上一阶段的退出标准上，并改 `README.md`。

### 阶段 1 — 规格、脚手架、应用壳、回环绑定

**进入：** `main` 上只有 MIT 许可证和占位 README。

**范围：**

- 本文档进仓库。
- npm workspaces、TypeScript、Vitest、`.gitignore`。
- `packages/domain` 先包含回环 URL 校验和脱敏（脱敏的完整单测可以在阶段 1 就写好，阶段 2 接着用）。
- `apps/server` 启动时强制回环，提供 `GET /api/health`（本控制台自己的健康，不是 Graphiti 的）。
- `apps/web` 应用壳：五个导航、顶栏、图谱占位、连接状态为「未探测」。样式成型，中文。
- Vite `server.host` 与预览 host 都是 `127.0.0.1`。
- README 写明如何安装、测试、启动，以及这一阶段还没有 MCP。

**不做：** 不连真 MCP，不画图，不打 DMG。

**退出：** `npm test` 与 `npm run typecheck` 通过。单测证明非回环 URL 被拒绝、服务监听地址是回环。浏览器能打开壳并在五个目的地之间切换。

**验收：**

- [ ] 把 `GRAPHITI_UI_HOST=0.0.0.0` 喂给启动函数时抛错，且不会 `listen`。
- [ ] `http://10.0.0.8:8765/mcp/` 被 `assertLoopbackUrl` 拒绝。
- [ ] `http://127.0.0.1:8765/mcp/` 与 `http://localhost:8765/mcp/` 通过。`localhost` 只接受这一字面量，不做 DNS 解析后再判断。
- [ ] 页面没有「清空图谱」，没有 Cypher 输入框。

### 阶段 2 — 运维控制台

**进入：** 阶段 1 已退出。

**范围：**

- MCP 客户端（JSON 与 SSE、会话头、串行队列）。
- 状态页的探测与健康检查。
- 查询三页签、写入、日志与脱敏展示。
- 设置的读写和校验。
- 启动/停止的守卫（默认不启动；不杀外来进程）。
- 样例模式，含内存版的搜索、片段、写入。
- 工具白名单单测：`clear_graph` 返回 403，不发出网络请求。
- 用一个本机假 MCP 做服务端集成测试，不断言真实的 8765。

**不做：** 不画 2D/3D。图谱页仍是占位，但查询结果上的「在图谱中查看」可以先把查询词记到前端状态，等阶段 3 接上。不要做成死按钮却没有任何状态。

**退出：** 假 MCP 测试覆盖 initialize、搜索事实、`add_memory` 入队文案、脱敏日志。样例模式在浏览器里能完成查询和写入。真实 MCP 不在时，live 模式展示未连接且不能写入。

**验收：**

- [ ] `clear_graph`、`delete_episode`、`delete_entity_edge` 被拒绝。
- [ ] 日志样例 `OPENAI_API_KEY=sk-test-secret` 显示为 `OPENAI_API_KEY=[已隐藏]`。
- [ ] 端口已被占用时，配置了启动命令也不会 `spawn`。
- [ ] 停止按钮在「进程不是我们启动的」时不发送 kill。
- [ ] `add_memory` 的成功文案含「入队」或等价表述，不含「已可搜索」。

### 阶段 3 — 子图可视化

**进入：** 阶段 2 已退出。

**范围：**

- `assembleSubgraph` 与 `classifyEdge` 的单测，覆盖：未来 `invalid_at` 仍视为有效、`expired_at` 单独出现不视为失效、取代与撤回的启发式、占位节点、去重、截断。
- 图谱页 2D/3D、侧栏、类型筛选、失效边开关、子图内定位、以节点为中心再检索、从查询结果跳转、写入后的刷新入口。
- 固定的子图限制说明。
- 样例数据要包含三种边，以便没有真实 MCP 时也能验收线型。

**不做：** 不增加全图导出，不增加 Cypher。

**退出：** 领域单测通过。浏览器在样例模式下能完成：打开图谱、看见实线/虚线/点线（打开失效边之后）、点击节点看到侧栏、关掉一个类型后面上的对应节点消失、从查询页跳转后高亮、2D 与 3D 切换不丢数据。

**验收：**

- [ ] `invalid_at` 在未来且 `expired_at` 已设置 → `active`。
- [ ] `invalid_at` 在过去，且当前子图里有同分组、同方向、同关系类型、时间不早于它的边 → `superseded`（文案「可能被取代」）。反向、异组、异类型或被截掉的边不算。
- [ ] `invalid_at` 在过去且没有替代边 → `retracted`。
- [ ] 装配结果里没有 `fact_embedding` / `name_embedding`。
- [ ] 界面文字说明这不是全图。

### 阶段 4 — Mac 打包准备

**进入：** 阶段 3 已退出。若时间不够，允许在阶段 2 之后先做阶段 4 的文档和脚本，但 PRD 状态里要写明图谱未做。默认顺序仍是 3 然后 4。

**范围：**

- Electron 主进程：启动回环服务，打开窗口，窗口关闭时关掉自己启动的服务。不在主进程里打开 Relate。
- `electron-builder` 的 mac 目标为 `dmg`，应用名「Graphiti 共享记忆」。
- `npm run pack:mac`：`darwin` 才调用 builder；其他平台退出码 1，stderr 说明原因。
- `docs/PACKAGING.md`：Mac 前置条件、命令、签名变量、产物路径、Linux 不能打 DMG 的原因。
- README 链到该文档，并写明本仓库的 CI/云主机没有附带 DMG。

**不做：** 不在 Linux 上运行成功的 DMG 构建。不提交 `release/`。

**退出：** `pack:mac` 在本机 Linux 上失败且信息明确。文档足够让另一台 Mac 接手打包。`npm test` 仍然通过。

**验收：**

- [ ] 仓库里没有 `.dmg` 文件。
- [ ] 文档没有「已在本环境生成 DMG」之类的句子。
- [ ] Electron 加载的 URL 主机是 `127.0.0.1`。

## 11. 风险

| 风险 | 处理 |
| --- | --- |
| Relate 补丁后的 MCP 与官方 v0.32.1 工具参数不完全一致 | 客户端按本文参数调用。多出来的字段忽略。缺少工具时，健康检查把该行标为失败，其他功能继续。不要为了兼容去直连数据库。 |
| `get_status` 内部 Cypher 在 Relate 上失败 | 视为该检查失败，不重试、不改用第二条连接。 |
| `add_memory` 异步，用户以为坏了 | 文案和刷新都强调入队。不做自动狂刷。 |
| 搜索不返回端点名称 | 占位节点 + `get_episode_entities` 补名。补不到就保持占位。 |
| 子图启发式把「被取代」画成「已撤回」 | 图例写明限制。不要再加一次全图查询去「修正」。 |
| SSE 与 JSON 两种 MCP 响应 | 客户端两种都解析。集成测试至少覆盖 JSON；SSE 用一条夹具单测。 |
| 操作者填了启动命令，和已有服务赛跑 | 占用即放弃，`shell: false`，只杀自己的子进程。 |
| 日志文件其实是 `.env` 的拷贝 | 路径规则拒绝 `.env`；即便漏过，脱敏仍会抹掉赋值。 |
| Electron 在无显示的 Linux 上起不来 | 验收用浏览器打 Vite。桌面壳以「窗口 URL 正确、打包脚本行为正确」为准。 |
| 社区 UI 的实现看起来省事 | 禁止复制。缺交互就按本文自己写。 |

## 12. 接手说明

1. 读 `README.md` 的当前进度，找到第一个未完成阶段。
2. 从该阶段的进入标准开工，做完就单独提交并推送，更新 README。
3. 跑 `npm test` 和 `npm run typecheck`。动过界面就在浏览器里按该阶段验收清单点一遍。
4. 不要连接非回环地址，不要调用 `clear_graph`，不要新增数据库驱动。
5. 真实的 `127.0.0.1:8765` 可能不存在。用样例模式和假 MCP 验收。有真实服务时只做只读探测和明确的手工写入，不要清空数据。
6. 打包阶段若在 Linux 上，停在文档和失败脚本即可。

## 13. 参考

- Graphiti v0.32.1：`https://github.com/getzep/graphiti/releases/tag/v0.32.1`
- MCP 工具实现：`mcp_server/src/graphiti_mcp_server.py`（该标签）
- 响应类型：`mcp_server/src/models/response_types.py`
- 边的时间字段：`graphiti_core/edges.py` 中 `EntityEdge` 的 `valid_at`、`invalid_at`、`expired_at`
- 力导向库：`force-graph`、`3d-force-graph`（MIT）
- 本仓库许可证：根目录 `LICENSE`（MIT）

## 14. 截至某日、收藏查询与复制证据

这一节是已加载结果上的查看能力。它不新开数据库会话，也不把日期当成另一次全量 MCP 查询。

### 14.1 截至某日

查询列表和当前子图可以选一个公历日期。该日期表示北京时间当天 23:59:59.999，不是浏览器本地时区的午夜，也不是再调用 `search_memory_facts`。

对已经在内存里的每条事实，沿用 `temporalPhase`，只是把「现在」换成这个截止时刻：

| 状态 | 条件 | 截至某日的文案 |
| --- | --- | --- |
| `pending` | `invalid_at` 还没到，且 `valid_at` 晚于截止时刻 | 尚未生效 |
| `current` | `invalid_at` 为空或晚于截止时刻，且 `valid_at` 为空或不晚于截止时刻 | 当时有效 |
| `expired` | `invalid_at` 等于或早于截止时刻 | 已失效 |

`invalid_at` 为空、空白或无法解析时，不把它当成已失效。`invalid_at` 正好等于截止时刻时，不再算当时有效。`expired_at` 不参与。子图上的线型仍用 `classifyEdge`，兄弟边只来自当前已经加载的边；时间状态改成截止时刻上的结果。未选日期时，列表和子图保持原样。

样例里有一条固定的日期窗事实，关系名 `DATE_WINDOW`，分组 `main`。`valid_at` 是北京时间 2026-03-01 00:00，`invalid_at` 是北京时间 2026-07-01 00:00，`expired_at` 早于生效日。截至 2026-02-28、2026-04-15、2026-07-01 分别是尚未生效、当时有效、已失效。常量是 `SAMPLE_DATE_WINDOW`。

### 14.2 收藏与证据

收藏保存查询词、分组、条数、可选的中心节点，以及截至日期、要留下的时间状态、是否显示已失效边、关掉的节点类型。重跑先用这些查询参数再请求一次原来的接口，日期和类型筛选仍作用在返回结果上，不写进 MCP 参数。相同的查询和筛选再保存一次会更新原记录，而不是堆成两条。

收藏的序列化版本是 1，浏览器键名 `graphiti-ui.saved-queries.v1`。领域模块只提供读写接口，不写文件。页面使用 `localStorage`。不要把收藏放进 `settings.json`，也不要提交到仓库。查询词、名称、分组和类型名若像密钥，拒绝保存。解析时丢掉 `apiKey`、`mcpUrl`、`startCommand` 以及其他未声明字段。

复制证据把当前事实写成一段中文：事实原文、关系名、事实 UUID、分组、时间状态、生效和失效时间、能对上的来源 UUID 和原文摘要。摘要先脱敏再截断。不写入属性、嵌入、启动命令、日志路径或密钥。事实正文里如果出现密钥，按现有脱敏规则变成 `[已隐藏]`。

### 14.3 页面接入

组件已经放在 `apps/web/src/p2/`，当前没有改查询页和图谱页。P0 前端合并后这样接：

1. 查询页在 `/api/query/facts` 返回之后，用 `filterFactsAsOf(facts, asOfDate, phases)` 得到要显示的列表。请求体仍然只有查询词、分组和条数。
2. 图谱页在已有 `subgraph` 上调用 `filterSubgraphAsOf`，不要为了截至日期再打 `/api/graph`。未选日期时，原来的「显示已失效边」继续生效；选了日期之后，以这一天的时间状态为准。
3. `SavedQueryList` 的 `onRerun` 收到收藏后，用 `replaySavedQuery(saved).request` 再跑原来的搜索或图谱装配，然后 `applySavedView(saved, { facts, subgraph })`。
4. `CopyEvidenceButton` 接收当前可见的事实或边，以及这次结果里已有的片段。不要把设置对象传进去。

## 15. 写入回执与更正记忆

`add_memory` 仍然只表示进入队列。控制台在本地再留一条回执，用来追踪这次提交后来有没有变成片段。回执不写进仓库，开发时落在 `apps/server/data/receipts.json`（该目录已忽略）。写入前先脱敏，文件里不放密钥。

回执状态只有三种：

| 状态 | 何时 |
| --- | --- |
| 已入队 | `add_memory` 正常返回。抽取还没完成，所以还不能当成已经出现在图里。 |
| 已找到对应片段 | 同一分组里恰好有一个片段带有这次的提交标识。 |
| 暂未确认 | 请求超时。可能已经入队，也可能没有。 |

提交标识是每次写入新生成的 UUID，放在 `source_description` 开头（`submission:<uuid>`），避免 300 字截断把它切掉。名称只用于展示。两条同名记忆必须能分开追踪。只靠名称相同、标识出现在别的分组、或同一个标识同时出现在多条片段上，都不把状态改成「已找到对应片段」。

请求超时不自动再调用 `add_memory`。界面和接口提供「查一下是否已提交」，用 `get_episodes` 做一次只读核对。工具结果里的非空 `error` 仍由公共解析层当成失败，这种失败不记成已入队。

更正从一条已有事实开始，带入原事实、分组和来源。操作者改完正文后，仍通过现有 `add_memory` 提交，可选 `referenceTime` 照旧传给 `reference_time`。不新增删除或覆盖工具，不调用 `clear_graph`。更正回执保存原事实快照；对照视图一边是原事实（能重新读到边时用当前的 `invalid_at` 判断是否已失效），另一边是按提交标识关联到的片段，以及 `get_episode_entities` 抽出的结果。

`POST /api/memory` 在原有字段上增加回执。成功时多返回 `receipt`。超时返回 504，`checkHint` 为「查一下是否已提交」，`resubmitted` 为 false。`GET /api/receipts` 列出本地回执。`POST /api/receipts/:submissionId/check` 只读核对。`GET /api/receipts/:submissionId/comparison` 返回并排对照。样例模式走同一套回执，数据仍只在本进程内存里的样例图上，不会发到 MCP。

界面组件在 `apps/web/src/receipts/`：回执面板、更正表单、「发起更正」按钮、并排对照。时间用 `Asia/Shanghai`，并标注「北京时间」。这些组件尚未接到现有写入页和事实详情侧栏，避免和并行的前端改动互相覆盖。

## 16. 记忆活动流

活动流替代「近期片段」那种平铺列表，但查询页的现有片段页签不动。左侧导航在「查询」和「写入」之间增加「活动」，渲染 `apps/web/src/activity/ActivityPage.tsx`。预览入口仍是 `apps/web/activity.html`（`apps/web/vite.activity.config.ts`，只绑 `127.0.0.1:5174`）。

### 16.1 列表

`POST /api/activity`，请求 `{ groupId, sourceId, limit }`。`sourceId` 为空或 `all` 表示不按来源收窄。`limit` 只截断返回的条目，不改变来源计数；缺省和上限都是 30。

实时模式调用 `get_episodes`（该分组最近最多 30 条）。样例模式不调用 MCP，使用 `createActivitySample()` 里的 4 条抽查片段，不并进查询页那份样例记忆。

排序键是片段的 `created_at`（入库时间），从新到旧。缺失或无法解析的时间放在最后，再按 UUID 稳定排序。界面用 `Asia/Shanghai`，并写明「北京时间」。这不是全库时间线。

分组按 `group_id` 精确筛选。来源筛选用映射后的 `source.id`。筛来源之后，响应里的 `sources` 仍是这个分组窗口里的全部来源，方便继续切换。

### 16.2 来源映射

映射表在 `packages/domain/src/sourceMap.ts` 的 `SOURCE_RULES`。算法只做 trim 后的全文相等，页面组件不写这些字符串，也不做前缀或包含判断。对不上的一律是「来源未知」，多条未识别来源在筛选项里合并成一项，每条片段上仍保留原文。

抽查到的 `source_description` 都不是 Agent 名称，固定映射为来源类别：

| source_description（原文） | 类别 |
| --- | --- |
| `local-agent-migration import-ready` | 手动导入 |
| `共享记忆-可导入事实草稿.md (2026-11-30)` | 手动导入 |
| `graphiti-memory self-test` | 自检 |

两条「手动导入」的筛选项仍然分开，因为来源说明不同。片段标题不是来源说明：`共享记忆导入 1. 人与偏好`、`共享记忆导入 2. 机器与网络`、`共享记忆导入 4. 助手对照`、`graphiti-selftest-41d39089` 如果出现在 `source_description` 里，按未确认处理，显示「来源未知」。

主人列出的 Agent 名称（Ori、钉钉助手、抖音采集助手、拼多多耗材采集助手、Grok 承接助手、生图助手、信息收集助手、人话bot、开发运维助手、NAS 整理助手、给对象做程序用的·任务队列工具、Codex、Claude）只有在 `source_description` 与名称完全一致时才显示为该 Agent。抽查样本里还没有这些字符串，样例不用它们。要让一条不同的来源说明显示成某个 Agent，在设置里保存别名（第 18 节），不要把用户映射写进本文件。内置表仍只在确认了新的默认种子时加一行。

没有用户别名时，本节约定不变：两条「手动导入」因为 id 不同，筛选项仍然分开。

### 16.3 从片段看事实

点开一条调用 `POST /api/activity/trace`，请求 `{ groupId, episodeUuid }`。实时模式复用已有的 `traceEpisodes`（`get_episodes` 加 `get_episode_entities`）。样例模式在活动流样例里查找。

- 读到正文：显示正文。
- 片段在可读窗口里但正文为空：保留完整 UUID，说明这次只读到名称、入库时间、分组和来源说明。
- 片段不在 `get_episodes` 最近 30 条里：UUID 原样留在 `episodeUuid`，说明可读范围（`EPISODE_RANGE_NOTE`）。关联事实如果 `get_episode_entities` 返回了，仍然列出。
- 事实的 `source_node_uuid` 和 `target_node_uuid` 不截断。端点名称只在这次返回的节点里查找。没有名称，或名称只是 UUID 前 8 位的占位时，名称留空，并写明 UUID 保持完整。

样例的 4 条正文留空，就是为了走「读不到正文」这条。关联事实是虚构的演示句子，不是这些导入的真实内容。样例入库时间只用于排序。

### 16.4 样例里的四条

都在分组 `main`：

| 名称 | source_description | 样例入库时间（UTC） |
| --- | --- | --- |
| graphiti-selftest-41d39089 | `graphiti-memory self-test` | 2026-11-30T10:15:00.000Z |
| 共享记忆导入 4. 助手对照 | `共享记忆-可导入事实草稿.md (2026-11-30)` | 2026-11-30T08:40:00.000Z |
| 共享记忆导入 2. 机器与网络 | `local-agent-migration import-ready` | 2026-11-30T06:05:00.000Z |
| 共享记忆导入 1. 人与偏好 | `local-agent-migration import-ready` | 2026-11-30T03:20:00.000Z |

上表按活动流的显示顺序排列。「共享记忆导入 2. 机器与网络」的事实起点不在样例节点里，用来看完整 UUID。活动流不改查询页、图谱页、`styles.css`、`apps/web/src/p2/` 或 `apps/web/src/receipts/`。导航只在 `App.tsx` 增加「活动」一项。

## 17. 记忆检索测试

这一节用来核对「同一句查询、同一个分组、同一个 Top K」还会不会把预期事实带回来。它只读，复用现有的事实查询，不新开数据库会话，不调用 `clear_graph`，也不连接一个另写的 MCP 查询。

### 17.1 用例

查询页每条事实结果上有「设为预期命中」。按下后记下这次搜索的查询词、分组、Top K（当次 `limit`）和事实 UUID。查询词或分组若像密钥，按收藏查询的规则拒绝保存。

同一查询词、分组和 Top K 合并成一条用例，把 UUID 追加到预期列表；已经在列表里的不重复。可以取消某一条预期，也可以删掉整条用例。预期被拿光时，这条用例一起删掉。改 Top K 时，如果已经有同一查询词和分组的那一档，预期并进那一条。

入口在左侧导航，紧挨「查询」，名称是「检索测试」。

### 17.2 重跑

「重跑全部用例」对每一条用例再查一次事实。样例模式走 `SampleMemory.searchFacts`，实时模式走 MCP `search_memory_facts`。参数仍由 `buildFactQuery` 生成，和 `POST /api/query/facts` 是同一条路径。不把截至日期写进这次查询。

一条用例请求失败时，其余用例继续跑。整次重跑仍返回 200，失败写在对应用例上。直接调用 `POST /api/query/facts` 时，同样的失败仍是 502。

### 17.3 命中、漏召回和请求失败

排名从 1 开始，按这次返回列表里的位置计算。界面上的「漏召回」就是这里的未命中，存储值仍是 `miss`。预期排除、核对时间和决策层见第 21 节。

| 结果 | 条件 | 当前排名 |
| --- | --- | --- |
| 命中 | 该 UUID 出现在返回列表里，且名次不超过 Top K | 1 基名次 |
| 漏召回 | 请求成功，但该 UUID 不在 Top K 内 | 空 |
| 请求失败 | MCP 超时或其他查询失败（`McpCallError`，事实接口上是 502） | 空。整条用例的预期都标成请求失败，不把它们记成漏召回 |

上次排名取上一次跑完（命中或漏召回）的名次。漏召回的名次是空的，也算跑完。若上一次是请求失败并且没有名次，就再往前找最近一次有名次的结果。第一次跑，上次排名为空。请求失败不会改写这个上次排名。

点一条结果打开该事实和来源：走现有的 `GraphIntent` / `onOpenGraph`，`focus.kind` 为 `fact`，来源仍用 `POST /api/episodes/trace`。UUID 完整显示，不截断。时间用 `Asia/Shanghai`，并标注「北京时间」。

### 17.4 持久化

用例和上次跑完的结果写在 `retrieval-tests.json`，与 `settings.json`、`receipts.json` 同一目录。`createRuntime` 用 `GRAPHITI_UI_DATA`，没有时用进程工作目录下的 `data/`。开发时服务从 `apps/server` 启动，所以文件是 `apps/server/data/retrieval-tests.json`（该目录已忽略）。写入方式和回执一样：临时文件再改名，解析时丢掉未声明字段，文件模式 `0o600`。不放进浏览器 `localStorage`，也不提交到仓库。返回给页面的内容先走 `stripSensitive` / `redact`。

### 17.5 样例

不要改动原有样例事实的相对顺序。另外加一小簇只会被「检索探针」命中的事实，顺序稳定，常量是 `SAMPLE_RETRIEVAL_RANK`。分组 `lab` 里原有的 `SAMPLE_LAB_FACT` 用来核对非默认分组。

`SampleMemory.searchFacts` 对查询词「（样例）MCP 超时」（`SAMPLE_MCP_TIMEOUT_QUERY`）抛出超时类 `McpCallError`。因此样例模式下，`POST /api/query/facts` 和重跑都会走请求失败，不需要连接 `127.0.0.1:8765`。

## 18. 来源别名设置

活动流的默认来源仍是第 16 节的 `SOURCE_RULES`。这一节让操作者把多条不同的 `source_description` 归到同一个自己认得的 Agent，并且筛选也收成一项。不改查询页、图谱页、写入页、检索测试页，也不改顶栏。

### 18.1 页面

左侧导航在「图谱」之后增加「设置」，渲染 `apps/web/src/settings/SourceAliasPage.tsx`。`App.tsx` 只增加这一项目的地和对应图标。样式沿用现有暖色纸面变量，不改 `styles.css`。活动流页面继续只显示接口返回的标签和筛选项，不在组件里写映射表。

页面先列当前分组里实际出现过的来源说明，再列已经有映射、但这次窗口里还没出现的项。后者包括用户保存过的别名，以及内置 `SOURCE_RULES` 里还没出现的种子。片段标题不是来源说明。像密钥的说明不列出来。

样例模式用 `createActivitySample()` 里已有的片段，不另造一套记忆，也不调用 MCP。实时模式和活动流用同一次取段：`get_episodes`，该分组最近最多 30 条。不新写 MCP 查询，不连接 `127.0.0.1:8765` 以外的端点，也不为了列来源再开数据库。

### 18.2 映射与筛选

每一行可以填一个 Agent 名称并保存。多条不同的来源说明填成同一个名称后，活动流里只出现这一个筛选项；选中后，这些说明下的片段都在列表里，标签是这个 Agent 名称。

也可以取消映射。取消之后，这条说明显示「来源未知」，即使内置规则本来认它。没有别名、也对不上内置规则的说明，仍是「来源未知」。多条未识别说明继续并成一个「来源未知」筛选项，每条片段上仍保留原文。

匹配只做 trim 之后的全文相等，不做前缀或包含。`desk-note-extra` 不会因为前面像 `desk-note` 就被归到同一个 Agent。Agent 名称本身只有在 `source_description` 与名称完全一致时，才由内置规则自动当成该 Agent。其余说明要靠用户保存的别名。别名如果填的名称和某条内置 Agent 规则的说明、标签都完全一致，筛选项沿用那条规则的 id，因此能和「说明原文就是这个名称」的片段出现在同一项里。其他名称的筛选项 id 是 `alias:` 加上这个名称。

内置规则是默认种子。没有用户别名时，两条「手动导入」仍然因为 id 不同而分成两个筛选项。这是第 16 节的默认契约，本功能不改它。用户别名优先于内置规则，并且不写回 `sourceMap.ts`。

保存之后，同一进程里的下一次 `POST /api/activity` 和 `POST /api/activity/trace` 就用新映射。不用重启进程。活动流页面在重新打开时读取这次结果。入库时间的展示不变，仍是北京时间（Asia/Shanghai）。

### 18.3 持久化

别名写在 `source-aliases.json`，和 `settings.json`、`receipts.json` 同一目录。`createRuntime` 用 `GRAPHITI_UI_DATA`，没有时用进程工作目录下的 `data/`。开发时服务从 `apps/server` 启动，所以文件是 `apps/server/data/source-aliases.json`（该目录已忽略）。

文件形如 `{ "version": 1, "aliases": [{ "sourceDescription": "……", "agentName": "……" }] }`。`agentName` 为 null 表示明确取消映射。写入方式和回执一样：临时文件再改名，模式 `0o600`。解析时只留下 `sourceDescription` 和 `agentName`，丢掉 `apiKey`、`token`、`password`、`startCommand` 以及其他未声明字段。不放进浏览器 `localStorage`，也不提交到仓库。

来源说明最长 300 字，Agent 名称最长 80 字，都不能换行。来源说明或 Agent 名称若像密钥（现有 `redact` 会改写），拒绝保存，文件里不留下这份输入。返回给页面的目录和活动流先走 `stripSensitive` / `redact`。

### 18.4 样例里怎么看

先在状态页把模式改成「样例」，或直接让设置里的 `mode` 为 `sample`。打开「设置」。样例窗口里能看到两条不同的来源说明：

| source_description | 默认显示 |
| --- | --- |
| `local-agent-migration import-ready` | 手动导入 |
| `共享记忆-可导入事实草稿.md (2026-11-30)` | 手动导入 |

把这两行的 Agent 名称都填成同一个名字，例如「导入助手」，分别保存。回到「活动」。筛选器里这两条来源收成「导入助手」一项；选中后，这两条说明下的片段都在，标签是「导入助手」。`graphiti-memory self-test` 仍是「自检」，不跟着并进去。

再把名称改成别的，或对其中一行按「取消映射」。不用重启。回到活动流，标签和筛选项已经换成新的结果；取消的那一条回到「来源未知」。前缀只多了一截的说明不会被算进这一项。

### 18.5 备份与恢复

设置页的来源别名一节可以导出、再从本机 JSON 导入。导出和读文件都在浏览器里完成。请求只提交映射文档、对照版本和勾选过的冲突，不提交本机路径，服务器也不按路径读文件。

导出的文件与 `source-aliases.json` 相同：`{ "version": 1, "aliases": [{ "sourceDescription": "……", "agentName": "……" }] }`。里面只有映射。`agentName` 为 null 表示取消映射。也接受不带 `version` 的 `{ "aliases": [...] }`，以及别名数组本身。`version` 不是 1 时整份文件拒绝，已保存的映射不变。

导入先预览：

| 结果 | 条件 | 写入 |
| --- | --- | --- |
| 将新增 | 已保存的映射里没有这条来源说明 | 写入 |
| 与已保存相同 | 来源说明和 Agent 名称都全文相等 | 不改 |
| 与已保存冲突 | 来源说明相同，Agent 名称不同 | 默认保留已保存的名称。勾选后才改成文件里的值 |
| 不会写入 | 格式不对，或来源说明、Agent 名称像密钥 | 这一行不写入 |

比较沿用第 18.2 节：trim 之后全文相等，不做前缀或包含。同一文件里同一条说明出现多次时，以最后一条有效映射为准。

`POST /api/source-aliases/import` 在写锁里核对 `baseRevision`。版本已经变了就返回 409，不写入。调用方重新预览后再导入。无法识别的行不会进入别名本；如果合并后超过 200 条，整次导入拒绝，已保存的数据不变。写入方式仍是临时文件再改名，模式 `0o600`。

### 18.6 备份的样例

1. 状态页把模式改成「样例」。打开「设置」。
2. 把 `local-agent-migration import-ready` 保存为「旧助手」。点「导出映射」，得到 `source-aliases.json`。
3. 在文件里把这一条的 Agent 名称改成「新助手」，保留一条完全相同的映射当作重复，再加一条新的来源说明。另放一条像密钥的说明，例如 `sk-abcdefghij`。
4. 用「从文件导入」选这个文件。预览里应同时看到将新增、与已保存相同、与已保存冲突、不会写入。先不要勾选冲突，点「写入映射」。
5. 打开「活动」。`local-agent-migration import-ready` 仍显示「旧助手」。新映射如果对得上样例里的来源说明，标签会换成文件里的名称。密钥不会出现在设置或活动里。
6. 再导入一次，勾选那条冲突，写入。回到活动，这一条的标签变成「新助手」。未勾选过的其他冲突仍保持原名。
7. 选择一份不是 JSON 的文件，或把 `version` 改成 2。页面说明没有写入，已保存的映射不变。

## 19. 待核对的记忆

这一节在已经加载的事实里找出可能冲突、可能重复的一组，让操作者并排看完再决定。它不新开数据库会话，不为核对再发一套不同的全量 MCP 查询，也不自动合并、不自动改写。查询页用当次 `POST /api/query/facts` 的结果；图谱页用当前子图里已经画出的边。来源仍走 `POST /api/episodes/trace`。点开一条事实仍走现有 `GraphIntent` / `onOpenGraph`，`focus.kind` 为 `fact`。更正仍走现有 `CorrectionForm` / `CorrectionLaunchButton` / `add_memory` 回执。

不改来源别名、检索测试、活动流、写入页、设置页，也不改 `styles.css`。

### 19.1 冲突

同一 `group_id`、同一出发实体 `source_node_uuid`、同一关系名（事实的 `name`），指向不同的 `target_node_uuid`，并且有效期窗口重叠，记成一组冲突。方向对调、另一分组、另一种关系名都不算。两端相同的是第 19.2 节的可能重复，不是冲突。

有效期沿用 `temporalPhase` / `invalid_at`，只看 `valid_at` 与 `invalid_at`。窗口是半开区间 `[valid_at, invalid_at)`：

| 字段 | 处理 |
| --- | --- |
| `valid_at` 为空、空白或无法解析 | 区间没有起点 |
| `invalid_at` 为空、空白或无法解析 | 区间没有终点。不把这条边当成已失效 |
| `invalid_at` 等于比较时刻 | 不再算当时有效，因此一条的 `invalid_at` 正好等于另一条的 `valid_at` 时两段不相交 |
| `expired_at` | 不参与。单独出现不会把边排除出冲突 |

多条事实只要两两重叠，就并成同一组。判断在 `packages/domain` 的 `findMemoryReviewGroups`，文案常量是 `MEMORY_REVIEW_CONFLICT_RULE`。

### 19.2 可能重复

同一分组里，满足下面任一条件就记成「可能重复」。已经构成冲突的一对不再因为原文相近记进这一类。

1. **结构相同**：关系名相同，`source_node_uuid` 与 `target_node_uuid` 都相同，而且有效期窗口按上一节重叠。一条的 `invalid_at` 等于下一条的 `valid_at` 时，这是前后相继，不是结构重复。
2. **原文高度相近**：先做 NFKC，去掉空白和标点，再把 ASCII 字母改成小写。规范化后完全相同且不少于 8 个字；或者两边都不少于 12 个字、较短的不少于较长的 90%，并且字符二元组 Dice 系数达到 0.96（`REVIEW_TEXT_DICE_MIN`）。「曾经 / 现在」这种对照句低于该阈值，不能算高度相近。

只提示，不自动合并，不自动更正。文案常量是 `MEMORY_REVIEW_DUPLICATE_RULE`。

### 19.3 页面

左侧导航在「图谱」之后增加「待核对」，渲染 `apps/web/src/review/ReviewPage.tsx`。`App.tsx` 只增加这一项目的地、图标，以及把查询页、图谱页交来的事实放进页面状态。

查询页在已有结果摘要上增加「待核对这些事实」，交当次事实查询结果，不按截至日期再筛，也不重排结果列表。图谱页在现有筛选行增加「待核对已画出的边」，交当前画出来的边。没打开「显示已失效边」时，已失效的边不进入这次核对。

每一组并排显示事实原文、关系名、两端（有名称时带名称，UUID 全文不截断）、有效期和来源 UUID。时间用 `Asia/Shanghai`，并标注「北京时间」。`expired_at` 若有，单独注明它不表示已失效。

- 「在图谱中查看」或点事实原文：`onOpenGraph`，带上完整事实和 UUID。
- 「查看来源」：`POST /api/episodes/trace`，读到的片段显示原文、入库时间和来源说明；读不到的保留完整 UUID 和 `rangeNote`。
- 「发起更正」：现有更正表单，提交仍是 `POST /api/memory`。样例模式的回执写明没有发送到 Graphiti。
- 「标记已核对」：该组离开待处理，出现在「已核对」。可以「取消核对」，取消后回到待处理。

样式只用现有暖色纸面变量，布局放在 `apps/web/src/review/review.css`。

### 19.4 持久化

已核对记录写在 `memory-reviews.json`，和 `settings.json`、`receipts.json` 同一目录。`createRuntime` 用 `GRAPHITI_UI_DATA`，没有时用进程工作目录下的 `data/`。开发时服务从 `apps/server` 启动，所以文件是 `apps/server/data/memory-reviews.json`（该目录已忽略）。

文件形如 `{ "version": 1, "reviews": [{ "groupId": "main", "factUuids": ["……", "……"], "reviewedAt": "……" }] }`。身份是分组加上这组事实 UUID 的集合。集合按 UUID 排序后比较；多出来或少掉一条，就是另一组，旧标记不能套上去。

写入方式和回执一样：临时文件再改名，模式 `0o600`。解析时只留下 `groupId`、`factUuids`、`reviewedAt`，丢掉 `apiKey`、`token`、`password`、`startCommand` 以及其他未声明字段。不放进浏览器 `localStorage`，也不提交到仓库。返回给页面的内容先走 `stripSensitive` / `redact`。分组或 UUID 若像密钥，拒绝保存。

`GET /api/memory-reviews` 列出记录。`PUT /api/memory-reviews` 标记已核对。`DELETE /api/memory-reviews` 取消。这两个写接口只保存 UUID 集合，不接收事实正文，也不调用 MCP。

### 19.5 样例里怎么看

不要改动原有样例事实的相对顺序。另外加一小簇只会被「待核对样例」（`SAMPLE_REVIEW_QUERY`）命中的事实，常量是 `SAMPLE_REVIEW_CONFLICT`、`SAMPLE_REVIEW_SEPARATE`、`SAMPLE_REVIEW_DUPLICATE`。分组 `main`。关系名「当前负责人」和「项目代号」。

先在状态页把模式改成「样例」。打开「查询」，搜索「待核对样例」，点「待核对这些事实」。

| 事实 | 关系 | 有效期（北京时间） | 应出现在 |
| --- | --- | --- | --- |
| 样例项目的当前负责人是林夏 | 当前负责人 | 2026-01-01 起，尚未失效。`expired_at` 更早，不参与 | 冲突，和周衡一组 |
| 样例项目的当前负责人是周衡 | 当前负责人 | 2026-06-01 起，尚未失效 | 冲突，和林夏一组 |
| 陈宁只在 2025 年上半年担任 | 当前负责人 | 2025-01-01 至 2025-06-01 | 不冲突。和赵青的窗口相接但不重叠 |
| 赵青从 2025 年 6 月 1 日起接手 | 当前负责人 | 2025-06-01 至 2025-12-01 | 不冲突 |
| 内部代号是北窗（两条，来源不同） | 项目代号 | 都从 2026-02-01 起，尚未失效 | 可能重复 |

两条冲突事实的来源分别是「待核对样例·来源甲」和「待核对样例·来源乙」，UUID 全文可点「查看来源」或「在图谱中查看」。把林夏那条的 `invalid_at` 调成周衡的 `valid_at` 后，这两条不再是冲突。样例里的陈宁 / 赵青就是这种不重叠的对照，不用改数据也能在同一页看到它们没有进冲突组。

标记冲突组已核对后，它从待处理消失，出现在已核对。取消后回到待处理。重启进程再打开，同一组事实仍是已核对；若这组 UUID 多了或少了，旧标记不会套上。

在某一条上点「发起更正」并提交。样例模式提示没有发送到 Graphiti，回执种类是更正。不要为了看这个去连接 `127.0.0.1:8765`。

图谱页可以搜索同一个词，或直接打开图谱：仍有效的冲突边和代号边会随着最近片段画出来。点「待核对已画出的边」能看到冲突和可能重复。陈宁 / 赵青已经失效，默认不画；要在图谱里把它们也交去核对，先打开「显示已失效边」。同一批样例事实按时间排开之后是谁负责、什么时候换人，见第 20 节。

## 20. 实体变更时间线

点开一个人、项目或设备之后，按关系名看它的事实从何时开始、何时失效，以及哪条片段把它记进来。用来回答「这个项目上个月是谁负责的、什么时候换的人」。不新开数据库会话，不做全量扫描，不新增 MCP 工具，也不自动合并或改写事实。

时间沿用 `temporalPhase` / `invalid_at`。展示用 `Asia/Shanghai`，并标注「北京时间」。

### 20.1 分组与排序

只留下 `source_node_uuid` 或 `target_node_uuid` 等于这个实体的事实，并且分组与该实体一致。关系名（事实的 `name`，例如「当前负责人」）相同的放在一组。组与组之间按组内最早的 `valid_at` 排列，组内再按 `valid_at`、然后 `invalid_at` 从早到晚。同一 UUID 只出现一次；两条原文相同但 UUID 不同的事实都保留，例如「内部代号是北窗」。

每一条显示对端实体（有名称时带名称，UUID 全文不截断）、起始、失效、事实原文和引入它的片段 UUID。点事实原文或「在图谱中查看」走现有 `GraphIntent` / `onOpenGraph`，`focus.kind` 为 `fact`。点「查看来源」走现有 `POST /api/episodes/trace`。

### 20.2 有效期

窗口是半开区间 `[valid_at, invalid_at)`，和待核对、截至日期用的是同一套判断：

| 字段 | 处理 |
| --- | --- |
| `valid_at` 为空、空白或无法解析 | 区间没有起点 |
| `invalid_at` 为空、空白或无法解析 | 没有终点，失效一栏标为「仍有效」。不把这条边当成已失效 |
| `invalid_at` 等于比较时刻 | 不再算当时有效。前一段的 `invalid_at` 正好等于后一段的 `valid_at` 时，界面标成「清晰交接」，不是重叠 |
| `expired_at` | 不参与。单独出现不会把边画成失效，时间线上会注明这一点 |

已经失效的关系仍留在时间线上，否则看不到换人。图谱默认不画已失效边，只影响画布，不从交给时间线的事实里去掉这些边。

同一组里有效期真正重叠的几段都保留，并标出「有效期重叠」。判断在 `packages/domain` 的 `buildEntityTimeline`，文案常量是 `ENTITY_TIMELINE_RULE`。

### 20.3 页面与入口

左侧导航在「待核对」之后增加「时间线」，渲染 `apps/web/src/timeline/TimelinePage.tsx`。`App.tsx` 只增加这一项目的地、图标，以及把图谱页、查询页交来的实体和事实放进页面状态。

图谱页在选中节点的侧栏增加「查看时间线」，交当前子图里连到该实体的全部边，包含当时已经加载、但「显示已失效边」关掉时没有画出来的边。查询页在节点结果上增加「查看时间线」，在事实结果上增加「出发实体时间线」和「目标实体时间线」，交当次已经加载的事实，不按截至日期把已失效的筛掉。

样式只用现有暖色纸面变量，布局放在 `apps/web/src/timeline/timeline.css`。不改 `styles.css`，也不改写入页、活动页、检索测试、设置和待核对的判断。

### 20.4 数据从哪来

优先用打开时间线时已经在手里的事实：查询结果，或当前子图（含已失效边）。页面再用一次现有的 `POST /api/graph`，带上该实体的名称、`centerNodeUuid` 和 `focus.kind = node`，把这次邻域里新出现、且端点就是该实体的事实补进来。同一 UUID 以先加载的那条为准，不改写正文或时间。搜不到、或图谱接口失败时，仍显示已经交来的事实，并写明没有补上。

这不是整张图。最近片段和这次搜索都没带出来的历史边，时间线上不会有。不调用 `clear_graph`，不打开数据库文件，也不连接 `127.0.0.1:8765` 以外的端点。

### 20.5 样例里怎么看

不要改动原有样例事实的相对顺序。这一节不另造事实，直接用第 19 节的待核对样例。

先在状态页把模式改成「样例」。打开「图谱」（查询词留空，用最近片段装配）。默认不勾选「显示已失效边」。点「样例项目」，再点「查看时间线」。

「当前负责人」一组按时间是：

| 对端 | 有效期（北京时间） | 时间线上 |
| --- | --- | --- |
| 陈宁 | 2025-01-01 至 2025-06-01 | 已失效。2025-06-01 00:00 这一刻起不再有效 |
| 赵青 | 2025-06-01 至 2025-12-01 | 已失效。从陈宁结束的同一时刻接手，清晰交接，不是重叠 |
| 林夏 | 2026-01-01 起，没有 `invalid_at` | 仍有效。`expired_at` 更早，不参与 |
| 周衡 | 2026-06-01 起，没有 `invalid_at` | 仍有效，和林夏的有效期重叠 |

因此可以回答：北京时间 2025-06-01 00:00 之前是陈宁负责，从这一刻起换成赵青。林夏和周衡同时出现在这一组里。两条「项目代号 / 北窗」也在同一实体的时间线上，各自保留。

点「陈宁」或「林夏」，再打开时间线，能看到他或她作为负责人的那一段，以及对端「样例项目」和引入片段的 UUID。陈宁来自「待核对样例·来源甲」，赵青来自「待核对样例·来源乙」。点事实可在图谱中打开；点「查看来源」读取片段正文。不要为了看这个去连接 `127.0.0.1:8765`。

查询页搜索「待核对样例」后，点一条事实的「出发实体时间线」，看到的是同一份样例项目时间线，已失效的陈宁、赵青仍在。搜索节点「林夏」或「样例项目」后点「查看时间线」，缺的邻域由上面的图谱接口补上。

## 21. Codync 任务结论导入

这一节把本机 Codync 里已经完成的任务结论，交给现有的 `add_memory` 和写入回执。不新开写入通道，不打开数据库文件，不调用 `clear_graph`，不写 Cypher。

Codync 2.55 的本机 MCP 还没有 HTTP `/mcp`（文档写明尚未实现）。服务端用 stdio 连接本机进程，默认参数是 `codync-host`、`mcp`，可用 `CODYNC_MCP_ARGV`（JSON 数组）覆盖。令牌只从环境变量 `CODYNC_MCP_TOKEN` 传给子进程，不写进参数、数据文件、日志或接口响应。若另外设置了 `CODYNC_MCP_URL`，必须先通过现有回环校验；非回环地址拒绝。云端的 `mcp.codync.dev` 不使用。

只调用 `thread_list` 和 `thread_read`。不调用 `thread_launch`、`thread_send`、`thread_steer`、`thread_interrupt`、`routine_run`、`workflow_run`。`thread_list` 传 `status: "done"`。`thread_read` 用 `view: "summary"`。工具结果里的未声明字段丢掉。正文先走现有 `redact`。

列表行保留 `botId`、`bot`（空则显示「无 Bot」）、`taskId`、`title`、`status`、`endedAt`、`result`。`endedAt` 可以是毫秒时间戳、秒时间戳或 ISO-8601，统一存成 UTC ISO。详情在 `thread.result` 非空时用它做结论，否则用 `lastReply`。

### 21.1 页面看到的接口

样例模式不启动 Codync 进程，直接返回 `packages/domain/src/codync.ts` 里的共用样例。实时模式连不上时返回 503，正文是「Codync 未连接」，不要改成样例装成已经连上。

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/api/codync/status` | `connected`、`mode`、`transport`（`stdio` / `sample` / `http`）、`message`。没有令牌和命令行。 |
| GET | `/api/codync/tasks?cursor=` | 已完成任务。`tasks` 字段同 `CodyncTaskSummary`，`next` 是下一页游标或 null。 |
| GET | `/api/codync/tasks/:botId/:taskId` | 详情、可编辑草稿，以及该任务在当前默认分组之外、各分组已有的导入。 |
| POST | `/api/codync/imports` | 确认写入。 |
| GET | `/api/codync/imports` | 已保存的导入记录，给活动流对上来源。 |

详情里的 `draft` 是 `CodyncMemoryDraft`：`source` 固定 `text`，`sourceDescription` 是 `Codync <Bot 名>`，此时还没有 `submission:` 前缀。`referenceTime` 用完成时间；解析不了则为空串，表示不传给 `reference_time`。`groupId` 默认是当前设置里的分组。

提交正文：

```json
{ "botId": "bot-paper", "taskId": "task-paper-001", "groupId": "main", "name": "整理纸样柜的结论", "body": "用户可以改过的结论", "source": "text" }
```

服务端再次确认这条任务仍是已完成且调用者可见，然后调用现有 `submitMemory`。`sourceDescription` 仍由 `stampSourceDescription` 把 `submission:<uuid>` 放在开头。成功、样例和 504 的外层字段与 `POST /api/memory` 相同，并多一个 `duplicate` 和一个 `import`。

`import` 记录 `botId`、`taskId`、`botName`、`completedAt`、`groupId`、`submissionId`、`title`。同一 `botId` + `taskId` + `groupId` 再提交时，不再调用 `add_memory`，返回已有回执，`duplicate` 为 true。Codync 当时连不上，只要这条记录还在，也返回已有回执。换一个分组才是新的一次写入。

超时沿用现有回执：504、`unconfirmed: true`、不自动重试。导入记录照样落盘，方便之后用 `POST /api/receipts/:submissionId/check` 核对。MCP 明确返回的错误仍然不是已入队。

### 21.2 持久化与活动流

导入记录写在 `codync-imports.json`，和 `receipts.json` 同一数据目录（`GRAPHITI_UI_DATA` 或 `cwd/data`）。临时文件再改名，模式 `0o600`。解析只保留上面列出的字段。`data/` 已忽略。

活动流不改来源匹配规则。片段的 `source_description` 仍以提交标识开头，因此内置来源表对不上，标签可以仍是「来源未知」。同一分组里恰好一条导入记录的提交标识出现在这条说明里时，活动项带上 `codync`（同一条导入记录）。页面用它显示 Bot 名、任务标题和完成时间。时间用 `Asia/Shanghai`，标注「北京时间」。

### 21.3 共用样例

样例是虚构的纸样和墨线，不是真实任务。原始 `thread_list` 里还有一条 `working` 的「还在整理的纸样」，解析后不出现。纸样行上的 `token` 和详情里的 `apiKey` 必须被丢掉。

| 任务 | botId / taskId | 完成时间（北京时间） | 结论 |
| --- | --- | --- | --- |
| 整理纸样柜的结论 | `bot-paper` / `task-paper-001` | 2026-12-01 00:40 | 纸样柜按季节分三层。冬季样衣在最上层，标签写着「冬」。 |
| 墨线对照的结论 | `bot-ink` / `task-ink-002` | 2026-12-01 02:05 | 墨线对照只保留虚构色号。冬青是 #1E6B43，暖纸是 #EBE4D8。 |

纸样详情的 `lastReply` 比 `result` 多一句。草稿正文用 `result`。

页面是左侧导航「任务」，组件放在 `apps/web/src/codync/`，样式放在该目录自己的 CSS，沿用活动页的暖色纸面变量。不改写 `GraphPage`、`QueryPage`、`WritePage` 和 `styles.css`。活动页只增加这一行来源。

### 21.4 批量导入

任务页可以勾选最多 10 条已完成任务。打开批量导入后，逐条核对或修改名称和正文，并确认同一个 Graphiti 分组。没有勾选「确认写入这个 Graphiti 分组」，或者分组是空的，都不会写入，也不会改用设置里的默认分组。单条导入仍可以留空分组并使用当前设置。

`POST /api/codync/imports/batch` 的正文是 `{ "groupId", "groupConfirmed": true, "items": [{ "botId", "taskId", "name", "body" }] }`。服务端按数组顺序调用现有的单条导入，不另开写入通道，也不并行调用 `add_memory`。每一条仍走 Bot 授权、同一 `botId` + `taskId` + `groupId` 的去重，以及 `submission:<uuid>` 来源说明。样例传输不查授权列表，避免共用样例任务被派单授权名单挡住。实时传输会读 `worker_capabilities`：目标 Bot 不在列表里，或级别是 `deny`，这一条返回 403，正文是「这个 Bot 的授权已撤销」。已经有导入记录时先返回已有回执，不再查授权，也不再写入。

响应始终在批次开始后返回 200，里面有每一行的 `outcome`、回执和导入记录。`outcome` 是 `imported`、`duplicate`、`unconfirmed` 或 `failed`。有的写入、有的没有，`partial` 为 true。超时仍是 504 那一套：`unconfirmed`、留下导入记录、`retryable` 为 false，页面用现有的「查一下是否已提交」和集成诊断核对，`resubmitted` 仍是 false。只有明确失败（授权撤销、任务不存在、连接失败）的行 `retryable` 为 true，并且要用户再点一次「重试这一条」，才会重新调用单条导入。不会自动重试，也不会把超时当成失败再交一次。

没有真实 Codync 或 Graphiti 时，用注入的模拟客户端验收一批四条：新写入、同一分组重复、Graphiti 写入超时、授权已撤销。核对超时那条时只调用 `get_episodes`。不要声称连过 `127.0.0.1:8765` 或本机 Codync。

没有真实 Codync 或 Graphiti 时，验收用注入的模拟客户端跑：正常导入、同一分组重复提交、Codync 断开、Graphiti 写入超时。超时后用现有回执核对；进程重新加载数据目录后，仍能用提交标识找到 Bot、任务和分组。不要声称连过 `127.0.0.1:8765` 或本机 Codync，也不要在 Linux 上打 DMG。

## 22. 按项目查询记忆的只读连接器

这是给 Codync Bot 用的本机 MCP 服务。不增加左侧导航，不改现有 `/api` 的分组回退行为。控制台 HTTP 仍然只绑定回环地址。连接器自己用标准输入输出，不再听一个端口。设置页可以生成配置、测试连接，并在同一页只读试用下面三个工具。

### 22.1 启动时绑定一个分组

环境变量：

| 变量 | 要求 |
| --- | --- |
| `GRAPHITI_MEMORY_GROUP` | 必填。空白或缺失则进程退出。禁止改用控制台默认分组 `main`。显式写成 `main` 可以。 |
| `GRAPHITI_MEMORY_MODE` | 必填，`sample` 或 `live`。没有默认模式。 |
| `GRAPHITI_MCP_URL` | 仅实时模式使用。缺省是 `http://127.0.0.1:8765/mcp`。非回环地址拒绝启动。样例模式不连接这个地址。 |

三个工具的输入模式里都没有分组字段。参数对象（含嵌套）里如果出现 `group`、`group_id`、`group_ids`、`groupId`、`groupIds`，这一次工具调用失败，上游不会被调用，绑定分组保持不变。

### 22.2 三个只读工具

全部标成只读。复用控制台已有的查询、按 UUID 取事实和片段溯源，不调用 `add_memory` 或 `clear_graph`。

| 工具 | 复用 | 成功时返回 |
| --- | --- | --- |
| `query_project_memory` | `queryFacts` / `search_memory_facts` | 事实正文、`validAt`、`invalidAt`、`temporal`、事实 UUID、全部 `sourceUuids`。没有命中时 `ok: true`、`empty: true`、`facts: []`。 |
| `get_project_fact` | `get_entity_edge`（样例则 `factByUuid`） | 同一组字段。UUID 属于其他分组，或上游没有给出 `group_id`，返回 `found: false` 且 `fact: null`。这里不把空分组补成绑定分组；侧栏那条路径仍然可以补，两者分开。 |
| `trace_project_sources` | `traceEpisodes` | 读得到的片段原文，以及 `missing` 里的来源 UUID 和 `rangeNote`。关联事实先丢掉绑定分组以外的条目。 |

时间状态仍用 `temporalPhase`。已失效的事实要返回，并标成「已失效」。`expired_at` 不参与这个判断。

正文只来自该分组最近 30 条片段。超出这个窗口时不编造原文，UUID 留在 `missing`，并带上与 `EPISODE_RANGE_NOTE` 相同的范围说明。来源 UUID 列表不截断。

超时（含片段溯源那一步超时）是工具失败：`isError: true`，不返回空的 `facts`。这和成功的空结果必须能区分。

返回前再核一次 `group_id === 绑定分组`。对不上的事实和片段不能出现在正文里。样例模式在通用样例之外另放一组虚构的「同名项目」，分别落在 `alpha-memory` 和 `beta-memory`，用来验收跨分组，不改原有样例事实的相对顺序。

可粘贴的 Codync 配置和验收命令写在 `docs/project-memory-connector.md`。

### 22.3 设置页只读试用

试用放在现有「项目记忆连接器」设置和连接探测下面，不新增导航。三步分别是 `POST /api/project-memory/trial` 的 `query`、`fact`、`trace`，对应 `query_project_memory`、`get_project_fact`、`trace_project_sources`。请求字段只有项目、分组、模式、这一跳的查询词或 UUID。不能带命令、路径、凭据或另一套地址。

每一跳都重新解析项目绑定，再调用现有工具，最后用只读适配层丢掉绑定分组以外的正文。选中项目时分组以项目记录为准，请求里改成别的分组会被拒绝。客户端显示的分组来自当前绑定，不读取上一跳响应里的分组。切换项目、分组或模式时清空搜索、单条事实和来源；绑定已经变了的响应直接丢掉。

样例仍用虚构的「同名项目」。验收要分开这些情况：两个同名项目落在不同分组、事实已失效、来源不可读或已缺失、空结果、连接失败、切换绑定后的迟到响应。已失效仍返回并标成「已失效」。来源读不到时保留 UUID 和 `rangeNote`，不编造正文。空结果和 Graphiti 连不上必须能区分。

## 23. 多 Agent 项目记忆验收

这一节扩展第 17 节的检索测试，用来验收「这个分组、这句查询、这个时刻，哪些事实可以拿来做决定」。它只读，仍走 `search_memory_facts` / `SampleMemory.searchFacts`，不新开数据库会话，不调用 `clear_graph`。不改左侧导航，不接结论导入、任务准备、交接单或派单。事实和来源跳转复用现有的 `onOpenGraph` 与 `POST /api/episodes/trace`。

### 23.1 一个分组里的多条用例

「设为预期命中」的旧行为不变：同一查询词、分组和 Top K，且没有标题、核对时间、预期排除的用例，仍然合并。

验收用例用 `POST /api/retrieval-tests/cases` 另存。同一分组可以有多条，查询词相同也不合并。每条记下：

| 字段 | 含义 |
| --- | --- |
| 查询词 | 传给事实查询的原文 |
| 分组 | `group_id`，不跨组搜索 |
| Top K | `max_facts`，1–80 |
| 预期命中 | 决策层里应该出现的事实 UUID |
| 预期排除 | 决策层里不应该出现的事实 UUID |
| 核对时间 | 可选。ISO-8601。空表示决策层用这次运行的当前时刻 |

同一条用例里，命中和排除的 UUID 不能重复。至少要有其中一种。查询词、分组、UUID 或标题像密钥时拒绝保存。

旧的 `retrieval-tests.json` 不带这些字段也能读：标题为空，核对时间为空，预期都当作命中，决策层结果为空。存储值 `miss` 在界面上写成「漏召回」。文件仍是 version 1，与 `settings.json` 同一目录，写入方式不变。

### 23.2 原始检索和当时可作决策

一次请求成功后留下两层，都写进用例：

- **原始检索**：这次返回的 Top K，顺序就是排名。尚未生效和已失效的事实留在这里。
- **决策层**：从原始列表里留下核对时间上当时有效的事实，再从 1 重新编号。判断沿用 `temporalPhase`：`invalid_at` 为空或晚于该时刻，且 `valid_at` 为空或不晚于该时刻。等于 `invalid_at` 的时刻不再有效。`expired_at` 不参与。不把核对时间写进另一次 MCP 查询。

用例是否通过只看决策层。原始层单独展示，所以「已经搜到、但当时不能拿来做决定」和「根本没搜到」能分开。

| 结果 | 预期命中 | 预期排除 |
| --- | --- | --- |
| 命中 | 出现在这一层 | — |
| 漏召回 | 请求成功但没出现 | — |
| 错误纳入 | — | 出现在这一层 |
| 已排除 | — | 没出现。这是排除项通过 |
| 请求失败 | 整条用例都标成请求失败，不记成漏召回或错误纳入 | 同左 |

上次原始排名、上次决策层排名仍是上一次请求成功时的名次。请求失败不改它们，也不改上次成功运行的快照。

上次成功运行指最近一次决策层判定为通过的那次。未通过或请求失败都不覆盖它。连续两次通过时，对照再往前一次成功。还没有成功运行时，页面写明没有可对照的记录。

### 23.3 事实和来源

点事实原文或「查看事实」走现有 `GraphIntent`，`focus.kind` 为 `fact`。结果上的来源 UUID 不截断。点来源 UUID 走 `focus.kind` 为 `episode`。「查看来源」调用现有 `POST /api/episodes/trace`：读得到的显示原文、入库时间和来源说明；读不到的保留 UUID 和 `rangeNote`。时间用 `Asia/Shanghai`，并标注「北京时间」。

### 23.4 三套可重复样例

不要改动原有样例事实的相对顺序。另外加一小簇只会被下面三个查询词命中的事实。`POST /api/retrieval-tests/samples` 按固定编号放入六条用例。再次载入覆盖这六条并清掉它们的运行结果，不删除用户自己的用例。样例模式不连接 MCP。

| 套 | 查询词 | 通过 | 故意失败 |
| --- | --- | --- | --- |
| 两个分组的项目同名 | 验收同名项目 | 分组 `main` 命中甲，排除分组 `field` 的乙 | 在 `field` 里要求命中甲、排除乙：甲漏召回，乙错误纳入 |
| 同一项目更换负责人 | 验收更换负责人 | 北京时间 2026-03-15 12:00 只把沈昭当作可决策。裴宁在原始结果里，但尚未生效，决策层已排除。沈昭带有更早的 `expired_at`，不因此失效 | 北京时间 2026-08-01 12:00 仍要求沈昭、排除裴宁：沈昭在原始结果里命中，决策层漏召回；裴宁错误纳入 |
| 两条事实有效期重叠 | 验收有效期重叠 | 北京时间 2026-07-01 12:00 苏晚和顾川都在决策层 | 同一时刻排除顾川：顾川错误纳入 |

沈昭的 `invalid_at` 等于裴宁的 `valid_at`（北京时间 2026-06-01 00:00），两段相接，不重叠。苏晚到 2026-09-01，顾川从 2026-06-01 到 2026-12-01，7 月 1 日两段都有效。

来源片段是「验收同名项目·main」「验收同名项目·field」「验收更换负责人」「验收有效期重叠」。正文是虚构说明。不要为了看这个去连接 `127.0.0.1:8765`。

## 24. 派单前任务引用检查

派单之前，把保存草稿时选中的事实再按原分组和 UUID 读一遍。用来回答：当时引用的依据现在还有效吗，是后来失效了，是保存时就主动留作历史背景，还是这次根本读不到。不新开数据库会话，不调用 `clear_graph`，也不用 `search_memory_facts` 的 Top K 来判断一条引用还在不在。跌出 Top K 的事实仍按 UUID 调用 `get_entity_edge`。

公共导航、任务草稿的存储、结论导入、任务准备、交接单和派单按钮都不在这一节。那些接线留给持有对应页面的分支。本节约好快照、核实结果，以及任务预览页可以嵌进去的面板。

### 24.1 草稿快照

输入是保存草稿时选定的事实，不是现在的搜索结果。每条至少包含：

| 字段 | 含义 |
| --- | --- |
| `groupId` | 当时的分组 |
| `factUuid` | 事实 UUID |
| `fact` | 当时的原文 |
| `validAt` / `invalidAt` | 当时记下的有效期。空、空白或无法解析的 `invalidAt` 不表示已失效 |
| `episodeUuids` | 当时的来源 UUID，顺序保留 |
| `historicalBackground` | 只有布尔值 `true` 表示当时主动选作历史背景 |

`name` 是可选的关系名。多出来的字段（包括 `apiKey`、`token`）在解析时丢掉。分组和事实 UUID 若像密钥，拒绝这次请求。一次最多 24 条。同一分组里的事实 UUID 不能重复。

### 24.2 核实

`POST /api/task-citations/check`，请求 `{ "citations": [ …快照 ] }`。

实时模式对每条调用 `get_entity_edge`，参数是这条快照的 `uuid` 和 `group_id`。样例模式走 `SampleMemory.readCitationFact`，不调用 MCP。返回的边若 UUID 对不上，或 `group_id` 不是原来的分组，这条引用是「当前无法核实」，不用另一条事实顶上。`expired_at` 不参与。

来源正文尽量用现有的 `get_episodes`（该分组最近 30 条）补上。样例读内存里的全部片段。某一条来源不在可读窗口里时，保留 UUID，并说明这次没有读到正文。来源列表失败不把已经读到的事实改成无法核实。

| 结果 | 条件 | 草稿 |
| --- | --- | --- |
| 仍有效 | 按分组和 UUID 读到了，`invalid_at` 为空或晚于现在。`valid_at` 晚于现在时，时间文案仍是「尚未生效」，引用本身仍有效 | 只有依据或来源和快照不同，才允许用户选择更新 |
| 已失效 | 读到了，失效时间已到，而且保存时没有把它选成历史背景 | 展示草稿依据和当前依据。用户明确选择后，才把原文、有效期和来源换成当前事实 |
| 主动选作历史背景 | `historicalBackground` 为真，并且这次读到了事实。事实现在已失效时，放在这一类，不放进「已失效」 | 主动选择的标记保持不变。依据有变化时，仍要用户点选才更新 |
| 当前无法核实 | 超时、服务没有返回、按 UUID 没有读到，或读到的事实不属于原分组。当时选过历史背景的，若这次超时，也归这一类，并保留该标记 | 保留旧快照。即使用户把这条放进更新列表，也不改写 |

展示每条的草稿依据和当前依据：原文、关系名、有效期、时间状态，以及来源 UUID 和能读到的正文。时间用 `Asia/Shanghai`，并标注「北京时间」。

### 24.3 更新草稿

核实本身不改草稿。`POST /api/task-citations/apply` 再读一次当前事实，然后只改用户这次点名的、并且读到了的引用。请求：

```json
{ "citations": [ …当前草稿快照 ], "update": [ { "groupId": "main", "factUuid": "…" } ] }
```

响应里的 `citations` 是可以写回任务草稿的新快照。`updated` 是实际改过的键。`kept` 是用户点了、但这次无法核实所以原样留下的键，原因是「暂时无法核实，保留旧快照。」没有出现在 `update` 里的引用保持原样。历史背景这个选择不会被核实结果改掉。

任务预览页不要信任浏览器里缓存的「当前依据」去改草稿。用上面的 apply 接口，或在刚返回的核实结果上调用 `applyCitationUpdates`。写回哪一份草稿由预览页自己决定，本接口不落盘。

### 24.4 任务预览页怎么接

组件在 `apps/web/src/citation/`。不要改 `App.tsx` 的导航，也不要改 `styles.css`。

```tsx
import { CitationCheckPanel } from "./citation/CitationCheckPanel";

<CitationCheckPanel
  snapshots={draft.citations}
  onDraftChange={(citations) => replaceDraftCitations(citations)}
/>
```

`draft.citations` 的类型是 `TaskCitationSnapshot`（`TaskPreviewCitationHandoff`）。面板调用第 21.2 和 21.3 节的接口。`onDraftChange` 收到的数组才写回任务草稿。预览页自己的保存、派单和交接单按钮留在原来的分支里。

领域函数 `checkCitations`、`judgeCitation`、`applyCitationUpdates` 不发起网络请求。服务端的读取在 `loadCitationReport`。

### 24.5 样例里怎么看

不要改动原有样例事实的相对顺序。这一簇只会被「派单引用探针」（`SAMPLE_CITATION_QUERY`）命中，常量是 `SAMPLE_CITATION_RANK` 和 `SAMPLE_CITATION_BURIED`。分组 `main`。Top K 是 4（`SAMPLE_CITATION_TOP_K`）。第五条不在这 4 条里，但 `get_entity_edge` / `readCitationFact` 按 UUID 仍能读到。超时 UUID `SAMPLE_CITATION_TIMEOUT` 不在事实列表里，读取时抛出超时，而不是当成没有这条事实。

样例草稿由 `createCitationSampleDraft()` 生成，是保存当时的快照：

| 引用 | 快照 | 当前样例事实 | 应出现在 |
| --- | --- | --- | --- |
| 乙 | 与当前事实一致 | 仍无 `invalid_at` | 仍有效 |
| 丙 | 原文是「样例窗口当时还开着」，没有失效时间，来源是「当时还开着」 | 原文已是「样例窗口已经关闭」，失效时间是北京时间 2026-06-01 00:00，来源是「窗口已关闭」 | 已失效。勾选后才更新草稿 |
| 丁 | `historicalBackground: true`，有效期在保存前已经结束 | 与快照一致 | 主动选作历史背景，不进入「已失效」 |
| 超时 UUID | 保存时的原文还在 | 按 UUID 读取超时 | 当前无法核实，旧快照保留 |
| 戊 | 与当前事实一致。带有 `expired_at`，该字段不参与 | 仍有效，但搜索 Top 4 不返回它 | 仍有效 |

独立样例页不进左侧导航。开发时：

```bash
npx vite --config apps/web/vite.citation.config.ts
```

页面在 `http://127.0.0.1:5175/citation.html`，`/api` 代理到 `127.0.0.1:4177`。先在状态页把模式改成「样例」。构建后的静态文件里也有 `citation.html`。先点「按分组和 UUID 核实」，再点「搜索 Top 4」确认戊不在搜索结果里，然后只勾选丙并更新草稿。超时那一条的原文保持不变。不要为了看这个去连接 `127.0.0.1:8765`。
## 25. 项目任务准备

这一节让操作者为某一个项目准备一份可以贴给 Codync Bot 的任务草稿。它记下项目名称、Graphiti 分组、Codync Bot 和工作目录；分组决定从哪一组记忆里挑事实，Bot 和目录只是以后派单要用的目标。本轮不派单，不调用 Codync，也不改工作台左侧导航。

不改查询页、图谱页、写入页和 `styles.css`。事实仍走现有的 `queryFacts` / `POST /api/query/facts`。来源仍走 `POST /api/episodes/trace`。不打开数据库文件，不新开写入进程，不调用 `clear_graph`，不写 Cypher。

### 25.1 项目

一个项目有名称、Graphiti 分组、Codync Bot 和工作目录。名称、Bot 和目录不能是空的，也不能换行；看起来像密钥就拒绝保存。分组沿用 `normalizeGroupId`。

编辑项目之后，已经生成的任务草稿仍使用创建那一刻的项目名称、分组、Codync Bot 和工作目录。请求里即使带了新的分组或 Bot，也不会改写这份草稿。要换目标，就另存一份新草稿，新草稿才读取项目现在的配置。

### 25.2 挑证据

在项目里搜索事实时，查询词、分组和条数仍交给 `POST /api/query/facts`。分组用这份草稿创建时的分组；还没有草稿时，用项目已保存的分组。没有保存的分组不会提前拿去搜索。

每条结果显示事实原文、关系名、有效期和来源入口。有效期用 `Asia/Shanghai`，并标注「北京时间」。`expired_at` 不参与。来源入口调用 `POST /api/episodes/trace`：读得到的显示原文、入库时间和来源说明；读不到的保留完整 UUID 和 `rangeNote`。

默认只列出当前有效的事实，当前有效排在前面。勾选「显示历史决策」之后，才看得到已经失效或尚未生效的决定。这些旧决定必须由用户明确勾选，勾上之后标成「历史背景」。当前有效的事实不能标成历史背景。没勾选的事实不会进草稿。

重新搜索不会清掉已选项。这次又返回的，换成新的那一版；这次没返回的，仍留在已选里。不会自动勾上新出现的事实。切换项目、新建项目或新建一份草稿时，若已经有勾选或还没保存的正文，先请操作者确认；确认之后清掉勾选，到了新项目里要重新选。打开一份已保存的草稿时，换成那份草稿里的事实快照。

### 25.3 草稿

草稿有目标、验收标准、项目约束，以及勾选事实的快照。快照留下事实原文、关系名、事实 UUID、分组、生效和失效时间、来源 UUID、保存时的时间状态，以及是不是历史背景。以后图里的原文变了，打开草稿仍能看到当时交给 Agent 的那一版。读回文件时用保存下来的时间状态，不用现在的时钟重算。

「发送前预览」和「复制任务到 Codync」用同一段文字。文字开头写明尚未派发，请自行粘贴给 Codync Bot。正文包含项目、分组、Bot、工作目录、目标、验收标准、项目约束，以及每一条勾选的事实和来源 UUID。历史项带「历史背景」。没勾选的事实、另一个项目的事实，都不会出现。复制只写入剪贴板。

### 25.4 页面

页面是 `apps/web/tasks.html`，渲染 `apps/web/src/tasks/TaskPrepPage.tsx`。开发时随主界面一起提供，地址是 `http://127.0.0.1:5173/tasks.html`。`npm run build` 之后由本机服务在 `http://127.0.0.1:4177/tasks.html` 提供。`App.tsx` 的左侧导航不加这一项，公共导航留到集成时再接。

样式只用现有暖色纸面变量，布局放在 `apps/web/src/tasks/tasks.css`。页面自己可以读取设置并把模式改成样例，避免为了验收去改主导航。样例横幅仍说明数据只在本进程内存里。

### 25.5 持久化

项目和草稿写在 `task-prep.json`，与 `settings.json`、`receipts.json` 同一目录。`createRuntime` 用 `GRAPHITI_UI_DATA`，没有时用进程工作目录下的 `data/`。开发时服务从 `apps/server` 启动，所以文件是 `apps/server/data/task-prep.json`（该目录已忽略）。

文件形如 `{ "version": 1, "projects": […], "drafts": […] }`。写入方式和回执一样：临时文件再改名，模式 `0o600`。解析时只留下声明过的字段，丢掉 `apiKey`、`token`、`password`、`startCommand`、嵌入以及其他未声明字段。不放进浏览器 `localStorage`，也不提交到仓库。返回给页面的内容先走 `stripSensitive` / `redact`。像密钥的名称、目录、目标或事实正文会拒绝保存，文件里不留下这份输入。

`GET /api/task-prep` 列出项目和草稿。`POST /api/task-prep/projects` 新建，`PUT /api/task-prep/projects/:id` 更新项目，不改已有草稿的分组和目标。`POST /api/task-prep/drafts` 按当时的项目配置生成草稿。`PUT /api/task-prep/drafts/:id` 只更新目标、验收标准、约束和事实快照。这些接口不调用 MCP。

### 25.6 样例里怎么看

不要改动原有样例事实的相对顺序。另外加一小簇只会被「任务准备样例」（`TASK_PREP_QUERY`）命中的事实，接在原有事实之后。分组 `task-north` 和 `task-south`。

先打开 `/tasks.html`。若还是实时模式，在这一页改成样例，不要为了看这个去连接 `127.0.0.1:8765`。

| 项目 | 分组 | 事实 | 时间状态 |
| --- | --- | --- | --- |
| 北窗控制台 | `task-north` | 当前决定保持暖色纸面 | 当前有效。`expired_at` 更早，不参与 |
| 北窗控制台 | `task-north` | 当前决定只通过已有的事实查询读取记忆 | 当前有效 |
| 北窗控制台 | `task-north` | 当前决定把操作日志先脱敏再显示 | 当前有效。验收时不要勾选 |
| 北窗控制台 | `task-north` | 曾经把工作目录写成旧路径 | 已失效。勾选后标成历史背景 |
| 南窗实验室 | `task-south` | 当前决定使用另一套工作目录 | 当前有效。不得出现在北窗的草稿里 |

给北窗生成一份草稿，勾选两条当前决定和那条旧路径。发送前预览和复制出来的文字只包含这三条，旧路径带「历史背景」，「操作日志」和南窗的事实都不在。来源 UUID 是这三条自己的片段。保存草稿。把北窗的分组或 Bot 改成别的再保存，重新打开这份草稿，分组、Bot 和工作目录仍是创建时的那一份。

停掉进程再启动。项目和草稿还在，打开后仍能看到这三条快照。样例图本身仍只在内存里，草稿文件在数据目录。

## 26. 项目任务主流程

左侧导航「项目」把第 25 节的草稿、第 24 节的引用复核和第 21 节的 Codync 客户端接成一条路径。查询页和图谱页不在这条改动里。

草稿只写 `task-prep.json`。派单读同一份文件：`codyncBot` 是名称，`botId` 缺省时等于它，`workdir` 是目录。分组、Bot ID、任务编号和回执的 `submissionId` 记在同一条 handoff 上。写入仍走 `submitMemory`，`source_description` 以 `submission:<uuid>` 开头。样例和实时共用一个 `CodyncCaller`。样例派单的线程记在 `codync-sample-threads.json`，完成后会出现在「任务」列表里。从交接打开「任务」时，分组输入用这份草稿的分组，而不是设置里的默认分组。

刷新后地址是 `#workbench/<草稿 ID>`。派单记录在 `dispatch-runs.json`，所以还能回到同一条任务。

交接单从项目工作台的当前派单打开。`POST /api/handoffs/runs/:runId` 只接收 run 编号。服务端读取这条 run 所属 handoff 里的实现和评审（`botId`、`taskId`）、任务目标、草稿冻结的 `groupId` 和已复核引用，写入已有的 `agent-handoffs.json`。刷新后地址是 `#workbench/<草稿 ID>/handoff/<run ID>`，会打开同一张单。再次打开不新建、也不覆盖已经保存的编辑。同名项目靠项目编号和分组隔开。确认记忆仍走 `submitMemory`，来源说明以 `submission:<uuid>` 开头，分组用草稿上的分组。无效 run 或缺少任务编号、引用时返回可读说明。

派单前按草稿分组复核当前引用，失效引用需要在草稿里处理。确认回写时先保存提交标识和决策。超时、刷新或重启后可以核对同一条提交，服务端按该提交标识查找片段。集成诊断也可打开对应回执。

## 27. Graphiti 与 Codync 本机集成诊断

这一节判断两件事：本机 Graphiti MCP 能否握手并完成一次只读查询，以及 Codync 的命令、MCP 握手、`worker_capabilities` 授权 Bot、工作目录、读取能力和派单能力。诊断只调用只读工具。它不派单，不写入记忆，不创建任务。

左侧导航「集成诊断」渲染 `apps/web/src/diagnostic/IntegrationDiagnosticPage.tsx`。标识在 `apps/web/src/diagnostic/handoff.ts`。打开页面时诊断来源默认是样例，不跟随控制台当时是样例还是实时，也不会自动连接服务。

Mac 上的实机步骤写在 [INTEGRATION_DIAGNOSTIC.md](INTEGRATION_DIAGNOSTIC.md)。云主机只用样例探测验收。

### 27.1 只读边界

Graphiti 侧只做 `initialize` 和 `search_memory_facts`（查询词固定为「集成诊断」）。Codync 侧先确认本机命令或已配置的回环地址，再做 `initialize`、`worker_capabilities` 和已完成任务的 `thread_list`。本机条数来自现有的已完成任务列表，不读取线程正文。`add_memory`、`clear_graph`、`thread_launch`、`thread_send` 以及其他未列入 `DIAGNOSTIC_READ_ONLY_TOOLS` 的工具一旦出现在 `toolsCalled` 里，整次诊断作废，页面不再把条目显示成通过。

握手或 `worker_capabilities` 失败时，不再调用后面的工具。因此凭证失效和服务断开不会被显示成空任务列表。命令不在 PATH 里记为未配置，不记成已经连上但任务为空。

### 27.2 四种结果

| 观察 | 结论 | 下一步 |
| --- | --- | --- |
| `thread_list` 成功且条数为 0 | 空任务列表。若其余项目都通过，总结论仍是全部就绪 | 有新的派单之后再查看 |
| 已握手，但目标 Bot 不在 `worker_capabilities` 的授权列表里，或 `thread_list` 返回 403 | 权限不足 | 在 Codync 的 MCP access 里授权该 Bot |
| HTTP 401、令牌无效或被吊销 | 凭证失效 | 重新签发令牌，只写入本机环境。不要把令牌贴进页面或仓库 |
| 命令不存在 | 未配置 | 确认 `codync-host` 已安装。诊断不会替你安装或启动它 |
| 命令存在，但 MCP 握手连接失败 | 服务断开 | 确认服务在运行。诊断不会替你启动它 |

级别 `read` 可以读取线程，不能派单。派单需要 `ask`、`auto` 或 `allow`。诊断本身在任何级别下都不会派单。

页面用状态标签把样例、本机、尚未接线、未配置和离线分开。控制台当前模式另外标出，不和诊断场景混成一个状态。

### 27.3 脱敏、配置与探针

页面和可复制摘要只使用诊断结果。令牌、`cdy_mcp_…`、Bearer 和密钥赋值会变成 `[已隐藏]`。`/Users/<名字>` 与 `/home/<名字>` 会收成 `~`。事实正文和线程正文不进入结果，只保留条数。

`createRuntime` 用现有的 `McpClient` 和只读 `CodyncCaller` 组成 `IntegrationProbe`。Graphiti 地址仍是设置里的回环 MCP。Codync 命令仍是 `CODYNC_MCP_ARGV`，缺省为 `codync-host`、`mcp`；设置了 `CODYNC_MCP_URL` 时先走现有回环校验。令牌仍只留在环境变量里。这个探针不调用 `thread_launch`。

`createApp` 的 `integrationProbe` 留空时，`source=live` 返回「本机探测尚未接线」，不会连接本机服务。样例使用 `source=sample`，场景是 `ready`、`codync-offline`、`bot-permission`、`tasks-empty`、`credential` 和 `read-only`。

### 27.4 已有提交的核对

诊断不创建回执。写入页或任务导入在超时后可以把当时的 `submissionId` 交给这一页。页面也接受粘贴一个已经存在的提交标识，然后调用现有的 `POST /api/receipts/:submissionId/check`。

核对只读。失败可以再查一次。响应里的 `resubmitted` 必须仍是 false。回执的 `mode` 表示这次查的是样例内存还是实时 Graphiti，它跟随控制台模式，不跟随诊断场景。没有这条回执时说明找不到，诊断不会补写一条。

### 27.5 页面

```bash
npx vite --config apps/web/vite.diagnostic.config.ts
```

独立预览在 `http://127.0.0.1:5175/diagnostic.html`，`/api` 代理到 `127.0.0.1:4177`。主界面打开「集成诊断」即可，不必单独起预览。先看「全部就绪」「Codync 离线」「可连但无目标 Bot 权限」，再看空任务列表和凭证失效是否彼此不同。复制摘要里不应出现令牌或 `/Users/`。样式沿用共享按钮、状态标签、反馈和响应式令牌。

## 28. 多 Agent 交接单

一张交接单把已经做完的任务交给下一位评审。它记下原始需求、验收标准、实现结论、提交 SHA 或 PR 链接，以及待评审问题。评审按问题逐条给出结论、代码依据和剩余问题。对照页两边都标出 Agent 和来源任务 ID。

左侧导航不增加「交接单」，也不改 `App.tsx`。项目工作台当前任务可以打开这一次 run 的交接单。独立预览页仍是 `apps/web/handoff.html`（`apps/web/vite.handoff.config.ts`，只绑 `127.0.0.1:5175`）。不改 `styles.css`，也不改图谱页、查询页和写入页。页面用共享按钮、反馈、状态和令牌，样式在 `apps/web/src/handoff/handoff.css`。时间用 `Asia/Shanghai`，并标注「北京时间」。

不新开写入通道，不打开数据库文件，不调用 `clear_graph`，不写 Cypher。确认记忆草稿复用现有 `POST /api/memory` / `submitMemory` / `add_memory`。从派单打开时，分组用草稿冻结的 `groupId`，不采用浏览器提交的分组，也不改用设置里的默认分组。提交标识仍由 `stampSourceDescription` 放在 `source_description` 开头（`submission:<uuid>`）。样例模式的回执写明没有发送到 Graphiti。本环境没有真实 Graphiti 进程，不能据此声称已经连上过 `127.0.0.1:8765`。

### 28.1 从派单打开

`GET /api/handoffs/runs/:runId` 查看，`POST /api/handoffs/runs/:runId` 建立或重新打开。请求体里的 Bot、任务编号、分组和项目编号都忽略。服务端用这条 run 找到 `dispatch-runs.json` 里的 handoff：实现和评审的 `botId`、`taskId`，草稿目标，冻结的 `groupId`，以及和该分组一致的已复核引用。别的分组的事实不写进来。

交接单编号由派单 handoff 编号决定。从实现 run 或评审 run 再次打开，都是这一张，已保存的编辑保持原样。实现任务还没有编号、草稿没有分组，或没有对得上的已复核引用时，不建立交接单，并返回可读说明。没有这条 run 时返回「没有这条派单」。

页面标出当前阶段，以及来自哪一个 Bot、哪一个任务。同名项目同时显示项目编号和分组。等待批准时仍显示原来的批准说明，本控制台不代为批准。

### 28.2 交接单

字段：

| 字段 | 含义 |
| --- | --- |
| 实现方 Agent、来源任务 | 谁做完的。样例里是 Cursor 和 `cursor-task-beijing-time`；从派单打开时是实现 Bot 和它的 `taskId` |
| 原始需求 | 这次要完成的事 |
| 验收标准 | 怎样算做完 |
| 实现结论 | 实现方认为已经做到的结果 |
| 提交 | SHA 或 PR 链接。样例里的提交明确写着不是仓库里的提交。从派单打开时写明来自哪个实现任务和分组 |
| 待评审问题 | 至少一条。评审必须逐条回答 |

页面可以编辑这些字段并保存。复制评审提示按当前编辑内容生成。提示写明实现方和来源任务，并要求每一条都给出结论、代码依据和剩余问题。没有剩余问题时写「无」。像密钥的正文拒绝保存，也不放进提示。

### 28.3 实现与评审对照

对照的左边是实现，右边是评审。两边都显示 Agent 和来源任务。

每条评审意见可以标成：

| 标记 | 含义 |
| --- | --- |
| 采纳 | 这条意见可以转成记忆草稿 |
| 需复查 | 先不要写成记忆 |
| 暂缓 | 先不要写成记忆 |

采纳之后可以编辑记忆草稿。草稿包含最终决策、理由、适用范围，以及实现任务和评审任务。确认前可以改这些文字。

- 双方一致：不必先标采纳，就可以直接生成草稿。
- 双方有分歧：先标采纳。草稿保留实现依据、评审依据和最终选择。最终选择默认为评审结论，可以改成别的句子。依据来自交接单上已经记下的双方文字，不由页面另编。
- 评审失败：显示失败说明，不生成草稿。原始需求、验收标准、实现结论、提交和待评审问题都还在，可以继续编辑并再复制评审提示。

确认调用现有写入。成功或超时都留下原来的回执。页面显示带 `submission:` 前缀的来源说明，并复用写入回执面板。实时模式没有连上时，确认按钮禁用，不会悄悄改存成样例。从派单打开的单子，写入分组是草稿冻结的分组。

也可以记下另一轮评审：填评审方 Agent、来源任务，以及逐条结论；或者把状态记成评审失败。失败不会清掉实现结果。

### 28.4 持久化

交接单写在 `agent-handoffs.json`，和 `settings.json`、`receipts.json` 同一目录。`createRuntime` 用 `GRAPHITI_UI_DATA`，没有时用进程工作目录下的 `data/`。开发时服务从 `apps/server` 启动，所以文件是 `apps/server/data/agent-handoffs.json`（该目录已忽略）。

文件形如 `{ "version": 1, "handoffs": [ ... ] }`。写入方式和回执一样：临时文件再改名，模式 `0o600`。解析时只留下声明过的字段，丢掉 `apiKey`、`token`、`password`、`startCommand` 以及其他未声明字段。从派单打开的单子额外留下声明过的来源：派单编号、项目编号、冻结分组和已复核引用。不放进浏览器 `localStorage`，也不提交到仓库。返回给页面的内容先走 `stripSensitive` / `redact`。正文若像密钥，拒绝保存。保存实现方编辑时，不改这份冻结来源。

接口：

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| `GET` | `/api/handoffs` | 已保存的交接单，以及三份样例的目录 |
| `GET` | `/api/handoffs/runs/:runId` | 查看这次 run 的交接单。还没有时不创建 |
| `POST` | `/api/handoffs/runs/:runId` | 建立或重新打开。已有则原样返回 |
| `GET` | `/api/handoffs/:id` | 一张交接单 |
| `POST` | `/api/handoffs/samples` | 载入或恢复一份样例。再次载入会回到样例原文 |
| `PUT` | `/api/handoffs/:id` | 保存实现方编辑的交接单。不改冻结的分组和任务身份 |
| `PUT` | `/api/handoffs/:id/review` | 记下评审或评审失败 |
| `PUT` | `/api/handoffs/:id/opinions/:questionId` | 标记采纳、需复查或暂缓 |
| `POST` | `/api/handoffs/:id/memories` | 确认草稿。内部调用现有 `submitMemory`，不另开工具 |

### 28.5 三份样例

都是虚构内容，实现方是 Cursor。不要为了看它们去连接 `127.0.0.1:8765`。

| 场景 | 编号 | 来源任务 | 预览页上 |
| --- | --- | --- | --- |
| 双方一致 | `sample-handoff-agree` | `cursor-task-beijing-time` | 评审助手 `review-task-beijing-time` 同意时间标注和主导航没改。可以直接生成草稿 |
| 双方分歧 | `sample-handoff-diverge` | `cursor-task-receipt-reuse` | 实现方声称可以绕开本地回执，评审不同意。采纳后草稿同时留下双方依据和最终选择 |
| 评审失败 | `sample-handoff-failed` | `cursor-task-review-keep` | 评审助手 `review-task-keep-failed` 没有跑完。页面显示失败，实现结论仍在，不能生成草稿 |

先在预览页把模式改成样例，或让设置里的 `mode` 为 `sample`。载入「双方一致」，改一句实现结论并保存，复制评审提示，确认一条草稿。回执应写明没有发送到 Graphiti，来源说明以 `submission:` 开头。再载入「双方分歧」和「评审失败」，分别看到双方依据和失败说明。刷新页面后，已保存的交接单还在。

样例派单的回归：两个同名项目、分组分别是 `task-north` 和 `task-south`。各自走完实现和评审后打开交接单。北窗的引用和写入分组只属于 `task-north`，南窗不会混进去。改过北窗的结论后再打开，结论还在，交接单仍是一张。

## 29. 检索回归对照

这一节接在第 23 节的检索测试上。不新开导航，不新开查询。跑完的用例可以存成基线，之后的运行跟这条基线比。

基线范围是连接、项目和分组。连接是样例或实时，加上规范化后的回环 MCP 地址，不带查询串和用户信息。验收样例的项目名固定为「同名项目」「交接项目」「重叠项目」。其余用例用标题里第一个间隔号之前的文字，没有标题时是「未命名项目」。

`retrieval-baselines.json` 与 `retrieval-tests.json` 同一目录，版本 1，写入方式相同。只留下事实 UUID、排名、有效期状态、预期角色和决策层结果。不写事实正文、关系名、来源原文，也不写令牌。像密钥的查询词、项目或地址拒绝保存。

对照四项：必要证据（基线里决策层命中的预期，以及当时已排除、这次不该出现的 UUID）、原始 Top K 里的有效与失效、Top K 排名、同一连接和项目下别的分组基线认领的 UUID 是否混进这次结果。查询词、Top K 或核对时间不同，标成配置漂移。请求失败标成部分失败，不记成回退。范围不符的基线只说明它属于哪里，不拿它的排名和证据判回退。上一次对照是回退、这一次又对齐，标成已回到基线。

## 30. 按分组运行检索用例

这一节接在第 29 节。不新开导航，不新开查询。检索测试页增加分组选择，可以只跑当前这一条、跑纳入的几条，或跑所选分组里的全部。

`POST /api/retrieval-tests/run` 的请求里没有 `groupId` 和 `caseIds` 时，仍重跑全部用例，响应仍只有 `{ cases }`。带上 `groupId` 之后，服务端只接受该分组里的编号。`caseIds` 省略表示这个分组的全部；空数组，或分组里本来没有用例，是空范围，返回 200，一条都不跑。编号不属于该分组时返回 400，这次一个查询都不发出。标题或查询词相同不能代替分组：另一个分组里的同名用例保持上次的运行时间。

查询仍走原来的 `queryFacts`。一条失败时，范围内其余用例继续。失败不改上次成功运行，也不改上次跑完留下的原始检索和决策层快照。响应里的 `reports` 和 `summary` 复用现有回归对照，只包含这次范围。`download` 给页面在浏览器里另存 JSON，只留 UUID、排名、判定和对照，不写事实正文、关系名、来源原文或凭证，也不写到服务器的数据目录。

