# Graphiti 共享记忆

在本机写入、检索和核对 Graphiti 记忆。Apple Silicon 工程预览提供桌面服务中心，可创建带本地模型的新库，也可连接已有的 Graphiti MCP。网页和桌面共用控制台服务。已有库的默认连接地址为 `http://127.0.0.1:8765/mcp`。

Mac 服务中心的「模型设置」可选择本机托管、自建兼容服务、OpenAI 或阿里云百炼。本机托管自动准备模型，自建服务可填写自己的端点，第三方预设提供连接地址、推荐模型和 API Key 输入栏。界面可分别测试抽取与向量模型。[下载 Mac 工程预览](https://github.com/a523959108-rgb/graphiti-UI/releases/tag/v0.1.0-mac-preview.9) · [模型预设及接入说明](docs/PACKAGING.md#在-mac-服务中心选择模型)

工作台从「我的记忆库」打开。可以直接搜索、写入或点开最近记忆查看来源；按 ⌘K（Windows 和 Linux 用 Ctrl+K）可从其他页面回到搜索框。

打开「客户端接入」，选择 Codex、Claude、Cursor、Gemini CLI、GitHub Copilot CLI 或 OpenCode v2。其他支持本机 MCP（stdio）的 Agent 可按名称逐个添加。它们共用默认记忆分组，每个连接默认只读，可单独授权写入。通过 SSH 使用 Mac 时，「从终端接入」提供同一份连接列表。多角色管理可在「高级选项」开启。[Agent 接入与权限说明](docs/SERVICE-AND-CLIENTS.md#多-agent-接入的演进)

规格见 [docs/PRD.md](docs/PRD.md)。许可证是 MIT。

## 当前进度

| 阶段 | 状态 | 说明 |
| --- | --- | --- |
| 1. 规格、脚手架、应用壳、回环绑定 | 已完成 | 中文 PRD、workspaces、回环校验、脱敏、应用壳。 |
| 2. 运维控制台 | 已完成 | 状态探测、事实/节点/片段查询、add_memory、脱敏日志、启动守卫、样例模式。 |
| 3. 子图可视化 | 已完成 | 2D/3D、三种边线型、类型筛选、侧栏、从查询结果跳转。真实图只是搜索加最近片段拼出的子图。 |
| 4. Mac 图形安装 | 工程预览已实测，待 Apple 公证 | 在无显示器的 M4 Mac mini 上用干净的 macOS 虚拟机实测了图形安装、首写、自然语言检索和系统重启后读回。已有库支持分组预览、差异审阅、批次恢复和原文核验。见 [安装与验收记录](docs/PACKAGING.md)。 |
| 个人客户端接入 | 工程预览 9 已实测 | 桌面、网页和终端可管理多个 Agent。支持自定义 MCP 客户端，按连接授权。 |
| Codync 任务结论 | 已接线，待审阅 | macOS 实测 Codync 2.56.0 能通过 MCP 握手，任务页成功显示空列表。样例另覆盖结论导入。 |
| 派单 | 待审阅 | 样例里可派单、跟踪、换 Bot 评审并回写。和导入共用 `CodyncCaller`。真实派单尚待单独授权验证。 |

接手时从 `docs/PRD.md` 里第一个未完成阶段的进入标准做起。每完成一个阶段单独提交，并更新本表。

## 实时连接

默认 MCP 地址是 `http://127.0.0.1:8765/mcp`。实机上无尾斜杠的 `POST /mcp` 会接受请求；`POST /mcp/` 返回 307，Location 指向无尾斜杠。客户端在请求前把已保存的 `/mcp/` 收成 `/mcp`，因此不用重填，也不跟随重定向。托管引擎使用独立的本机 8775 端口。

## 实时 MCP 解析

公共解析层同时接受工具的直接 payload，以及 `structuredContent` 或文本 JSON 里的 `{ result: payload }`。解开后如果有非空字符串 `error`，搜索接口返回失败而不是空列表，写入接口也不会显示已入队。没有 `error` 的空事实列表仍表示这次搜索没有命中。

协议解析的自动化回归使用模拟 MCP。托管引擎与客户端的真机验收另见 [Mac 验收记录](docs/PACKAGING.md)。

## 给前端的接口

现有 `apps/web` 已经接上这些字段，浏览器不直连 MCP：

- 从查询结果跳到图谱时，带上分组、`fact` / `node` / `episode` 和 UUID，调用 `POST /api/graph` 的 `focus`。非默认分组的事实会打开对应侧栏。`focus.hiddenByDefault` 为真时，即使「显示已失效边」关着，目标边仍留在图上并可定位。
- 事实详情列出全部来源 UUID。点开后走 `POST /api/episodes/trace`：读得到的显示原文、时间和来源说明；读不到的保留 UUID，并显示 `rangeNote`。
- 写入表单的可选「事件发生时间」传给 `referenceTime`。
- 查询结果和图谱边都用 `temporal` 与 `TEMPORAL_LABEL` 显示尚未生效、当前有效、已失效。线型里的 `superseded` 仍只表示「可能被取代」。
- 查询或写入失败时显示失败，不会变成「找到 0 条」或「已入队」。

样例数据包含非默认分组的失效边、多个来源（其中一条不在可读窗口），以及尚未生效的事实。截至某日、收藏查询和复制证据的领域模块与 `apps/web/src/p2/` 组件仍在；查询页和图谱页还没有接上这些组件。活动流和写入回执这次没有改。

服务端字段与领域规则：

- `POST /api/graph` 接受 `focus: { kind: "fact" | "node" | "episode", uuid }`，并使用请求里的 `groupId`。失效边即使默认筛选会隐藏，也留在 `subgraph.links` 里，`focus.hiddenByDefault` 为真。早于最近 8 条的片段会按 UUID 调用 `get_episode_entities`。
- `POST /api/episodes/trace` 返回能读到的片段原文，以及 `missing` 里保留的来源 UUID 和 `rangeNote`。`facts` 是从这些片段反查到的事实，来源 UUID 不截断。
- `POST /api/memory` 的可选 `referenceTime` 对应 MCP 的 `reference_time`。
- 事实和图谱边的 `temporal` 是 `pending`（尚未生效）、`current`（当前有效）或 `expired`（已失效）。线型里的 `superseded` 只表示「可能被取代」，并且只在当前子图中同分组、同方向、同关系类型时出现。文案用 `TEMPORAL_LABEL` 和 `EDGE_STATE_LABEL`。

## 约束摘要

- 只绑定 `127.0.0.1`。`GRAPHITI_UI_HOST=0.0.0.0` 会拒绝启动。
- 不调用 `clear_graph`，不做删除，不做 Cypher。
- 日志与界面要脱敏，禁止提交 `.env` 和密钥。
- 图谱页必须说明：这不是全图导出。

## 开发

需要 Node.js 22。

```bash
npm ci
npm test
npm run typecheck
npm run dev
```

`npm run dev` 会启动 API `http://127.0.0.1:4177` 和界面 `http://127.0.0.1:5173`。两者都只绑回环地址。Vite 把 `/api` 代理到 4177。

默认是实时模式：如果 `127.0.0.1:8765` 上没有 Graphiti，状态页会显示未连接，写入不可用。在「设置 → 连接设置」选择「样例模式」并保存，可以在内存里试用查询和写入，不会接触 MCP。

图谱页画的是子图：一次搜索，加上最近片段带出来的节点和边。页面上写明了这不是全图。失效边默认隐藏，打开「显示已失效边」后，虚线表示这次子图里看得到替代关系，点线表示失效但没有看到替代边。`expired_at` 单独出现不会把边画成失效。

`npm run build && npm start` 会在 `127.0.0.1:4177` 同时提供界面和 API。开发时用 `npm run dev`，界面在 `http://127.0.0.1:5173`。

Mac 工程预览提供 DMG、校验和与实测截图。[下载工程预览](https://github.com/a523959108-rgb/graphiti-UI/releases/tag/v0.1.0-mac-preview.9) · [安装与构建](docs/PACKAGING.md)

## 截至某日、收藏查询与复制证据

截至日期只筛选已经加载的事实和当前子图，不把日期放进另一次 MCP 查询。日期是北京时间该日结束时刻（23:59:59.999）。样例事实「样例日期窗」的 `valid_at` 是北京时间 2026-03-01 00:00，`invalid_at` 是北京时间 2026-07-01 00:00：截至 2026-02-28 尚未生效，截至 2026-04-15 当时有效，截至 2026-07-01 已失效。它带有更早的 `expired_at`，该字段不参与判断。`invalid_at` 为空才可能当时有效；等于截止时刻时不再算当时有效。

收藏存在浏览器本地存储，键名 `graphiti-ui.saved-queries.v1`，不进仓库，也不进 `settings.json`。重跑使用原来的查询词、分组和条数，再把保存的筛选作用到返回结果上。复制证据生成中文摘录，包含事实、来源 UUID、原文摘要、分组和时间状态，并走同一套脱敏。

查询页和图谱页还没有接上这些组件。组件在 `apps/web/src/p2/`，接入方式见 `docs/PRD.md` 末尾。

## 写入回执与更正

每次 `POST /api/memory` 会在本地留下一条回执，状态是「已入队」「已找到对应片段」或「暂未确认」。回执用单独的提交标识关联片段，同名记忆也能分开。只有同一分组里恰好一个片段带有这个标识时，才会变成「已找到对应片段」。

请求超时不会自动再提交。返回 504，并给出「查一下是否已提交」（`POST /api/receipts/:submissionId/check`）。这是一次 `get_episodes` 只读核对。MCP 工具结果里的非空 `error` 仍然不算已入队。

更正复用 `add_memory`：带上原事实、分组和来源，编辑后提交。`GET /api/receipts/:submissionId/comparison` 把原事实和更正后关联到的片段并排显示，用来看旧事实是否已经失效。没有删除工具，也不会调用 `clear_graph`。`referenceTime` 仍会传给 `reference_time`。

本地回执在开发时写到 `apps/server/data/receipts.json`，这个目录已被忽略，不进仓库，内容会先脱敏。样例模式用内存样例走完「写入 → 回执 → 核对 → 并排对照」，不连接 MCP。

前端组件在 `apps/web/src/receipts/`（`ReceiptPanel`、`CorrectionForm`、`CorrectionLaunchButton`、`ComparisonView`）。现有写入页和事实详情侧栏还没有引用它们，留给写入页和侧栏的前端改动合并后再接。时间显示为北京时间。

## 记忆活动流

`POST /api/activity` 按入库时间（`created_at`）从新到旧列出片段，可按分组和来源筛选。对不上映射的 `source_description` 显示「来源未知」。`POST /api/activity/trace` 从一条片段看它产生的事实：来源 UUID 不截断；读不到正文时保留 UUID，并说明这次的可读范围。实时模式复用已有的片段溯源。规格在 [docs/PRD.md](docs/PRD.md) 第 16 节。

映射表在 `packages/domain/src/sourceMap.ts`。抽查到的三种来源说明按原文映射，前两种是「手动导入」，`graphiti-memory self-test` 是「自检」。页面组件里不写这些字符串。

样例活动流是单独的 4 条内存片段，不写入 Graphiti，也不替换查询页的样例记忆。主界面左侧导航在「查询」和「写入」之间有「活动」，渲染 `apps/web/src/activity/ActivityPage.tsx`。查询页的片段页签没有改。也可以单独预览：

```bash
npx vite --config apps/web/vite.activity.config.ts
```

预览页在 `http://127.0.0.1:5174/activity.html`，`/api` 代理到 `127.0.0.1:4177`。

## 来源别名

打开「设置 → 来源别名」，可以把多条不同的 `source_description` 归到同一个 Agent 名称。保存后，活动流的来源标签、筛选项和按来源筛选的结果马上改用这套映射，不用重启。归到同一个名称的说明在筛选器里只占一项；选中后，这些说明的片段都会出现。

没有用户别名时，内置映射保持原样：两条「手动导入」仍然是两个筛选项。比较前若来源说明以 `submission:<uuid> ` 开头，先去掉这一段，再按全文相等匹配别名。`ResolvedSource.sourceDescription` 仍保留原文，活动项上还能看到各自的提交标识。其余前缀相近不会并到一起。取消映射后，该说明回到「来源未知」。

别名写在 `source-aliases.json`，与 `settings.json`、`receipts.json` 同一目录。开发时是 `apps/server/data/source-aliases.json`，该目录已忽略，不进仓库，也不进浏览器本地存储。像密钥的来源说明或 Agent 名称会拒绝保存。规格在 [docs/PRD.md](docs/PRD.md) 第 18 节。

样例演示：在「连接设置」选择「样例模式」并保存，切换到「来源别名」，把 `local-agent-migration import-ready` 和 `共享记忆-可导入事实草稿.md (2026-11-30)` 都填成同一个 Agent 名称并保存，再打开「活动」查看筛选和标签。

## Codync 任务结论

左侧导航有「任务」，渲染 `apps/web/src/codync/CodyncPage.tsx`。样例模式不启动 Codync 子进程，列表来自 `packages/domain/src/codync.ts` 的共用样例。实时模式用 stdio：`CODYNC_MCP_ARGV` 是 JSON 数组时用它，否则自动定位 macOS 的 Codync 应用并启动 `codync-host mcp network`（逐行 JSON）。显式指定的旧命令继续用 Content-Length，自定义逐行代理可设置 `CODYNC_MCP_FRAMING=ndjson`。令牌只放在环境变量 `CODYNC_MCP_TOKEN`，不进参数、数据文件、日志或接口响应。导入记录写在数据目录的 `codync-imports.json`，和 `receipts.json` 同级。

本节记录 Codync 的 Linux 样例验收。Mac 图形安装的实测记录见上方安装文档。

样例怎么点：

1. 打开「设置 → 连接设置」，选择「样例模式」并保存。
2. 打开「任务」。能看到「整理纸样柜的结论」（纸样助手，北京时间 2026-12-01 00:40）和「墨线对照的结论」（墨线助手，北京时间 2026-12-01 02:05）。进行中的「还在整理的纸样」不会出现。
3. 点开一条，看结论预览，可以改名称和正文、确认分组，再点「确认写入」。回执会出现。同一任务再提交到同一分组，返回已有回执，不会再次写入。
4. 打开「活动」。这条写进样例内存的记忆会多一行 Bot、任务和完成时间。
5. 同一 Bot 的两条导入：写入后的来源说明是 `submission:<uuid> Codync <Bot 名>`。打开「设置 → 来源别名」，出现过的来源说明里是去掉这段前缀后的 `Codync 纸样助手`。把 Agent 名称填成「纸样助手」并保存，`resolveSourceWithAliases` 和 `buildActivityFeed` 的来源 id 都是 `alias:纸样助手`，活动流收成一个筛选项。各自的 `submission:<uuid>` 仍留在活动项的来源说明里，并对上不同的任务和回执，不会串线。共用样例列表里每个 Bot 只有一条已完成任务；第二条纸样任务由验收测试追加，用来锁住这一条。

本机有 Codync 2.55 的 stdio MCP，并且 Graphiti 在 `127.0.0.1:8765` 时，再复验这些：把模式改回实时，用一条真实已完成任务导入一次；Codync 断开时应看到「Codync 未连接」；写入超时后用「查一下是否已提交」核对，不要自动再提交；重启控制台后，活动流仍能对上 Bot 和任务。云端没有这些服务，上面这一段还没有在本环境做过。

## 多 Agent 交接单

一张交接单包含原始需求、验收标准、实现结论、提交 SHA 或 PR 链接、待评审问题。对照页左边是实现，右边是评审，两边都标出 Agent 和来源任务。意见可以标成采纳、需复查或暂缓。双方一致时可以直接生成记忆草稿；有分歧时草稿保留双方依据和最终选择；评审失败时显示失败，实现结果仍留在单子上。确认草稿复用现有 `add_memory` 和写入回执，`source_description` 以 `submission:<uuid>` 开头。规格在 [docs/PRD.md](docs/PRD.md) 第 22 节。

本页没有接进工作台主导航。预览入口：

```bash
npx vite --config apps/web/vite.handoff.config.ts
```

预览页在 `http://127.0.0.1:5175/handoff.html`，`/api` 代理到 `127.0.0.1:4177`。交接单写在 `agent-handoffs.json`，与 `settings.json`、`receipts.json` 同一目录。开发时是 `apps/server/data/agent-handoffs.json`，该目录已忽略。像密钥的正文会拒绝保存。

三份虚构样例用来验收，不连接 `127.0.0.1:8765`：

1. 先把模式改成样例。预览页上有「改用样例模式做验收」，也可以 `PUT /api/settings`，只把 `mode` 设为 `sample`。
2. 「载入双方一致」：实现方是 Cursor，任务 `cursor-task-beijing-time`。可以改实现结论、保存，并复制评审提示。提示要求逐条给出结论、代码依据和剩余问题。直接生成草稿后点「确认写入样例」。回执写明没有发送到 Graphiti，来源说明以 `submission:` 开头。
3. 「载入双方分歧」：草稿先不出现。把意见标为采纳后，草稿同时显示实现依据、评审依据和可编辑的最终选择。
4. 「载入评审失败」：页面显示失败。原始需求、实现结论和提交引用还在，没有确认按钮。可以改交接单，再复制评审提示。

再次载入同一份样例会恢复原文。刷新页面后，从「已保存的交接单」打开，编辑过的内容还在。时间显示为北京时间（Asia/Shanghai）。

## 项目任务准备

独立页面 `http://127.0.0.1:5173/tasks.html`（构建后是 `http://127.0.0.1:4177/tasks.html`）。工作台左侧导航这次不加入口，集成时再接。

页面保存项目名称、Graphiti 分组、Codync Bot 和工作目录。分组决定检索哪一组记忆。Bot 和目录只记下来，这一轮不向 Codync 派单。编辑项目之后，已经生成的草稿仍用创建时的分组和目标。

事实复用 `POST /api/query/facts`。默认先看当前有效的事实；勾选「显示历史决策」后才能把旧决定作为历史背景加入。只有勾选的事实进草稿。重新搜索会保留已选项。切换项目要重新确认。

草稿包含目标、验收标准、项目约束、事实快照和来源 UUID。「发送前预览」和「复制任务到 Codync」是同一段文字，可直接贴给 Codync Bot。保存时记下当时的事实快照。

文件是 `task-prep.json`，与 `settings.json` 同一目录。开发时是 `apps/server/data/task-prep.json`，该目录已忽略，不进仓库。写入是临时文件再改名，模式 `0o600`，解析时丢掉未声明字段。规格在 [docs/PRD.md](docs/PRD.md) 第 23 节。

样例演示：打开 `/tasks.html`，改成样例模式。建两个项目，分组分别是 `task-north` 和 `task-south`。在北窗搜索「任务准备样例」，勾选两条当前决定和一条历史决定。复制文本里只有这三条，历史项标成「历史背景」，南窗和没勾选的「操作日志」都不会出现。重启后再打开，项目和草稿还在。不要为了看这个去连接 `127.0.0.1:8765`。

## 派单

左侧导航在「写入」之后有「派单」。样例模式下用模拟 Codync 走完：确认草稿、`thread_launch`、刷新跟踪（排队、执行、等待你审批、完成）、换一个 Bot 评审、确认入库、用检索测试核对。规格在 [docs/PRD.md](docs/PRD.md) 第 24 节。

已保存的项目任务草稿来自 `task-prep.json`。还没有草稿时，派单页使用契约样例。实现和评审的任务引用记在 `dispatch-runs.json`，不改写第 22 节的交接单文件。派单和导入共用 `CodyncCaller`。

样例演示不要连接 `127.0.0.1:8765`。在「连接设置」保存「样例模式」，打开「派单」，对「北窗纸样」确认并派单，然后反复点「刷新跟踪」，直到交接里出现实现结论。评审 Bot 选「墨线 Codex」，发起评审并刷新到完成。填上最终决策、理由和适用范围，点「确认入库并用检索测试验收」。回执分组应是 `dispatch-north`，检索为命中。

在 Mac 上用真实 Cursor 实现、Codex 评审、确认入库、再在新会话里检索的步骤写在第 24.6 节。云端没有本机 Codync 和 Graphiti，不能把那段当成已经跑过。
