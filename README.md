# Graphiti 共享记忆

本机 Graphiti 运维与子图控制台。它只作为已经在跑的 Graphiti MCP 的客户端，默认连接 `http://127.0.0.1:8765/mcp`（无尾斜杠；Graphiti v0.32.1 + relate-db 1.0.1）。不打开数据库文件，不启动第二个写入进程，不提供清空整张图或 Cypher 输入。

规格见 [docs/PRD.md](docs/PRD.md)。许可证是 MIT。

## 当前进度

| 阶段 | 状态 | 说明 |
| --- | --- | --- |
| 1. 规格、脚手架、应用壳、回环绑定 | 已完成 | 中文 PRD、workspaces、回环校验、脱敏、应用壳。 |
| 2. 运维控制台 | 已完成 | 状态探测、事实/节点/片段查询、add_memory、脱敏日志、启动守卫、样例模式。 |
| 3. 子图可视化 | 已完成 | 2D/3D、三种边线型、类型筛选、侧栏、从查询结果跳转。真实图只是搜索加最近片段拼出的子图。 |
| 4. Mac 打包准备 | 已完成 | `docs/PACKAGING.md` 和 `npm run pack:mac`。本环境是 Linux，没有生成 DMG。 |
| Codync 任务结论 | 已接线，待审阅 | 样例可导入。同一 Bot 的两条导入去掉提交标识后共用别名。本环境没有连接真实 Codync，也没有连接 `127.0.0.1:8765`。 |

接手时从 `docs/PRD.md` 里第一个未完成阶段的进入标准做起。每完成一个阶段单独提交，并更新本表。

## 实时连接

默认 MCP 地址是 `http://127.0.0.1:8765/mcp`。实机上无尾斜杠的 `POST /mcp` 会接受请求；`POST /mcp/` 返回 307，Location 指向无尾斜杠。客户端在请求前把已保存的 `/mcp/` 收成 `/mcp`，因此不用重填，也不跟随重定向。非回环地址仍然拒绝。本环境没有真实 Graphiti 进程，不能据此声称已经连上过 `127.0.0.1:8765`。

## 实时 MCP 解析

公共解析层同时接受工具的直接 payload，以及 `structuredContent` 或文本 JSON 里的 `{ result: payload }`。解开后如果有非空字符串 `error`，搜索接口返回失败而不是空列表，写入接口也不会显示已入队。没有 `error` 的空事实列表仍表示这次搜索没有命中。

这项用假 MCP 回归，不依赖本机 `127.0.0.1:8765`。本环境没有真实 Graphiti 进程，不能据此声称已经连上过共享记忆服务。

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

默认是实时模式：如果 `127.0.0.1:8765` 上没有 Graphiti，状态页会显示未连接，写入不可用。在状态页把模式改成「样例」并保存，可以在内存里试用查询和写入，不会接触 MCP。

图谱页画的是子图：一次搜索，加上最近片段带出来的节点和边。页面上写明了这不是全图。失效边默认隐藏，打开「显示已失效边」后，虚线表示这次子图里看得到替代关系，点线表示失效但没有看到替代边。`expired_at` 单独出现不会把边画成失效。

`npm run build && npm start` 会在 `127.0.0.1:4177` 同时提供界面和 API。开发时用 `npm run dev`，界面在 `http://127.0.0.1:5173`。

Mac 安装包的步骤在 [docs/PACKAGING.md](docs/PACKAGING.md)。`npm run pack:mac` 只在 macOS 上打 DMG。这里是 Linux，仓库里没有 DMG。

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

左侧导航有「设置」。可以把多条不同的 `source_description` 归到同一个 Agent 名称。保存后，活动流的来源标签、筛选项和按来源筛选的结果马上改用这套映射，不用重启。归到同一个名称的说明在筛选器里只占一项；选中后，这些说明的片段都会出现。

没有用户别名时，内置映射保持原样：两条「手动导入」仍然是两个筛选项。比较前若来源说明以 `submission:<uuid> ` 开头，先去掉这一段，再按全文相等匹配别名。`ResolvedSource.sourceDescription` 仍保留原文，活动项上还能看到各自的提交标识。其余前缀相近不会并到一起。取消映射后，该说明回到「来源未知」。

别名写在 `source-aliases.json`，与 `settings.json`、`receipts.json` 同一目录。开发时是 `apps/server/data/source-aliases.json`，该目录已忽略，不进仓库，也不进浏览器本地存储。像密钥的来源说明或 Agent 名称会拒绝保存。规格在 [docs/PRD.md](docs/PRD.md) 第 18 节。

样例演示：状态页改成样例模式，打开「设置」，把 `local-agent-migration import-ready` 和 `共享记忆-可导入事实草稿.md (2026-11-30)` 都填成同一个 Agent 名称并保存，再打开「活动」查看筛选和标签。

备份也在这一页。点「导出映射」会在浏览器里下载只含版本和映射的 JSON，格式与 `source-aliases.json` 相同。再点「从文件导入」选择这个文件：新增、重复和冲突会先预览。重复的不改。冲突默认保留已保存的名称，勾选后才覆盖。像密钥或格式不对的行不会写入。写入后不用重启，回到「活动」就能看到新标签。不是 JSON，或 `version` 不是 1 时，页面会说明没有写入。规格在 [docs/PRD.md](docs/PRD.md) 第 18.5 节。

## Codync 任务结论

左侧导航有「任务」，渲染 `apps/web/src/codync/CodyncPage.tsx`。样例模式不启动 Codync 子进程，列表来自 `packages/domain/src/codync.ts` 的共用样例。实时模式用 stdio：`CODYNC_MCP_ARGV` 是 JSON 数组时用它，否则用 `codync-host mcp`。令牌只放在环境变量 `CODYNC_MCP_TOKEN`，不进参数、数据文件、日志或接口响应。导入记录写在数据目录的 `codync-imports.json`，和 `receipts.json` 同级。

本环境没有连接过真实 Codync，也没有连接过 `127.0.0.1:8765` 上的 Graphiti。这里是 Linux，不打 DMG。

样例怎么点：

1. 打开状态页，把模式改成「样例」并保存。
2. 打开「任务」。能看到「整理纸样柜的结论」（纸样助手，北京时间 2026-12-01 00:40）和「墨线对照的结论」（墨线助手，北京时间 2026-12-01 02:05）。进行中的「还在整理的纸样」不会出现。
3. 点开一条，看结论预览，可以改名称和正文、确认分组，再点「确认写入」。回执会出现。同一任务再提交到同一分组，返回已有回执，不会再次写入。
4. 打开「活动」。这条写进样例内存的记忆会多一行 Bot、任务和完成时间。
5. 同一 Bot 的两条导入：写入后的来源说明是 `submission:<uuid> Codync <Bot 名>`。打开「设置」，出现过的来源说明里是去掉这段前缀后的 `Codync 纸样助手`。把 Agent 名称填成「纸样助手」并保存，`resolveSourceWithAliases` 和 `buildActivityFeed` 的来源 id 都是 `alias:纸样助手`，活动流收成一个筛选项。各自的 `submission:<uuid>` 仍留在活动项的来源说明里，并对上不同的任务和回执，不会串线。共用样例列表里每个 Bot 只有一条已完成任务；第二条纸样任务由验收测试追加，用来锁住这一条。

本机有 Codync 2.55 的 stdio MCP，并且 Graphiti 在 `127.0.0.1:8765` 时，再复验这些：把模式改回实时，用一条真实已完成任务导入一次；Codync 断开时应看到「Codync 未连接」；写入超时后用「查一下是否已提交」核对，不要自动再提交；重启控制台后，活动流仍能对上 Bot 和任务。云端没有这些服务，上面这一段还没有在本环境做过。

## 按项目查询的只读连接器

Codync Bot 用的本机 MCP 连接器只读。启动配置绑定一个 Graphiti 分组，三个工具是按项目检索、按 UUID 取事实、按来源片段溯源。请求不能改分组，也不会在没写分组时回退到 `main`。返回事实、有效期、事实 UUID 和来源 UUID；正文不在可读窗口里时保留来源 UUID 和范围说明。

设置页可以生成并复制 Codync Custom connector JSON，对现有连接器做一次只读测试，也可以在同一页试用搜索事实、查看单条事实和追踪来源。试用的分组来自当前项目绑定，切换项目会清空上一组结果。入口和回环地址由服务器决定，请求不能带命令、路径、凭据或另一套地址。可粘贴的配置和验收命令在 [docs/project-memory-connector.md](docs/project-memory-connector.md)。样例验收：

```bash
npm test
npm run typecheck
npm run build
npm run accept:project-memory
```

云环境没有真实 Graphiti，也没有 Codync 桌面。`accept:project-memory` 用样例进程验收。设置页生成的路径属于运行控制台的那台机器。接到 `127.0.0.1:8765`、把 JSON 贴进 Mac 上的 Codync，这两步要在本机做。公共导航没有改。

## 多 Agent 项目记忆验收

检索测试页现在可以在每个分组里保存多条用例。一条用例包括查询词、Top K、预期命中的事实 UUID、预期排除的事实 UUID，以及可选的核对时间。重跑后分列两层：原始检索是这次 Top K；「当时可作决策」只留下核对时间上仍然有效的事实。`expired_at` 不参与。未填核对时间时，决策层用这次运行的时刻。

结果分成命中、漏召回、错误纳入、已排除和请求失败。用例是否通过只看决策层。请求失败不会改掉上次排名，也不会覆盖上次成功运行。页面可以对照上次成功运行，并沿用原来的事实跳转和来源追溯。旧的 `retrieval-tests.json` 仍能打开：没有新字段的用例当作只有预期命中。

左侧导航没有新增入口，仍是原来的「检索测试」。规格在 [docs/PRD.md](docs/PRD.md) 第 23 节。

样例演示不连接 MCP。状态页改成样例，打开「检索测试」，点「载入三套样例」，再点「重跑全部用例」：

| 套 | 通过时看到 | 故意失败时看到 |
| --- | --- | --- |
| 验收同名项目 | 分组 main 只命中甲，field 的乙被排除 | 在 field 里要求甲：漏召回；乙仍在结果里：错误纳入 |
| 验收更换负责人 | 2026-03-15 的决策层只有沈昭。裴宁在原始结果里，但当时还不能作决策 | 2026-08-01 仍要求沈昭：原始命中、决策层漏召回；裴宁被错误纳入 |
| 验收有效期重叠 | 2026-07-01 苏晚和顾川都在决策层 | 同一时刻排除顾川：错误纳入 |

再次载入会把这六条恢复成未运行，你自己加的用例还在。查询词「（样例）MCP 超时」仍用来看请求失败。本环境没有真实 Graphiti，实时模式下的同一条路径要在本机 MCP 上再看一次。

## 检索回归对照

检索测试页可以把一次已经跑完的结果存成基线。基线按连接（样例或实时，加上规范化后的回环地址）、项目和分组分开。验收样例的项目名是「同名项目」「交接项目」「重叠项目」。文件是 `retrieval-baselines.json`，只保存事实 UUID、排名、有效期状态和预期角色，不保存事实正文、来源原文或凭证。

下一次运行对照四件事：必要证据还在不在、有效和失效有没有对调、Top K 排名、别的分组的事实有没有混进来。查询词、Top K 或核对时间变了，标成配置漂移。请求失败标成没跑完，不记成回退。连接、项目或分组对不上的基线不参与判回退。相对基线回退之后，下一次又对齐，标成已回到基线。

样例演示不连接 MCP。状态页改成样例，打开「检索测试」，载入三套样例并重跑，把「同名项目 · main 只命中甲」存成基线，再重跑一次。这一次应显示与基线一致。把该用例的 Top K 改掉后，对照改为配置漂移。

## 派单前引用检查

保存草稿时选定的事实，可以在派单前按原来的分组和事实 UUID 再读一遍。结果分成仍有效、已失效、当时主动选作历史背景、当前无法核实。已失效的引用单独列出；保存时就选成历史背景的，不放进这一类。核实使用 `get_entity_edge`，不用 `search_memory_facts` 的 Top K。跌出 Top K 的事实仍按 UUID 核实。

暂时无法核实的引用保留旧快照。依据或来源有变化时，页面展示草稿和当前两边的原文、有效期和来源，由操作者勾选后才更新草稿。接口不保存任务草稿。

`POST /api/task-citations/check` 做核实。`POST /api/task-citations/apply` 只更新请求里点名的、并且这次读到了的引用。任务预览页渲染 `apps/web/src/citation/CitationCheckPanel.tsx`，用 `onDraftChange` 写回自己的草稿。本功能不改左侧导航。规格在 [docs/PRD.md](docs/PRD.md) 第 24 节。

样例页：

```bash
npx vite --config apps/web/vite.citation.config.ts
```

打开 `http://127.0.0.1:5175/citation.html`。先把模式改成「样例」。五条样例覆盖仍有效、后来失效、主动历史背景、服务超时，以及跌出 Top 4 仍能按 UUID 核实。云环境没有真实的 `127.0.0.1:8765`，用这页和样例接口验收。真实 MCP 上的 `get_entity_edge` 需要在本机再看一次。
## 项目任务准备

工作台左侧有「项目」，从准备草稿、按 UUID 复核引用，到样例 Codync 派单、评审和回写。左侧也保留「派单」，打开同一张派单页。独立页面仍是 `http://127.0.0.1:4177/tasks.html`。

页面保存项目名称、Graphiti 分组、Bot 名称、Bot ID 和工作目录。分组决定检索哪一组记忆。保存草稿时冻住 Bot ID 和目录，派单读的就是这份 `task-prep.json`。编辑项目之后，已经生成的草稿仍用创建时的那一份。

事实复用 `POST /api/query/facts`。默认先看当前有效的事实；勾选「显示历史决策」后才能把旧决定作为历史背景加入。只有勾选的事实进草稿。重新搜索会保留已选项。切换项目要重新确认。

草稿包含目标、验收标准、项目约束、事实快照和来源 UUID。「发送前预览」和「复制任务到 Codync」是同一段文字，可直接贴给 Codync Bot。保存时记下当时的事实快照。

文件是 `task-prep.json`，与 `settings.json` 同一目录。开发时是 `apps/server/data/task-prep.json`，该目录已忽略，不进仓库。写入是临时文件再改名，模式 `0o600`，解析时丢掉未声明字段。规格在 [docs/PRD.md](docs/PRD.md) 第 25 节。

样例演示：状态页改成样例，打开「项目」。建两个同名项目，分组分别是 `task-north` 和 `task-south`，Bot ID 用 `bot-cursor`，目录用 `/Users/demo/paper-studio`。在北窗搜索「任务准备样例」，勾选两条当前决定和一条历史决定。预览里只有这三条。复核引用后确认派单，刷新跟踪到完成，再用墨线 Codex 评审。确认入库后，回执分组是 `task-north`，检索为命中。刷新后仍是同一条草稿和任务编号。不要为了看这个去连接 `127.0.0.1:8765`。

## Graphiti 与 Codync 本机集成诊断

左侧导航有「集成诊断」，渲染 `apps/web/src/diagnostic/IntegrationDiagnosticPage.tsx`。打开时默认是样例场景，不连接 `127.0.0.1:8765`，也不启动 `codync-host`。样例和本机结果用不同的状态标出来：样例、尚未接线、未配置、离线不会写成同一种「通过」。

诊断只调用只读工具。它不派单，不调用 `add_memory`，也不创建任务。空任务列表、权限不足、凭证失效、命令不可用和服务断开仍然分开。页面和可复制摘要只含脱敏结果：令牌变为 `[已隐藏]`，家目录收成 `~`，不展示事实正文和线程正文。

本机探测复用当前进程里的 Graphiti MCP 客户端和 Codync 只读客户端。命令沿用 `CODYNC_MCP_ARGV`，没有时用 `codync-host mcp`；若设置了回环的 `CODYNC_MCP_URL`，走同一条地址校验。找不到命令是「未配置」，命令在但握手失败是「离线」。没有注入探针时仍显示「尚未接线」，并且不会去连真实服务。

派单回写、手动写入或任务导入可以带着原来的 `submissionId` 打开诊断。诊断页也可以粘贴一个已经存在的提交标识，调用现有的 `POST /api/receipts/:submissionId/check`。核对失败可以再查。这次请求不会重新提交。回执上的样例或实时，跟当前控制台模式一致，和上面选中的诊断场景不是同一件事。

规格和 Mac 实测步骤在 [docs/INTEGRATION_DIAGNOSTIC.md](docs/INTEGRATION_DIAGNOSTIC.md)，契约在 [docs/PRD.md](docs/PRD.md) 第 27 节。云主机没有真实的 Graphiti 或 Codync，验收用样例场景。

```bash
npx vite --config apps/web/vite.diagnostic.config.ts
```

独立预览在 `http://127.0.0.1:5175/diagnostic.html`，需要本机 API `http://127.0.0.1:4177`。正常使用从主界面左侧导航进入。

## 多 Agent 交接单

项目工作台的当前任务可以创建、查看和重新打开这一次派单的交接单。服务端按 run 读取实现和评审的 Bot、任务编号、任务目标、草稿冻结的分组和已复核引用。浏览器不提交这些身份。再次打开仍是同一张单，不会另存一份，也不会盖掉已经保存的编辑。同名项目按项目编号和分组分开。确认记忆仍走现有 `add_memory` 和写入回执，分组用草稿上的那一个。

规格在 [docs/PRD.md](docs/PRD.md) 第 28 节。预览页仍然可以单独打开：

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

从项目工作台验收时，用样例派单走完实现和评审，再点「打开交接单」。刷新后地址是 `#workbench/<草稿 ID>/handoff/<run ID>`，打开的仍是刚才那张。改一句实现结论并保存，再点「重新打开」，这句话还在。再建一个同名、分组不同的项目，交接单和写入分组都跟各自的草稿走。
