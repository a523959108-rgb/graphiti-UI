# Graphiti-UI 前端约定

视觉与交互以仓库根目录 [DESIGN.md](DESIGN.md) 为准。

[Stitch · Graphiti-UI 设计系统 v1](https://stitch.withgoogle.com/projects/6760586702636656965)

后续前端 PR 优先复用共享令牌和组件。新页面需要通用的变体时，在共享组件中实现并补充到组件预览。

## 组件导入入口

共享组件位于 `apps/web/src/ui`：

```ts
import { Button, Feedback, SelectableList, StatusLabel, Workspace } from "../ui";
```

令牌位于 `apps/web/src/ui/tokens.css`，组件样式位于 `apps/web/src/ui/ui.css`。应用和组件预览通过 `apps/web/src/styles.css` 引入两者。

| 导出 | 用途 |
| --- | --- |
| `Button` | 主按钮、次按钮、文字按钮，含禁用和加载 |
| `StatusLabel` | 有效、待核对、失效、尚未生效等文字加颜色 |
| `Workspace` | 列表与详情。查询用约 60:40，`split="editor"` 给任务导入的编辑区 |
| `SelectableList` | 可键盘移动的列表，选中行使用深绿左边线和淡绿底。可选行首控件，用来放批量选择 |
| `Feedback` | 加载、空结果、请求失败、来源不可读 |

## 开发预览

组件预览使用独立的本地 Vite 入口。

```bash
npx vite --config apps/web/vite.components.config.ts
```

打开 `http://127.0.0.1:5175/components.html`。该页只渲染上述组件的状态。

## 页面参考

- 查询页展示结果列表与证据详情的组合。
- Codync 任务导入展示任务列表、编辑区及写入回执。
- 协作工作台参考 Stitch 的任务队列、任务详情和共享上下文三栏。
