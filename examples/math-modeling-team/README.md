# math-modeling-team

可复用的静态多 agent 建模能力库；不是顶层内置 flow（本目录没有 `flow.spec.js`）。

每个 flow 都接收 `projectDir`（path）并在其中共享读写，内部用静态 `loop` / `sequence`
实现讨论或审核闭环：

| 目录 | 静态内部结构 | 产物 |
|---|---|---|
| `scout` | 题目分析员 → 信息检索员 → 汇总员 | `scout/*.md`、`01-scout.md` |
| `research-team` | 每轮提案人 A/B/C **并行** → 批判者 → 主持人；最多 3 轮直到 consensus | `research/*.md`、`02-research.md` |
| `math-audit` | 建模者 ↔ 审核者；最多 4 轮直到 `audit.ok` | `03-math.md`、`03-audit.md` |
| `code-verify` | 实现者 → `python solution/solve.py` → 验收者；最多 3 轮直到 `audit.ok` | `solution/`、`04-code.md` |
| `paper-review` | 写作者 ↔ 审稿人；最多 3 轮直到 `verdict=='accept'` | `paper/paper.md`、`paper/review-*.md` |

所有 flow 声明 `sharedWorkspace: '{state.projectDir}'`，成员 agent 使用共享项目目录作为
session cwd，在 `workspace-write` 下工作；不再需要 `danger-full-access`。每个角色另有
`allowTools` 和 `workspaceWriteRoots`（例如提案人只能写自己的 `proposal-a/b/c.md`，
审稿人只能写 `paper/review-*.md`），因此并行提案不会互相覆盖；设置写根后该 agent 的
进程工具被拒绝。`code-verify` 的 `python solution/solve.py` 使用 `sandbox: 'workspace-write'`。

所有能力 flow 声明 `returns: { stageStatus, summary, issues }`；`summary` 来自对应的
agent store，`stageStatus`/`issues` 由结束时的 `code` 节点填充；`scout` 还用一个
命令节点检查 `01-scout.md` 存在且非空。顶层 gate/advisor 只读取这个稳定契约，
不依赖 `audit.ok` 等内部字段。
`research-team` 的提案分支使用 `parallel`，共享 state 时只写各自的 key 和文件。

`math-modeling-static` 和 `math-modeling-dynamic` 复用这些 flow；也可以单独通过路径加载，
例如 `flow: './examples/math-modeling-team/research-team'`，输入 `{ projectDir }`。
