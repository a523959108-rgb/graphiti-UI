# Codync 本机验收

这条命令用来在本机重跑 Graphiti 与 Codync 的验收。它复用已经接上的只读诊断，以及现有的记忆回写和导入去重。不另开一条写入通道，也不派单。

默认是只读。写入要同时写上已授权的测试 Bot 和独立测试分组。云主机和持续集成只跑内置夹具，不连接本机服务。真实写入由使用者在已经配好的测试环境里执行。

诊断页的规则仍在 [INTEGRATION_DIAGNOSTIC.md](INTEGRATION_DIAGNOSTIC.md)。集成诊断页里的「Codync 验收」调用 `POST /api/integration/acceptance`，走的是同一份验收和同一份脱敏报告。原来的 `POST /api/integration/diagnose` 仍然只读。

## 命令

在仓库根目录：

```bash
npm test
npm run typecheck
npm run accept:codync -- --fixture unconfigured
npm run accept:codync -- --fixture read-only
npm run accept:codync -- --fixture permission
npm run accept:codync -- --fixture timeout
npm run accept:codync -- --fixture duplicate
npm run accept:codync -- --fixture redaction
```

`--json` 打印同一份报告。夹具的退出码是 0 表示这份夹具的预期结果已经出现。`unconfigured` 的预期就是「未配置」，不是连上了服务。

不带 `--fixture` 时检查本机：

```bash
npm run accept:codync --
npm run accept:codync -- --bot <已授权的测试 Bot>
```

实机写入：

```bash
npm run accept:codync -- --write --bot <已授权的测试 Bot> --group <独立测试分组>
```

分组不能是 `main`。Bot 标识只允许字母、数字、点、下划线和短横线。少了其中一个，命令以状态 2 退出，不会连接服务。

## 报告里的步骤

每次都按这个顺序给出结论：

1. Graphiti 配置
2. Graphiti 握手
3. Graphiti 只读查询（只报条数）
4. Codync 配置
5. Codync 握手
6. 目标 Bot 能力（级别、能否读取、能否派单、工作目录）
7. 已完成任务（只报条数）
8. 合成结论
9. 脱敏

前面的步骤没通过时，后面标成未检查，不会把失败说成 0 条任务。只读模式的合成结论是「未执行」。

工作目录里的 `/Users/<名字>` 和 `/home/<名字>` 会收成 `~`。令牌、`cdy_mcp_…`、Bearer 和密钥赋值会变成 `[已隐藏]`。任务正文和合成结论的正文都不进入报告。

## 夹具

| 夹具 | 预期 |
| --- | --- |
| `unconfigured` | Graphiti 与 Codync 都是未配置。不握手，不写。 |
| `read-only` | 握手成功。目标 Bot 可以读取、不能派单。任务列表是空任务列表。不调用 `add_memory` 或 `thread_launch`。 |
| `permission` | 已经连上，但授权列表里没有目标 Bot。任务列表不写成空任务列表。不写入，不派单。 |
| `timeout` | 合成结论走现有回写时超时。回执状态是暂未确认，按提交标识仍能找到。再提交一次返回已有回执，`add_memory` 只出现一次。 |
| `duplicate` | 第一次写入后，核对能找到对应片段。再提交一次返回同一条回执，没有重新写入。 |
| `redaction` | 探测原文里故意放了凭证、家目录和任务正文。报告里这些都不再出现。 |

夹具使用 `http://127.0.0.1:9/mcp` 这种不会去连共享服务的地址，也不会启动 `codync-host`。

## 实机写入

先完成只读检查。Graphiti 地址必须是回环；地址里带了用户名、密码或令牌时直接拒绝，输出里不出现这串地址。Codync 沿用控制台的 `CODYNC_MCP_ARGV` 或回环 `CODYNC_MCP_URL`。令牌只放在 `CODYNC_MCP_TOKEN`，不要写进参数。

目标 Bot 必须出现在 `worker_capabilities` 的授权列表里。级别是 `read` 时仍然可以写入这条合成结论，因为走的是现有记忆回写，不是派单。命令不会调用 `thread_launch`、`thread_send` 或 `thread_read`。

合成结论的名称是「Codync 联调验收」。正文只留在现有回写参数里，用来让回执和片段对上同一个提交标识。同一次运行会再提交一遍同一个测试 Bot、同一个合成任务和同一个分组。第二次命中现有导入记录，返回已有回执，`resubmitted` 为否。

回执和导入记录写在 `apps/server/data/codync-acceptance/`。这个目录已经在忽略列表里。再跑一次同样的 `--bot` 和 `--group` 会读到上一次的记录，不再调用 `add_memory`。换一个分组才会另写一条。

核对使用现有的 `POST /api/receipts/:submissionId/check`。找不到片段时保持暂未确认，不会自动再提交。

## 不要写进报告或仓库的内容

- 令牌、Bearer、密钥赋值
- 任务正文，以及合成结论的正文
- `/Users/...`、`/home/...` 和其他本机绝对路径

样本输出可以提交。凭证、任务原文和个人目录不行。
