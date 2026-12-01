# 按项目查询记忆的只读 MCP 连接器

给 Codync Bot 用的本机只读连接器。它复用 Graphiti 控制台已经在用的三条只读路径：事实查询（`search_memory_facts`）、按 UUID 取事实（`get_entity_edge`）、片段溯源（`get_episodes` 与 `get_episode_entities`）。不新增写入，不调用 `clear_graph`，不打开数据库文件。

启动时用环境变量绑定**一个** Graphiti 分组。三个工具的参数里都没有分组字段。请求里如果出现 `group`、`group_id`、`group_ids`、`groupId` 或 `groupIds`（包括嵌套），这一次调用失败，不会改用那个分组。`GRAPHITI_MEMORY_GROUP` 没写或是空白时进程直接退出，不会回退到控制台的默认分组 `main`。`GRAPHITI_MEMORY_MODE` 也必须写成 `sample` 或 `live`，没有默认模式。

实时模式只连接回环上的 Graphiti MCP，默认 `http://127.0.0.1:8765/mcp`。非回环地址在启动时拒绝。样例模式使用本进程里的虚构记忆，不连接 `127.0.0.1:8765`。

控制台自己的 HTTP 仍只绑定回环地址。这个连接器走标准输入输出，不再开端口。

## 三个只读工具

| 工具 | 作用 |
| --- | --- |
| `query_project_memory` | 按项目名在绑定分组里检索。返回事实正文、`validAt` / `invalidAt`、时间状态、事实 UUID 和全部来源 UUID。没有命中时 `ok: true` 且 `empty: true`。超时是失败，不会变成空列表。 |
| `get_project_fact` | 按事实 UUID 读取。`group_id` 必须等于绑定分组；别的分组、或上游没给 `group_id`，都返回 `found: false`，不带正文。 |
| `trace_project_sources` | 按来源片段 UUID 取正文。读得到的返回原文；超出当前可读窗口（该分组最近 30 条）的放进 `missing`，保留 UUID 和 `rangeNote`，不编造正文。关联事实同样先按绑定分组丢掉。 |

有效期沿用控制台的 `temporalPhase`：已失效只看 `invalid_at`，尚未生效只看 `valid_at`。`expired_at` 单独出现不会把事实判成已失效。已失效的事实仍然返回。

## 粘贴到 Codync

Extensions → Connectors → Custom connector → Config。把下面整段贴进去，并把 `node` 参数里的路径换成这台机器上的绝对路径。样例模式不需要本机 Graphiti 进程。

```json
{
  "mcpServers": {
    "graphiti-project-memory": {
      "command": "node",
      "args": [
        "/ABS/PATH/graphiti-UI/apps/server/dist/projectMemoryMcp.js"
      ],
      "env": {
        "GRAPHITI_MEMORY_GROUP": "alpha-memory",
        "GRAPHITI_MEMORY_MODE": "sample"
      }
    }
  }
}
```

也可以选 Command，不贴 JSON：

- 命令：`node /ABS/PATH/graphiti-UI/apps/server/dist/projectMemoryMcp.js`
- Environment，每行一个：

```
GRAPHITI_MEMORY_GROUP=alpha-memory
GRAPHITI_MEMORY_MODE=sample
```

接到已经在跑的共享记忆时，把模式和地址改成下面这样，分组写成那个项目真实的 `group_id`。不要在工具参数里再传分组。

```
GRAPHITI_MEMORY_GROUP=你的分组
GRAPHITI_MEMORY_MODE=live
GRAPHITI_MCP_URL=http://127.0.0.1:8765/mcp
```

先构建再启动：

```bash
npm ci
npm run build
GRAPHITI_MEMORY_GROUP=alpha-memory GRAPHITI_MEMORY_MODE=sample npm run project-memory
```

## 验收

仓库里用样例和假 MCP 跑回归，不依赖 `127.0.0.1:8765` 上的真实 Graphiti。覆盖这些情况：

- 两个分组里有同名项目，查询只返回绑定分组的事实
- 按 UUID 读取另一分组的事实时不返回正文；上游若忽略分组把别的 `group_id` 或空 `group_id` 送回来，也会丢掉
- 已失效事实仍返回，并标成「已失效」
- 来源片段不在最近 30 条里时，保留 UUID 和范围说明，不返回另一分组的正文
- 超时是工具失败
- 没有命中是成功的空结果
- 请求里带分组参数时失败，绑定分组不变

本地先跑质量门，再跑验收脚本（脚本会启动样例模式的标准输入输出进程）：

```bash
npm test
npm run typecheck
npm run build
npm run accept:project-memory
```

脚本退出码为 0 即样例验收通过。它还会确认：不设置 `GRAPHITI_MEMORY_GROUP` 时进程以非零退出，并说明不会回退到默认分组。

## 需要在本机复验

云环境没有 Codync 桌面，也没有真实的 Graphiti 进程。下面两项要在你自己的机器上做：

1. 把上面的 Config 贴进 Codync Custom connector（路径换成绝对路径）。连接器应能启动，并只列出这三个只读工具。向 Bot 查询「同名项目」，应只看到 alpha 分组的两条样例，其中一条是已失效。
2. 把环境改成 `live` 和你的真实分组，且 Graphiti 已在 `127.0.0.1:8765` 监听。用一条只存在于该分组的项目名试查询。非回环的 `GRAPHITI_MCP_URL` 应导致进程拒绝启动。

公共导航和跨分支接线不在这个改动里。
