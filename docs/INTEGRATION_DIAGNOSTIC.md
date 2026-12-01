# Graphiti 与 Codync 本机集成诊断

这一页回答：Graphiti 的 MCP 能否握手并完成一次只读查询，Codync 的本机 stdio 命令是否可用，MCP 能否握手，`worker_capabilities` 授权了哪些 Bot，工作目录在哪，以及当前凭证能不能读取、能不能派单。

诊断只调用只读工具。它不派单，不调用 `add_memory`，也不把结果写进图谱。左侧导航「集成诊断」已经接上。交接单页面仍不在这里。

## 页面上有什么

左右两栏分开显示：

- Graphiti：MCP 握手、只读查询（`search_memory_facts`，查询词「集成诊断」，只显示条数）。
- Codync：本机命令、MCP 握手、授权 Bot、工作目录、读取能力、派单能力、已完成任务列表。样例场景里的命令仍是 `codync-host mcp network`。本机探测沿用控制台的 `CODYNC_MCP_ARGV`，没有时是 `codync-host mcp`；配置了回环 `CODYNC_MCP_URL` 时走这一个地址。

授权 Bot 来自 `worker_capabilities` 的 `bots`。目标 Bot 会标出来。工作目录优先用该 Bot 的 `folder`。级别 `read` 可以读取线程；`ask`、`auto`、`allow` 才可以派单。诊断在任何级别下都不会真正派单。

可复制摘要和页面用的是同一份诊断结果。令牌、`cdy_mcp_…`、Bearer 和密钥赋值会变成 `[已隐藏]`。`/Users/<名字>` 和 `/home/<名字>` 会收成 `~`。

## 四种情况不要看混

| 你看到的 | 含义 | 下一步 |
| --- | --- | --- |
| 任务列表写着「空任务列表」，`thread_list` 成功且为 0 条 | 查询成功，目前没有可见线程。其余项目都通过时，总结论仍是全部就绪 | 有新的派单之后再查看 |
| 「权限不足」，或总结论是「无目标 Bot 权限」 | 已经连上，但授权 Bot 里没有目标 Bot，或 `thread_list` 被拒绝。条数未知 | 在 Codync 的 MCP access 里授权该 Bot |
| 「凭证失效」 | 令牌无效、过期或被吊销。后面的能力和任务列表不会再调用 | 重新签发令牌，只放进本机环境。不要贴进页面、摘要或仓库 |
| 「未配置」或命令一行写着「命令不可用」 | 命令不在 PATH 里，参数不合法，或地址不是回环 | 确认 `codync-host` 已安装。诊断不会替你安装或启动它 |
| 「离线」或握手一行写着「服务断开」 | 命令已经找到，但 MCP 握手连不上 | 确认服务在运行。诊断不会替你启动它 |

握手或 `worker_capabilities` 失败时，不会继续调用 `thread_list`。所以凭证失效和服务断开不会显示成 0 条任务。

## 云主机上怎么验收

这里没有真实的 Graphiti，也没有 `codync-host`。不要把样例结果说成已经连上了 `127.0.0.1:8765`。

```bash
npm ci
npm test
npm run typecheck
npm run build
```

另开一个终端启动 API，再开样例页：

```bash
npm run dev
```

```bash
npx vite --config apps/web/vite.diagnostic.config.ts
```

也可以直接打开主界面，点左侧「集成诊断」。独立预览仍是 `http://127.0.0.1:5175/diagnostic.html`。地址可以带 `?scenario=`，取值是 `ready`、`codync-offline`、`bot-permission`、`tasks-empty`、`credential`、`read-only`。页面打开时是样例，不会自动做本机探测。依次点：

1. 全部就绪：Graphiti 已握手且只读查询成功；Codync 命令可用、已握手；目标 Bot `sample-dispatch` 的工作目录是 `~/Developer/sample-console`；可以读取，也可以派单；可见线程 2 条。
2. Codync 离线：Graphiti 两行仍是成功；Codync 命令可用，握手是服务断开；任务列表是「未检查」，不是空任务列表。
3. 可连但无目标 Bot 权限：握手成功，授权列表里只有「样例审阅」；工作目录、读取、派单和任务列表都是权限不足。
4. 再点空任务列表和凭证失效，确认它们和上面三种互不相同。凭证失效的摘要里不能出现 `cdy_mcp_`。
5. 点「本机探测」。云主机没有 `codync-host`，也没有 `127.0.0.1:8765`。这时应看到未配置或离线，而不是全部就绪，也不要把样例结果说成已经连上。没有注入探针的进程才会显示「尚未接线」。
6. 点「复制摘要」，对照下方预览，确认没有令牌和 `/Users/`。

## 和现有客户端怎么接

诊断规则在 `packages/domain` 的 `diagnoseIntegration`。服务端只负责把观察结果送进去。

`createRuntime` 调用 `createConfiguredIntegrationProbe`。Graphiti 侧复用当前的 `McpClient`，Codync 侧复用只读的 `CodyncCaller`（`probe`、`capabilities`、`listDone`）。这个调用器不是样例板，也不调用 `launch`。`createApp` 仍接受 `integrationProbe`；留空时本机探测显示尚未接线，不会连接服务。

## 核对一条已经存在的提交

写入页或任务导入超时后，点「到集成诊断核对」。诊断页也可以自己粘贴提交标识。核对只调用现有的 `POST /api/receipts/:submissionId/check`。

失败时点「再查一次」。没有这条回执就不会补写。回执上的「样例回执」或「实时回执」跟控制台模式一致，和当前选中的诊断场景不是同一层状态。诊断页不调用 `POST /api/memory`，也不调用 `POST /api/codync/imports`。

端口只允许这些动作：

- 解析 `codync-host` 是否在 PATH 中。不要把环境变量打印出来。
- Graphiti：`initialize`，成功后再 `search_memory_facts`。
- Codync：`initialize`，成功后再 `worker_capabilities`，成功后再 `thread_list`。

不要从诊断里调用 `thread_launch`、`thread_send`、`add_memory` 或 `clear_graph`。`toolsCalled` 里一旦出现只读名单之外的工具，这次结果会被作废。

`source=sample` 始终走内存样例，方便没有服务时回归。`source=live` 才调用注入的探针。导航文案在 `apps/web/src/diagnostic/handoff.ts`。

## Codync 验收

同一页下方有「Codync 验收」。它调用 `POST /api/integration/acceptance`，复用 `npm run accept:codync` 的验收服务和脱敏报告。请求只接受来源、夹具、模式、测试 Bot 和测试分组，不接受命令或凭证。

打开时是样例、只读。样例可以切换未配置、只读、无权限、写入超时、重复提交和脱敏，这些都不会连接本机服务。本机只读要点「只读验收」才会按当前配置检查。「写入合成结论」是另一条动作：先做本机探测，再从可以读取的授权 Bot 里选择，并填写不是 `main` 的测试分组。服务端会再核对。写入走现有回执、超时核对和导入去重。

`POST /api/integration/diagnose` 不因为这张面板而变成可写。说明见 [CODYNC_ACCEPTANCE.md](CODYNC_ACCEPTANCE.md)。

## Mac 上需要复验的项目

下面这些没有在 Linux 云主机上跑过。样例通过不能代替它们。

1. 安装 Node.js 22 和 Xcode Command Line Tools。在仓库里执行 `npm ci`、`npm test`、`npm run typecheck`、`npm run build`。
2. Graphiti 共享服务应已经在 `127.0.0.1:8765` 监听。不要为了诊断再启动一个写入进程，也不要打开 Relate 文件。
3. 确认 Codync 本机命令：

   ```bash
   command -v codync-host
   codync-host --version
   ```

   令牌只放在环境里，例如当前终端的 `CODYNC_MCP_TOKEN`。不要写进仓库、命令历史的提交、页面或复制出去的摘要。
4. 重启 `npm run dev`，打开主界面的「集成诊断」，点「本机探测」。这一步才会连接本机服务。
5. 对照这四次实机操作，每次看完点一次「复制摘要」：

   | 操作 | 期望 |
   | --- | --- |
   | Graphiti 与 Codync 都在运行，目标 Bot 级别至少是 `ask`，并且已有线程 | 总结论全部就绪。握手、只读查询、命令、授权 Bot、工作目录、读取和派单都成功。摘要里的目录以 `~` 开头 |
   | 停掉 `codync-host` 服务，保留命令仍在 PATH | Codync 握手为服务断开。任务列表是未检查。Graphiti 若仍在监听，它的两行保持成功 |
   | 恢复服务，在 MCP access 里取消目标 Bot 的授权 | 无目标 Bot 权限。不要显示成 0 条任务 |
   | 把令牌换成已吊销的值 | 凭证失效。摘要和页面都没有原始令牌 |
   | 把该 Bot 级别改成 Read only，并保证没有可见线程 | 可以读取、不可派单。任务列表是空任务列表，而不是权限不足或服务断开 |

6. 实机时如果 `codync-host` 的 stdio 入口不是 `mcp network`，只改 `CodyncReadPort.inspectCommand` 返回的命令和参数。诊断规则不用改，页面仍只显示端口返回并经过脱敏的命令，不显示环境变量。
