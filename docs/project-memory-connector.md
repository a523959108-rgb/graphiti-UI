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

## 从设置页生成

控制台左侧「设置」里有「项目记忆连接器」。

- 选择已有项目时，分组用该项目记录里的 Graphiti 分组，页面只展示，不能改成别的。
- 不选项目时要自己填写分组。空白不会回退到 `main`。手写 `main` 仍然表示就是这个分组。
- 模式要显式选样例或实时，没有默认。
- 「生成配置」向服务器要 JSON。入口是服务器解析的 `apps/server/dist/projectMemoryMcp.js`。实时模式的地址是设置里已经保存的回环 URL。请求不能带命令、可执行文件、凭据或另一套地址，服务器也不会按这些字段去执行。
- 「复制 JSON」复制这一段。页面上的步骤对应 Codync 的 Extensions → Connectors → Custom connector → Config。
- 「测试连接器」由用户点击后，走现有连接器代码做只读检查：`initialize`、`tools/list`，以及在绑定分组里查询样例项目「同名项目」。四种结果分开显示：还没有构建产物、Graphiti 服务不可用、没有命中、连接器可用。结果里不会出现另一分组的正文。
- 「只读试用」在同一页下方。选定项目或填写分组，并选好样例或实时之后，可以搜索事实、点开一条再读、再追踪来源。这三步分别调用 `query_project_memory`、`get_project_fact`、`trace_project_sources`。每一跳都按当前项目重新核对分组。页面上的分组来自当前绑定，不沿用上一跳的结果。切换项目、分组或模式会清空已经显示的事实和来源；迟到的响应也不会写回去。

云上的自动化用样例和假 MCP，不启动 Codync，也不连接真实的 `127.0.0.1:8765`。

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
- 设置页试用：两个同名项目只看到自己的分组；已失效事实仍返回；来源缺失时保留 UUID 和范围说明；空结果和连接失败分开；切换绑定后的迟到响应不覆盖新分组

本地先跑质量门，再跑验收脚本（脚本会启动样例模式的标准输入输出进程）：

```bash
npm test
npm run typecheck
npm run build
npm run accept:project-memory
```

脚本退出码为 0 即样例验收通过。它还会确认：不设置 `GRAPHITI_MEMORY_GROUP` 时进程以非零退出，并说明不会回退到默认分组。

## 需要在本机复验

云环境没有 Codync 桌面，也没有真实的 Graphiti 进程。设置页、只读测试和 `accept:project-memory` 都在云上用样例或假 MCP 跑过。下面这些要在 Mac 上的 Codync 里做：

1. 在那台 Mac 上打开本控制台的「设置」，选项目或填写真实分组，生成 JSON。确认 `args` 是那台机器 `npm run build` 之后的绝对路径。云上生成的 Linux 路径不能直接拿去贴。
2. 把这段 Config 贴进 Codync：Extensions → Connectors → Custom connector → Config。连接器应能启动，并只列出这三个只读工具。向 Bot 查询「同名项目」，样例模式下应只看到 alpha 分组的两条，其中一条是已失效。
3. 把模式改成实时，分组写成你的真实 `group_id`，且 Graphiti 已在设置里的回环地址监听。用一条只存在于该分组的项目名试查询。设置页里，Graphiti 没监听时应显示「服务不可用」，而不是「没有命中」。非回环地址仍应在保存设置时被拒绝。

公共导航没有新增入口。设置页原来的来源别名还在同一页下面。
