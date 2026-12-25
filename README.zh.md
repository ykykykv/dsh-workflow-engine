# @deepseek-ai/dsh-workflow-engine

[English](README.md)

DeepSeek Harness 的声明式多 agent 工作流引擎。用**数据**（flow spec + agent 配置）描述工作流，由确定性、可断点续跑、可暂停续跑的引擎执行：串行 / 并行 / 条件 / 循环编排、schema 校验的决策 agent、每 agent 记忆、每 agent 动态提示词、按 run 隔离的工作目录。

- **引擎固定、配置可换**：一个 flow = `flow.spec.js` + `agents.js` 数据模块，换文件不改引擎。
- **可控可复现**：编排由数据解释（非模型生成代码）；loop 强制 `maxIter`；决策输出 schema 校验 + turn 内自我纠正。
- **断点/暂停/续跑**：每节点 checkpoint；run 级时限到点**暂停**（不杀）并按 `runId` 续跑；取消先 checkpoint。
- **每 agent 记忆**：`memory: 'session'`（run 内复用会话）/ `'none'`（每次全新）。
- **每 agent 动态提示词**：task 由 run-state 模板构造（`{state.x}`、`{item.y}`、读取器）。

## 安装

```sh
dsh plugin --profile web add github:ykykykv/dsh-workflow-engine#v0.0.34
dsh plugin --profile headless add github:ykykykv/dsh-workflow-engine#v0.0.34
# 本地 tarball：
npm pack
dsh plugin --profile web add ./deepseek-ai-dsh-workflow-engine-0.0.34.tgz
```

GitHub 安装会拉取**源码**并靠 `prepare` 构建；pnpm ≥10 默认拦截，第一次 `add` 会失败并打印 `allowBuilds` key——把它加进该 profile 的 `pnpm-workspace.yaml` 后重跑 `add` 即可。

验证：`dsh --profile web --dump-config | grep tool-workflow-engine`

## 使用

在 `dsh web` 会话中调用 `run_workflow` 工具：

```text
run_workflow flow: 'guess-number'
run_workflow flow: 'analysis-report' input: { subject: 'AI agents in 2026' }
run_workflow flow: 'analysis-report' input: { subject: '竞品分析', sourceDir: './materials' }
run_workflow flow: 'task-decomposition' input: { bigTask: 'ship a release' }
run_workflow flow: 'roundtable' input: { topic: '团队是否应该引入每日站会' }
run_workflow flow: 'file-inspect' input: { file: './docs/notes.md', dir: './docs' }
run_workflow flow: 'dynamic-plan' input: { goal: '解释发布计划' }          # agent 生成计划 → 静态子流程
run_workflow flow: 'dynamic-supervisor' input: { goal: '梳理待办', ledgerPath: './ledger.json' }
run_workflow flow: 'math-modeling' input: { problem: '@file:./problem.md', projectDir: './modeling-project' }
run_workflow flow: 'math-modeling-static' input: { problem: '@file:./problem.md', projectDir: './modeling-static' }
run_workflow flow: 'math-modeling-dynamic' input: { problem: '@file:./problem.md', projectDir: './modeling-dynamic' }
run_workflow flow: '/abs/path/to/my-flow'
run_workflow flow: './my-flow'                 # 相对当前会话工作区
run_workflow flow: './game' input: { subject: '@file:./docs/需求.md' }   # 导入 txt/md 文件作为提示词
```

- `flow` 解析顺序：内置名 → 绝对路径 → **相对当前会话工作区**的路径；找不到目录或 `agents.js`/`flow.spec.js` 时报错。**内置 flow 在插件包内**（`…/dsh-workflow-engine/examples/`），不在工作区（工作区只有物化参考快照）。用 `run_workflow flow: 'list'` 列出内置 flow 名。
- `input`：spec 中标记 `required: true` 的字段必须提供（如 `bigTask`、`subject`）；字符串值以 `@file:<路径>` 开头时，引擎把该 txt/markdown 文件内容读入（相对工作区或绝对，1 MiB 上限）。字符串字段声明 `path: true` 表示它是文件路径：加载时相对路径会按**会话工作区**解析成绝对路径，因为每个成员 agent 的 cwd 是各自隔离的运行工作区（`<工作区>/<flowId>/runs/<runId>/workspace/<agent>`）。
- `outputDir`：flow 声明的 `outputs` 复制到的目录（绝对或相对工作区；默认 `<工作区>/<flowId>/output`）
- `background`：省略或 `'auto'` 时，若运行预算达到 `autoBackgroundThresholdMs`（默认 5 分钟），自动注册成受管 `ctx.jobs` 后台 job 并立即返回；`false`/`'foreground'` 强制前台，`true`/`'background'` 强制后台。后台 job 必须有正的运行预算（flow 的 `defaults.runTimeoutMs` 或插件 `runTimeoutMs`）
- `autoResume`：仅后台有效，`paused` 时自动续跑的次数（`0`–`3`，默认 `0`）；每次续跑都花一个新预算窗口，因此也是 token 上限
- `takeover`：接管崩溃进程留下的过期租约（默认 false；租约还活着时会被拒绝）
- `inspect`：只返回该 flow 的能力清单，不审批、不启动运行

返回：`{ stopReason, runId, result?, outputs?, error?, message?, checkpointPath? }`；`outputs` 为 `[{from, to}]` 报告文件映射；长任务到 `runTimeoutMs` 返回 `paused` + `runId`，`message` 给出续跑命令，再用同一 `flow` + `resumeRunId` 续跑。

### 后台运行

长预算 flow（`runTimeoutMs >= autoBackgroundThresholdMs`）在省略 `background` 或传 `'auto'` 时自动使用受管 `ctx.jobs`：调用立即返回 `{ stopReason:'started', jobId, runId, capabilities, approval }`，run 在回合结束后继续跑；用 `job_output` 看进度/结果、`job_kill` 停止。phase 变化写进 job 进度行，`tool-workflow/*` 日志进 job 输出环。job 完成后结果与前台调用同一份 JSON。

- **必须给预算**：没有正 `runTimeoutMs` 的后台 run 会被拒绝（无人看管的无界运行会烧 token）。
- **`paused` 结算为 job 的 `failed`**，detail 形如 `paused: … (runId=…)`——job 词汇里没有 paused。需要自动接续就传 `autoResume`（≤3）。
- **一个 run 只有一个写者**：每次运行持有 `runs/<runId>/lease.json`（心跳/TTL 可配置，默认 5s/30s）。后台 job 持有期间手动 `resumeRunId` 会被明确拒绝；崩溃留下的过期租约需要 `takeover: true`。
- 需要同步等待时显式传 `background: false`。

### 插件配置

`apply(ctx, config)` 支持：`defaultTimeoutMs`（默认 120000）、`maxTimeoutMs`（600000）、`runTimeoutMs`（0）、`maxResultChars`（20000）、`defaultExample`（guess-number）、`leaseTtlMs`（30000）、`leaseHeartbeatMs`（5000，必须小于 `leaseTtlMs`）、`autoBackgroundThresholdMs`（300000；`0` 表示所有正预算 run 都自动后台）。跨进程测试可用环境变量 `DSH_WORKFLOW_LEASE_TTL_MS` / `DSH_WORKFLOW_LEASE_HEARTBEAT_MS` 覆盖租约配置（优先级：环境变量 > 插件配置 > 默认值），父 run 与 child run 共用。

## 编写 flow

每个 flow 是一个目录，含 `agents.js`、`flow.spec.js` 两个 JS 数据模块，以及可选的 bundle 文件：`personas/<name>.md`（供 `personaRef` 引用）与 `code/<name>.mjs`（供 code 节点引用）。节点：`agent/decision/code/command/flow/branch/sequence/parallel/map/loop/set/push/emit/break/fail`。所有节点都支持 `when`（谓词为 false 则跳过该节点；谓词里的字符串字面量必须加引号，如 `status=='yes'`，不带引号的词按 state 路径解析）；叶子节点（`agent`/`decision`/`code`/`command`/`flow`）支持 `optional: true`（失败时把 `{ error }` 写进节点的 `store` 或节点 id 并继续，效果类似 `onError: continue`，但不会覆盖节点/flow 显式声明的 `onError`）。模板只做取值（支持 `{flowId}`/`{runId}`/裸路径 `{splitResult.tasks}`），逻辑放谓词（`branch.if`、`loop.until`）。每个 `loop` 必须带 `maxIter`（`break` 须位于循环内，引擎校验）；`fail` 节点令运行以 `stopReason:'failed'` 结束。`decision` 节点可用 `routeField` 指定结构化输出中用于路由的字段，按 `cases`（键为字段值的字符串）跳转，`default` 兜底。spec 级 `defaults: { timeoutMs, runTimeoutMs }` 可覆盖插件配置的默认超时；spec 的 `timeoutMs` 被 clamp 到 `[defaultTimeoutMs, maxTimeoutMs]`（config），可调高、不可低于全局下限。续跑（resumeRunId）会恢复流程 state/stack **并恢复** session-mode agent 的会话记忆（其持久化会话被 resume；缺失则回退新建）。`runTimeoutMs` 到点会**打断在跑的 agent**（暂停优先于重试/报错）。`flowId`/`agentId`/`runId` 仅允许 `[a-zA-Z0-9_-]`（防目录穿越）。

**bundle 与哈希**：加载时解析 `personaRef`、code/tool 模块及其本地 import 图、flow/command 显式 `dependencies`，并递归纳入可达 subflow 的语义哈希，计入 `specHash`——改 persona、code 模块、声明依赖或子流程定义都会让旧 checkpoint 无法静默续跑（混跑新旧代码）。内联 code body 与 `flow.spec.js`/`agents.js` 的注释/格式变化不算单独的原始文件哈希。

### 让成员会话不出现在侧边栏

每个成员 agent 都跑在真实 DSH 会话上，因此对话会进会话存储（`~/.dsh/sessions/…`）。两个开关控制后续行为，都有**无需改 flow 的默认值**：

- `visibility?: 'listed' | 'hidden'`（flow 级 `defaults.visibility`，**插件默认 `hidden`**）——`hidden` 用 DSH 唯一的子会话标记 `origin: 'subagent'`（附带 `parentSession` 血统与 `delegationDepth: 1`）创建会话；Web 客户端会把 `origin === 'subagent'` 从所有工作区分组中过滤掉，成员不会再出现在「未分组」。注意这只是**可见性**：DSH 仍会持久化会话与投影缓存，没有“这个会话不要落盘”的开关。
- `transcript?: 'none' | 'run'`（flow 级 `defaults.transcript`，**插件默认 `run`**）——`run` 会在会话销毁前把对话以 JSONL（首行 header + 每个事件）写到 `runs/<runId>/agents/attempt-<N>/<agentId>.jsonl`，并把路径放进运行结果的 `transcripts` 映射。同一 attempt 内同一 agent 的多次调用会各写一份（`<agentId>-2.jsonl`…，结果 key 为 `attempt-<N>/<agentId>#2`…）；resume 会使用新的 attempt 目录，不会覆盖旧文件。这是与 run 绑定的持久审计副本（位于会话工作区内，通常就是跑 flow 的仓库目录）。

续跑语义是 **at-least-once**：被暂停/崩溃打断的节点可能重跑，所以 `code` 节点必须纯、未来的外部副作用（`command` 节点）必须幂等。所有终态（含 paused/cancelled）都会销毁本次运行的 agent 并导出 transcript；resume 时 session-mode agent 从持久化会话恢复。`parallel` 节点中途暂停会从它之前的 checkpoint 整体重跑；并行分支不得写同一个 state key（加载时校验）。

```js
// flow.spec.js —— 需要 listed 且不要副本的 flow 显式关闭
defaults: { visibility: 'listed', transcript: 'none' }

// agents.js —— 或按 agent 覆盖
worker: { id: 'worker', persona: '…', visibility: 'hidden', transcript: 'run', … }
```

隐藏会话无法从 Web UI 打开（不在父会话的 subagent catalog 里）；续跑不受影响（`resumeRunId` 走 agent registry 恢复，不走 session API）。会话记录不会被删除（DSH 0.2.x/0.3.0 没有删除 API），详见 CHANGELOG。

### code 节点（确定性步骤）

code 节点是与 agent 同级的一等节点：把“确定性计算”（解析/校验/变换 JSON、过滤排序去重、算术、哈希）从 LLM 手里拿回来。它不是“用代码写流程”——控制流、重试、checkpoint 仍归引擎。

```js
// flow.spec.js
normalize: { kind: 'code', run: { module: './code/normalize.mjs' }, store: 'tasks' },
count:     { kind: 'code', run: 'return { value: state.tasks.length }', store: 'taskCount' },
guard:     { kind: 'code', run: { module: './code/guard.mjs' }, timeoutMs: 5000, onError: { kind: 'goto', node: 'repair' } },
```

```js
// code/normalize.mjs —— 默认导出函数
export default ({ state, get, fail }) => {
  const raw = get('splitResult.tasks')
  if (!Array.isArray(raw)) fail('splitResult.tasks is not an array')
  return { patch: { tasks: raw.map(t => String(t).trim()).filter(Boolean) } }
}
```

契约：

- 入参 `{ state, item?, loopIndex?, get(path), render(template), now(), log(msg), fail(msg), signal }`；**没有** `ctx`、不能调 agent。
- 返回 `{ patch?, value?, signal?: 'break' }` 或空：`patch` 合并进 state，`value` 写入节点的 `store`，`signal:'break'` 退出最近循环。
- `fail(msg)` → `stopReason:'failed'`（同 `fail` 节点，绕过 `onError`）；抛异常是普通节点错误，走 `onError`（retry/continue/goto/abort）。
- **必须是纯函数**：resume 会重放 code 节点，I/O 会执行两次。`timeoutMs`（默认 5s）是协作式超时，只对 async body 生效，在 await 边界检查。
- code body 是宿主进程里的可信代码（与 `flow.spec.js` 同级信任）；它拿不到 `ctx`，也不能启动 agent。
- 内联 body 适合一行表达式；更长的逻辑用模块，便于测试与 review。
- **依赖哈希**：resume gate 会哈希 code/tool 入口模块并递归本地相对 import（静态 import/re-export、字面量动态 import、require；扫描器刻意保持轻量），不遍历裸包名。动态读取的文件或其它不可见资源必须写入 flow 级 `dependencies`（静态路径，相对 flow 目录或绝对，文件或目录）。相对 import 或声明的依赖缺失会在加载时报错。`flow.spec.js`/`agents.js` 只做注释/格式修改不会改语义哈希；其解析后的对象变化会。

### command 节点（确定性外部步骤）

`command` 节点直接 spawn 一个可执行文件（**不经 shell**）+ 参数数组，把 stdout 存进 state——用于必须放在 flow 的 JS bundle 之外的确定性步骤（Python 脚本、CLI、数据脚本）。

```js
ledger: {
  kind: 'command',
  run: 'python',
  args: ['tools/research_ledger.py', '--load-obligations', '{state.goalId}'],
  cwd: 'D:/proj',
  store: 'obligations',
  parse: 'json',
  timeoutMs: 30000,
  idempotencyKey: 'ledger:load:{runId}:{state.goalId}',
}
```

- `run` 直接 spawn + `args`（模板）——**无 shell**；`cwd` 默认是 flow 目录（模板，相对值相对 flow 目录解析）。`parse`：`json`（默认，有 `store` 时必须合法）或 `text`（trim 后的 stdout）；不写 `store` 则忽略输出。
- `args`、`cwd`、`env` 值、`idempotencyKey` 都按模板渲染：字面量 `{` / `}` 必须写成 `\{` / `\}`（内联 JSON 脚本需要）。
- `timeoutMs` 默认 5s（受插件 clamp）；超时、取消或 run 预算暂停都会 kill 子进程；stdout/stderr 各上限 1 MiB。
- 非零退出是节点错误（走 `onError`），错误消息带 stderr 尾部。
- **幂等**：续跑是 at-least-once，有外部副作用的命令必须按 `DSH_WORKFLOW_IDEMPOTENCY_KEY` 去重（默认 `<flowId>:<runId>:<nodeId>`，可用 `idempotencyKey` 模板覆盖）。子进程还会收到 `DSH_WORKFLOW_FLOW_ID`、`DSH_WORKFLOW_RUN_ID`、`DSH_WORKFLOW_NODE_ID`、`DSH_WORKFLOW_RUN_DIR`。
- 在 loop/map 里重复执行时，要提供按迭代区分的 key（例如 `idempotencyKey: 'ledger:{runId}:{loopIndex}'` 或 `...:{item.id}`）——默认 key 只区分节点，不区分同一节点的多次执行。
- **依赖哈希**：在 command 节点用 `dependencies: ['./tools/ledger.py', './tools/lib']` 声明本地脚本/模块文件或目录（静态路径、不做模板，相对 flow 目录或绝对）；缺失会在加载时报错，内容进入 `specHash`。能静态解析的本地 `run` 文件（绝对或含路径分隔符，且 `cwd` 静态/省略）会自动哈希；`python`/`node` 等裸解释器名和 `cwd` 内容不哈希。脚本内部的 Python/Node import 不会自动追踪，请列入 `dependencies` 或目录；flow 级 `dependencies` 也可用于 code/tool 资产。
- 默认在插件宿主进程里以当前用户权限执行（不受沙箱约束）；只对 trusted flow 脚本使用缺省模式。`sandbox: 'workspace-write' | 'read-only'` 会改为通过 `ctx.sandbox.confine` 在 DSH 进程沙箱中执行，workspaceRoot 为共享目录（或节点 `cwd`）——agent 生成的代码（如团队 `code-verify` 的 `solution/solve.py`）必须使用该模式。Windows ACL 后端可能报告 `partial`，运行日志会记录 enforcement 级别。未声明的外部脚本不会进入 `specHash`。

### subflow（`flow` 节点）

`flow` 节点调用另一个静态 flow（内置名、同级目录名，或相对当前 flow 目录的路径）：

```js
call: {
  kind: 'flow', flow: './child',
  input: { n: '{state.n}' },   // 子流程初始 state
  store: 'childResult',        // 接收子流程最终 state
},
```

- `inheritState: true`：子流程从父 state 的副本（叠加 `input`）开始，结束后把子流程 state 合并回父；否则子流程只看到 `input`。
- 子流程是**独立的 child run**：有自己的 runId、checkpoint、lease、agent 工作区、transcript 和 outputs，但沿用父 run 预算（忽略 child 自己的 `defaults.runTimeoutMs`）。父预算暂停会暂停 child 和父；恢复父流程会从 child checkpoint 继续。递归深度上限 4，直接环在加载时拒绝。
- 每次调用在父 `run.json` 里按稳定执行路径（call-site / loop / map / parallel branch）记录调用项和代际 `gN`。正常父 resume 会继续当前 child（或复用已完成的 child state）；parallel 分支重跑会开新代际，旧代际保留在父 `run.json` 历史中。child run 是内部的：`run_workflow({ resumeRunId: childId })` 会被拒绝，只能由父流程恢复；`takeover` 会传播到过期的 child lease。
- child transcript 在 `<工作区>/<childFlow>/runs/<childRunId>/agents/attempt-<N>/...`，child outputs 在 `<工作区>/<childFlow>/output/<childRunId>/`（父 `outputDir` 不作用于 child）。父结果 `transcripts` 聚合当前后代，key 形如 `childFlow@childRunId/attempt-1/agent`；顶层 `children` 是当前后代的扁平列表（parentFlow/parentRunId、flow、runId、stopReason、outputs、直接 transcripts、error）。历史代际只在 `run.json`，不进结果。
- 父 `specHash` 递归包含每个可达子流程的语义 spec/agents 及其 bundle（包括嵌套子流程和声明的依赖）；子流程缺失/非法会让父加载失败；child 定义变化会阻断 resume（除非 `resumeStrict=true`）。`flow` 引用必须是静态字符串，不能是模板。

### supervisor 模式（账本 + 静态 flow）

无人值守的 supervisor 就是普通的静态 flow，由上面的原语组合而成，不需要新引擎节点：

```text
loadLedger(command) → auditPlan(code/agent) → chooseTarget(code + agent)
→ subflow(research | planning | prove | ...) → recordResult(command) → progressCheck(code)
→ loop（maxIter）直到完成 / 预算耗尽 / stall → 最终状态报告（command/agent）
```

- **账本**放在引擎之外（SQLite / JSON 文件），通过 `command` 节点读写：引擎 state 只放 ID 和小摘要，保证 checkpoint 小且可续跑。
- 所有账本写入都要用 `DSH_WORKFLOW_IDEMPOTENCY_KEY`（或 cycle/业务 key）做幂等；续跑是 at-least-once。
- 确定性规则（`code`：依赖/required/覆盖检查、停止条件、stall 计数）决定**是否继续**；规则不明确时由 agent 决定**往哪走**（target/action）。条件/可选步骤用 `when`/`optional`，可复用能力用 `subflow`。
- 每轮最终都产出一份 root 状态报告（proved/refuted/未闭 gap/下一步），让运行回到原始 root 目标而不是漂移。

### 动态静态示例

- **`dynamic-plan`** —— agent 以数据形式生成计划；静态 `map`/`branch` 骨架把每一步交给静态子流程（`inspect` 使用声明的本地 `command` 依赖，`summarize` 使用带本地 import 的 `code` 模块）。演示静态图 + 动态 agent 输出，并把 child run 放进 `children` 返回。
- **`dynamic-supervisor`** —— 确定性的静态 tick：`command` 节点读写 JSON 账本（声明的依赖），`code` 规则选择 `inspect`/`summarize`，静态子流程执行。使用 `input: { goal, ledgerPath }`；不依赖 LLM 即可运行，展示 supervisor 骨架。
- 模板/谓词除默认 `{item.*}` 外，也支持 map `as` 别名的字段访问（`{step.note}`、`step.action=='inspect'`）。

### 数学建模团队示例

现在有三个顶层数学建模示例：

- `math-modeling`：动态导师 + 六个简单单 agent 能力流（`scout`、`research`、`math`、`code`、`write`、`review`），作为动态基线。
- `math-modeling-static`：完全静态的团队流水线，没有导师动态决策。
- `math-modeling-dynamic`：动态导师选择调用哪个多 agent 团队能力流；协作/审核循环仍在静态团队 flow 内部。

可复用的多 agent 团队 flow 位于 `examples/math-modeling-team/`：

| 团队 flow | 内部静态结构 | 主要产物 |
|---|---|---|
| `scout` | 题目分析员 → 信息检索员 → 汇总员 | `01-scout.md` |
| `research-team` | 每轮三个提案人并行 → 批判者 → 主持人，共识循环（最多 3 轮） | `02-research.md` |
| `math-audit` | 建模者 ↔ 审核者循环，直到 `audit.ok`（最多 4 轮） | `03-math.md`、`03-audit.md` |
| `code-verify` | 实现者 → Python 运行 → 验收者循环，直到 `audit.ok`（最多 3 轮） | `solution/solve.py`、`solution/results.json`、`04-code.md` |
| `paper-review` | 写作者 ↔ 审稿人循环，直到 `accept`（最多 3 轮） | `paper/paper.md`、`paper/review-<round>.md` |

`math-modeling-static` 的固定序列是 `prepare → scout → research-team → math-audit → code-verify → paper-review → gate`；只有研究共识、数学审核、代码验收和论文审稿都通过时状态才是 `completed`。`math-modeling-dynamic` 用导师 `decision` 循环（最多 12 轮）选择这些团队 flow 并传递 guidance，只有满足同样验收条件后才 stop；每个团队 flow 自己负责内部的多 agent 讨论/审核循环，动态层不逐 agent 微管理。

`code` 团队 flow 会调用 `python`，PATH 上需要有 Python 3。所有团队 flow 使用 `sharedWorkspace: '{state.projectDir}'`：成员 agent 的 session cwd 直接指向共享项目目录，在正常的 `workspace-write` sandbox 下工作，而不是使用独立的 per-agent workspace；示例不再使用 `sandbox: 'danger-full-access'`。项目目录应位于会话工作区内。

原有的 `math-modeling` 基线示例也使用同样的共享工作区机制。

### supervisor tick / 账本契约

无人值守时把 supervisor 做成**有界 tick**：外部调度器（运行宿主里的一个小 Node dispatcher，在 DSH 会话可用时触发）读取 SQLite 账本；若账本里有 current/paused run，就用 `resumeRunId`（过期则带 `takeover: true`）续跑，否则新建一个 tick run；tick flow 在账本写入 active run/状态并完成一个有界周期，下一次 tick 继续（`autoResume: 0`，由账本驱动）。账本里用 claim/lock 行或 SQLite 事务防止 tick/supervisor 重叠；引擎的 run lease 只保证单 run 写者，不锁账本。账本写入用短 `BEGIN IMMEDIATE`/WAL 事务 + `busy_timeout`，按 `DSH_WORKFLOW_IDEMPOTENCY_KEY`（或 cycle/业务 key）幂等，不要在模型调用期间持锁。多个 run 写同一 DB 仍安全；不同 SQLite 文件互相独立。后台 job 仍随 DSH 进程存活，重启后由下一次 tick 恢复。

### 运行元数据、transcript 与清理

- `run.json` 在 run 开始时及每次 pause/resume/终态写入：`status`、`attempt`、时间、父子关联、child 调用/代际映射、transcript manifest、outputs、error、`usage`（累计 token）、`artifacts`（共享工作区快照）、`capabilities`（能力清单）与 `approval`（任务审批记录）；用于恢复/调度，放在 run 目录内。
- `summary.json` 放在 `<flow>/summaries/<runId>.json`，不随 checkpoint/run 目录清理而消失；终态写入小结果摘要（`result` 超过 64 KiB 时存 `resultTruncated`、顶层 keys 与 SHA-256），以及 outputs/children/error。paused 只写 `run.json`。
- transcript 按 attempt：`agents/attempt-<N>/<agent>.jsonl`（同一 attempt 多次调用用 `<agent>-2.jsonl` 等）；结果 key 为 `attempt-<N>/<agent>`（或 `...#2`），child 为 `childFlow@childRunId/attempt-<N>/<agent>`；旧 attempt 不覆盖。
- 默认建议：terminal run 在所属顶层 flow 中保留最近 20 个 **或** 30 天内（并集）；paused/running 与 live lease 永不清理；child 跟随父组。terminal 的 workspace 与过期 lease 是临时产物；summary 同样默认保留策略但独立清理。
- 手动清理（默认 dry-run）：

```sh
node scripts/prune-runs.mjs --workspace <workdir> [--flow <name>] \
  --keep-days 30 --keep-runs 20 --apply
```

  不删除输出文件、自定义 `outputDir` 或 DSH session 记录；没有 `run.json` 的旧 run 会跳过。DSH 0.2.x/0.3.0 没有 session 删除 API，隐藏成员会话记录与 projection cache 由用户/DSH 侧管理。

共享建模项目目录有独立生命周期：`prepare` 脚本写入 `.dsh-workflow-project.json`；可用默认 dry-run 的 `scripts/prune-projects.mjs` 清理带标记且超过保留期的项目：

```sh
node scripts/prune-projects.mjs --root <workdir> --keep-days 30 [--flow <name>] [--apply]
```

没有标记的目录永不删除，持有 live `.dsh-workflow-project.lock` 或标记 run 仍为 `running`/`paused` 的项目受保护；不触碰 `outputs/` 与 run 目录。

**单 agent 工具与技能（按文件/文件夹绝对路径加载）**：`AgentConfig.tools` 为**绝对路径**的 ESM 插件模块文件（`.js/.mjs/.ts`，导出 Cordis 插件 `apply(ctx)`，内部 `ctx.tools.register`），加载到该 agent 作用域（仅该 agent 可见）；缺失/非法文件在创建 agent 时 fail-loud。`AgentConfig.skills` 为**直接含 `SKILL.md` 的技能文件夹**（绝对路径）——引擎以其父目录为隔离技能根（`includeDefaultRoots:false`），该 agent 只见这些技能。加载任意代码属 shell 级信任。

`file-inspect` 示例：`run_workflow flow: 'file-inspect' input: { file: './x.md', dir: './docs' }` 读取指定文件与目录内容并产出报告（经 `outputs` 收集）。`file`/`dir` 均声明为 `path: true`，相对路径会按会话工作区解析成绝对路径后再交给 agent。

### 共享成员工作区

默认每个成员 agent 都有独立的 cwd（`runs/<runId>/workspace/<agentId>/`）。如果多个 agent 需要在同一批项目文件上协作，可在 flow spec 中设置 `sharedWorkspace` 模板：

```js
sharedWorkspace: '{state.projectDir}'
```

模板在 run 开始时用初始/恢复的 state 和 `{state, flowId, runId}` 渲染一次，相对路径按会话工作区解析，目录不存在时自动创建。解析后的真实路径（含 symlink）必须留在会话工作区内；持有 `.dsh-workflow-project.lock` 的 run 会阻止同一项目目录上的并发顶层 run。任何 run 只要解析出的共享路径没有被祖先 run 持有，就会获取该锁；子 flow 复用同一路径的祖先锁，不同路径则自行获取。若希望锁覆盖整个顶层 run，应由顶层 flow 声明项目目录。该 run 的所有成员 agent 的 session cwd 都会指向这个共享目录；在正常的 `workspace-write` sandbox 下，文件工具和进程可以写入该目录，不需要 `danger-full-access`。未设置 `sharedWorkspace` 时仍保持上面的 per-agent 隔离。

#### 工具能力与写边界

共享目录不等于所有 agent 拥有无限权限。`AgentConfig` 提供：

```js
research: {
  allowTools: ['read', 'write', 'edit', 'apply_patch', 'glob', 'grep'],
  denyTools: ['pwsh'],
  workspaceWriteRoots: ['research/proposal-*.md'], // 相对 agent cwd；文件/目录/简单 glob
}
```

- `allowTools`/`denyTools` 通过 DSH 作用域工具过滤器作用于继承来的工具（preset/祖先）；agent 自己加载的工具仍可见。`allowTools` 中的名字必须确实可继承，未知名字会令 agent materialization 失败（DSH 契约）。
- `workspaceWriteRoots` 由工具 guard 对 `write`/`edit`/`apply_patch`/`str_replace_editor` 强制执行；设置后进程工具（`pwsh`/`bash`/`run_code` 等）会被拒绝，因为进程可以绕过文件工具路径检查。需要执行生成代码时使用沙箱 `command` 节点。
- 同时会拒绝委派类工具（`run_workflow`/`workflow`/`subagent`/`subagent_fork`）；`workspaceWriteRoots: []` 表示不允许任何文件写入。匹配前会解析已存在路径上的 symlink/junction 目标；仍应保留会话的 `workspace-write` sandbox 作为 OS 级兜底。
- 共享工作区中的 agent 还会得到一个文件工具 guard，保护引擎的 `.dsh-workflow-*` lock/marker 文件。该 guard 只覆盖文件工具；允许的 shell 工具仍由会话 sandbox 约束。
- 只读角色可只允许 `read`/`glob`/`grep`。数学建模团队示例为每个角色配置了独立的输出路径和工具集。

#### 阶段契约、loop 耗尽与预算

flow 可声明最终 state 契约：

```js
returns: {
  stageStatus: { type: 'string', required: true }, // passed | maxIterations
  summary: { type: 'string', required: true },
  issues: { type: 'array', element: { type: 'string' }, required: true },
}
```

run 完成后引擎校验该 shape，缺失/类型不符会使 run 失败。团队 flow 暴露稳定的 `stageStatus`/`summary`/`issues` 接口，外层 gate/动态 advisor 不再读取 `audit.ok`、`moderator.consensus` 等内部字段。

`loop.onExhausted: 'fail'` 在未满足 `until` 且达到 `maxIter` 时令 run 失败；默认 `'continue'` 保持旧行为，由外层 flow 记录 `stageStatus: 'maxIterations'`。

- `defaults.maxTokens`：run 级 token 预算（成员 agent 调用累计）；超预算的调用以 `token budget exceeded` 失败，child flow 各自计数。
- `run.json` 与 `summaries/<runId>.json` 增加 `usage`（input/output/cache/total token）和 `artifacts`（共享目录的 path/SHA-256/bytes/mtime 快照；排除引擎 lock/metadata、`.git`、`node_modules`）。这是快照清单，不是内容寻址 artifact store，也暂不自动判定旧审核失效；快照失败只记录日志，不把已完成的 run 变成错误。

#### 能力清单、任务审批与 host 内执行

引擎根据 flow 和 agents 递归派生能力清单（包含静态可达 subflow）：agent 与模型、宿主机/sandbox `command` 节点、`code` 节点、工具/插件/skill、共享写根、输出与限制。清单写入 `run.json`/summary，并显示在任务审批提示中。只查看不运行：

```text
run_workflow flow: '<flow>' inspect: true
```

flow 可以声明约束，实际节点超出约束时校验失败；顶层声明也会对静态可达 subflow 校验（`inspect` 仍校验结构/能力，但跳过输入状态校验，因此不必为读取清单准备必填 input）：

```js
capabilities: {
  approval: 'auto',          // 默认；仅 host command/code 触发审批
  code: false,               // 禁止任何 code 节点
  commands: 'sandboxed',     // none | sandboxed | host
  models: ['deepseek-official/deepseek-v4-flash'],
}
```

审批策略默认 `auto`：只有聚合后的清单包含引擎级特权（host `command` 节点或 `code` 节点）时，交互式 agent 调用才会在 run 开始前通过 DSH approval 服务**每个任务审批一次**。纯 agent、sandbox command、模型、web、工具和文件写入能力本身不会触发这个任务级 gate。`task` 总是询问；`none` 从不询问。静态和动态 flow 使用同一规则，静态可达 subflow 参与聚合。审批覆盖整个任务，包括后台自动 resume；同一 host、同一 session 内暂停后手动 resume 复用进程内 grant，新 session 或 host 重启会重新询问。成员会话保持 `approval/policy: 'never'`，任务审批不会授予其工具升级权限。无 agent 的程序化 host 调用记录为 `unattended`。审批记录、声明策略和清单 hash 写入 `run.json`。

插件还提供 host 内原生服务：

```js
const workflows = ctx.get('workflowTasks')
await workflows.list()
await workflows.run({ flow: 'math-modeling' }, { agent, signal })
```

`run()` 在当前 DSH host 中执行（不启动第二个 host），返回与工具相同、受 `maxResultChars` 限制的 JSON 字符串。传入 `agent` 的服务调用走同样的任务审批；不传 agent 则是 unattended host 调用。

**报告/文件输出**：flow 顶部声明 `outputs: ['<路径模板>']`（模板可用 `{state,flowId,runId}`），引擎 run 结束后把文件复制到 `outputDir/<runId>/`（默认 `<工作区>/<flowId>/output/<runId>/`），结果返回 `outputs` 映射。推荐写法：写报告的 agent 把文件写进自己的工作区（写权限天然），flow 把该文件声明为 output，引擎搬运到稳定位置。

## 已知局限

- 隐藏成员会话以 `origin: 'subagent'` 标记，不出现在 Web 侧边栏，但不能在 Web UI 中直接打开（通过 run 的 `transcripts` 文件查看）。会话记录仍持久化在磁盘上；DSH 0.2.x/0.3.0 没有删除 API，`discard` 保留模式尚未实现。
- 前台 `run_workflow` 占用父轮次（靠 `runTimeoutMs` 分段）；需要不占用就用 `background: true`。后台 job 的生命周期等于进程生命周期——进程重启后 checkpoint 还在，可用 `resumeRunId` 手动接续。
- `autoResume` 上限 3 且必须有正预算；不存在无界的自动续跑。
- 崩溃的 `parallel` 恢复时会整体重跑。
- spec 变更阻断续跑（除非 `resumeStrict=true`）。
- parallel 分支内的 subflow 跟随 parallel 重跑：父暂停恢复后该分支重跑，subflow 开新的 child 代际，旧代际保留为历史。
- subflow 的恢复映射与代际是内部机制：child run 不能直接 `resumeRunId`，只能随父流程恢复。
- run 目录与 summary 不会自动清理；请使用默认 dry-run 的 `scripts/prune-runs.mjs`。该工具不会触碰 DSH session 记录。
- 依赖哈希是静态的：code/tool 只扫描轻量本地相对 import（不遍历包内部），command 脚本内部的 import 需要用 `dependencies` 显式列出，child flow 的哈希是语义哈希（数据模块的注释/格式变化不算）。0.0.28 之前含 subflow 的 flow 会得到新的 `specHash`，需要 `resumeStrict` 或新 run。
- 物化的 `agent.cordis.yml` 是配置参考快照（模型路由/记忆/工具选择属引擎），非可独立运行的完整预设。
- Windows：示例用纯 LLM 推理；用 shell 工具的 flow 经挂载预设走平台分支。

## 兼容性

- 已对 dsh **0.2.1-rc.2** 和 **0.3.0-rc.1** 实测（seam 包 `@deepseek-ai/dsh-{agent,llm,session,tools,skill-filesystem}`）；manifest 声明 `engines.dsh: "^0.2.0 || ^0.2.1-rc.2 || ^0.3.0-rc.1"`，同一范围也写在可选的 seam peer 上，安装时的兼容性门禁会直接拒绝不匹配的运行时。
- 预发布注意：单独写 `^0.2.0` **不匹配** `0.2.1-rc.2`（semver 默认排除预发布，除非比较器带同一版本元组），所以范围里要加 `^0.2.1-rc.2`。硬 pin 的包可用 `dsh plugin allow-version` 按精确版本豁免。
- setup 通过第二个参数拿到 agent；`agentCtx.agent` 保留为 0.1.x 兜底。子会话会记录 `agentPreset` 与 `parentSession`，父预设优先用 `agentPresets.composedPreset()` 解析，再回退 `session.header.agentPreset`。
- 与平台 delegation 对齐：成员会话写入 `sandbox/mode`（来自 `AgentConfig.sandbox`，否则继承父会话的显式覆盖）与 `approval/policy: 'never'`，都带 `source: 'delegation'` —— 后台成员不会卡在交互式审批上。
- 预设 id 跨版本别名：dsh 0.2.x 把内置预设 `code` 更名为 `ptc`；`AgentConfig.presetId` 写 `code` 或 `ptc` 都会自动回退到对方（仅在"未知预设"错误时回退一次）。
- 0.2.x 的内置预设默认带 `web_search`/`web_fetch`（静态页可直接抓取）；需要 JS 渲染或浏览器自动化的场景仍建议用 `playwright-cli` 技能 + `sandbox: 'danger-full-access'`。

## 信任模型

加载 `flow.spec.js` / `agents.js` **会执行任意代码**——请像对待 bash 脚本一样对待 flow 目录（shell 级信任）。spawn 出的 agent 继承部署默认预设（可能含 shell 工具），受会话权限预设约束（默认 `workspace-write`）。

`agents.js` 支持可选 **`sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access'`** 逐 agent 覆盖：未设置时走部署/会话默认策略；设为 `danger-full-access` 会让该 agent 的 shell 工具**绕过沙箱**（无受限 token）——需要派生 piped 子进程的工具（如 `playwright-cli` 的 daemon 用 `stdio:'pipe'`，受限 token 下会 EPERM）必须用此模式。逐 agent 显式开启，等同 shell 级信任。

## 开发

```sh
npm install            # 用 --legacy-peer-deps；seam 包来自 dsh 安装
npm run check          # typecheck + typecheck:dsh + vitest + build

# 兼容探针（compat-audit/ 留在本地，不随包发布）：
node compat-audit/run-probes.mjs
node compat-audit/run-cross-process.mjs   # 双进程；crash/takeover 使用短 lease TTL
```

`npm run typecheck:dsh` 用**已安装的 dsh** 的 seam 类型做检查（解析顺序：`$DSH_SEAMS_DIR` → 全局 `dsh` 安装（`npm root -g` 下的 `<dsh>/node_modules/@deepseek-ai`）→ `~/.dsh/profiles/node_modules/@deepseek-ai`），是 dsh 升级后的漂移探测器。
