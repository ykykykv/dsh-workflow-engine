# @deepseek-ai/dsh-workflow-engine

[中文](README.zh.md)

Declarative multi-agent workflow engine for DeepSeek Harness. Describe workflows as **data** (a flow spec + agent config) and run them with a deterministic, checkpointed, pause-resumable engine — serial / parallel / conditional / loop orchestration, schema-validated decision agents, per-agent memory, per-agent dynamic prompts, and run-isolated workspaces.

- **Engine is fixed, config is swappable**: a flow = `flow.spec.js` + `agents.js` data modules. Swap the files, the engine does not change.
- **Controllable & reproducible**: orchestration is interpreted from data (not model-generated code), loops require `maxIter`, decision output is schema-validated with in-turn self-correction.
- **Checkpoint / pause / resume**: the run state is checkpointed after each node; a run-level time limit pauses (not kills) and resumes by `runId`; cancellation checkpoints first.
- **Per-agent memory**: `memory: 'session'` (one session per agent within a run) or `'none'` (fresh per call).
- **Per-agent dynamic prompts**: each agent call's task text is templated from the shared run-state (`{state.x}`, `{item.y}`, readers).

## Install

From GitHub (web and headless are separate profiles):

```sh
dsh plugin --profile web add github:ykykykv/dsh-workflow-engine#v0.0.34
dsh plugin --profile headless add github:ykykykv/dsh-workflow-engine#v0.0.34
```

Git installs fetch **sources**, and the `prepare` script builds them on install. pnpm ≥10 blocks a git dependency's `prepare` script until it is explicitly allowed: the first `add` fails and prints the exact `allowBuilds` key — copy it into the profile's `pnpm-workspace.yaml`, then re-run `add`:

```yaml
allowBuilds:
  <printed key>: true
```

From a local tarball (no build allowance needed):

```sh
npm pack
dsh plugin --profile web add ./deepseek-ai-dsh-workflow-engine-0.0.34.tgz
```

Verify the row is composed:

```sh
dsh --profile web --dump-config | grep tool-workflow-engine
```

Runtime seam packages (`@deepseek-ai/dsh-tools`, `@deepseek-ai/dsh-agent`, `@deepseek-ai/dsh-session`, `@deepseek-ai/dsh-llm`, `@deepseek-ai/dsh-skill-filesystem`) are provided by the dsh installation's healed `profiles/node_modules`, so no separate install is needed: they are declared as **optional** peer dependencies (the declared ranges are still what dsh's install-time compatibility gate checks).

## Usage

Start `dsh web`, create a session, and call the `run_workflow` tool:

```text
run_workflow flow: 'guess-number'            # built-in example (variant a: own history)
run_workflow flow: 'guess-number-shared'     # variant b: full shared history
run_workflow flow: 'analysis-report' input: { subject: 'AI agents in 2026' }
run_workflow flow: 'analysis-report' input: { subject: '竞品分析', sourceDir: './materials' }
run_workflow flow: 'task-decomposition' input: { bigTask: 'ship a release' }
run_workflow flow: 'roundtable' input: { topic: 'should we adopt Conventional Commits' }
run_workflow flow: 'file-inspect' input: { file: './docs/notes.md', dir: './docs' }
run_workflow flow: 'dynamic-plan' input: { goal: 'explain the release plan' }        # agent plan → static subflows
run_workflow flow: 'dynamic-supervisor' input: { goal: 'triage the backlog', ledgerPath: './ledger.json' }
run_workflow flow: 'math-modeling' input: { problem: '@file:./problem.md', projectDir: './modeling-project' }
run_workflow flow: 'math-modeling-static' input: { problem: '@file:./problem.md', projectDir: './modeling-static' }
run_workflow flow: 'math-modeling-dynamic' input: { problem: '@file:./problem.md', projectDir: './modeling-dynamic' }
run_workflow flow: '/abs/path/to/my-flow'    # any directory with agents.js + flow.spec.js
run_workflow flow: './my-flow'               # relative to the session workspace
run_workflow flow: './game' input: { subject: '@file:./docs/需求.md' }   # import a txt/md file as the prompt
```

`flow` resolution: a built-in name (`guess-number`, …), an absolute path, or a path **relative to the current session workspace**. Built-in flows live **inside the plugin package** (`…/dsh-workflow-engine/examples/`), not in the workspace — the workspace only holds materialized reference snapshots. If the directory or `agents.js` / `flow.spec.js` is missing, the call fails with a clear error.

List the available built-ins:

```text
run_workflow flow: 'list'
```

Parameters:

| Param | Type | Meaning |
|---|---|---|
| `flow` | string | Built-in name, absolute path, or path relative to the session workspace. Default: configured `defaultExample`. |
| `input` | object | Initial run-state (type-checked against the spec state shape). Fields the spec marks `required` must be present. A string value `@file:<path>` imports that txt/markdown file's content (relative to the session workspace or absolute; 1 MiB cap). |
| `resumeRunId` | string | Resume a paused/interrupted run by id. |
| `resumeStrict` | boolean | Resume even when the spec changed (default `false`). |
| `outputDir` | string | Directory the flow's declared `outputs` are copied to (absolute, or relative to the session workspace). Default: `<workspace>/<flowId>/output`. |
| `background` | boolean \| `'auto'` \| `'foreground'` \| `'background'` | Omitted/`'auto'`: register as a managed `ctx.jobs` job when the run budget is at least `autoBackgroundThresholdMs` (default 5 min). `false`/`'foreground'` holds the current turn; `true`/`'background'` forces a job. A job requires a positive run budget (`flow` `defaults.runTimeoutMs` or plugin `runTimeoutMs`). |
| `autoResume` | integer | Background only: automatically resume a paused run up to this many times (`0`–`3`, default `0`). Each resume spends a fresh budget window, so it also bounds token spend. |
| `takeover` | boolean | Take over an expired run lease left by a crashed process (default `false`). Fails while the lease is live. |
| `inspect` | boolean | Return the derived capability manifest for the flow without asking approval or starting a run. |

Result shape (foreground):

```json
{ "stopReason": "completed|paused|cancelled|failed|error", "runId": "...", "result": {…}, "outputs": [ { "from": "…", "to": "…" } ], "error": { "node": "…", "message": "…", "checkpointPath": "…" }, "message": "…", "checkpointPath": "…" }
```

`paused` / `cancelled` carry a `message` with the exact next call and the `checkpointPath`; long runs return `paused` with a `runId` when `runTimeoutMs` elapses, so calling again with the same `flow` and `resumeRunId` continues from the checkpoint.

### Background runs

Long-budget flows (`runTimeoutMs >= autoBackgroundThresholdMs`, default 5 minutes) automatically use the managed job registry (`ctx.jobs`, provided by `dsh-jobs-local` + `dsh-tool-jobs`) when `background` is omitted or `'auto'`. The call returns `{ "stopReason": "started", "jobId": "workflow-engine-…", "runId": "…", "capabilities": …, "approval": … }` and the run keeps going after the turn ends. Check it with `job_output`, stop it with `job_kill`; a completed run carries the same JSON as a foreground call (`stopReason`, `result`, `outputs`) in the job result. Phase changes become the job's progress line and the `tool-workflow/*` log lines land in the job output ring.

- **Budget is mandatory**: a background run without a positive `runTimeoutMs` is rejected — an unbounded run nobody watches would burn tokens.
- **`paused` settles the job as `failed`** with a `paused: … (runId=…)` detail, because the job vocabulary has no `paused`. Pass `autoResume: N` (≤ 3) to let the job resume itself up to N times before settling.
- **One writer per run**: each run holds `runs/<runId>/lease.json` (heartbeat/TTL configurable, defaults 5s/30s). A concurrent manual resume is rejected while a background job owns the run, and a lease left by a crashed process needs `takeover: true`.
- Use `background: false` when you explicitly need a synchronous foreground call.

### Plugin configuration

`apply(ctx, config)` accepts:

| field | default | meaning |
|---|---|---|
| `defaultTimeoutMs` | `120000` | default per-agent/code/command timeout |
| `maxTimeoutMs` | `600000` | upper clamp for per-node timeouts |
| `runTimeoutMs` | `0` | default run budget (`0` = no budget; required positive for background) |
| `maxResultChars` | `20000` | truncation cap for the `run_workflow` tool result |
| `defaultExample` | `guess-number` | flow used when `flow` is omitted |
| `leaseTtlMs` | `30000` | run-lease lifetime |
| `leaseHeartbeatMs` | `5000` | run-lease heartbeat interval; must be smaller than `leaseTtlMs` |
| `autoBackgroundThresholdMs` | `300000` | run budgets at or above this value auto-select a managed background job when `background` is omitted/`'auto'`; `0` makes every positive-budget run auto-background |

For cross-process tests, `DSH_WORKFLOW_LEASE_TTL_MS` and
`DSH_WORKFLOW_LEASE_HEARTBEAT_MS` override the two lease values (environment >
plugin config > defaults). They apply to parent and child runs.

## Authoring a flow

A flow is a directory with two JS data modules plus optional bundle files:

- `agents.js` — `export const agents = { <id>: { id, persona | personaRef, model: { provider, model }, memory: 'session'|'none', tools?, skills?, allowTools?, denyTools?, workspaceWriteRoots?, sandbox?, promptSections?, presetId? } }`
- `flow.spec.js` — `export default { name, state, defaults?, returns?, capabilities?, onError?, outputs?, sharedWorkspace?, entry, nodes }`
- `personas/<name>.md` — shared persona text for `personaRef: '<name>'` (tried as `.md`, `.markdown`, `.txt`).
- `code/<name>.mjs` — bodies for `code` nodes (`{ module: './code/<name>.mjs' }`).

Node kinds: `agent` / `decision` / `code` / `command` / `flow` / `branch` / `sequence` / `parallel` / `map` / `loop` / `set` / `push` / `emit` / `break` / `fail`.

Every node accepts `when` (a predicate; false skips the node). Predicate string literals must be quoted
(`status=='yes'`); unquoted words resolve as state paths. Leaf nodes (`agent`/`decision`/`code`/`command`/`flow`)
also accept `optional: true`: a failure is stored as `{ error }` in the node's `store` (or the node id) and the run
continues, exactly like `onError: continue` but without overriding an explicit node/spec `onError`.

The loader resolves `personaRef`, every referenced code/tool module and its local import graph, explicit flow/command `dependencies`, and each statically reachable subflow's semantic hash into the run's **flow bundle** and folds that into the resume gate. Editing a persona, a code module, a declared dependency, or a subflow definition changes `specHash`, so an old checkpoint cannot silently resume against new code. Inline code bodies and `flow.spec.js`/`agents.js` formatting are part of the semantic spec/agents objects, not a separate raw-file hash.

### Keeping member sessions out of the sidebar

Every member agent runs on a real DSH session, so its transcript lands in the session store
(`~/.dsh/sessions/…`). Two knobs control what happens to it; both have defaults that apply
without any flow changes:

- `visibility?: 'listed' | 'hidden'` (flow-level `defaults.visibility`; **plugin default
  `hidden`**) — `hidden` creates the session with DSH's only subagent marker, `origin:
  'subagent'` (plus `parentSession` lineage and `delegationDepth: 1`). The Web client filters
  `origin === 'subagent'` out of every workspace bucket, so members never show up under
  "Ungrouped". **Visibility only**: DSH keeps persisting the session and its projection-cache
  row — there is no per-session "don't persist" switch.
- `transcript?: 'none' | 'run'` (flow-level `defaults.transcript`; **plugin default `run`**) —
  `run` writes a JSONL copy (header line + every event) to
  `runs/<runId>/agents/attempt-<N>/<agentId>.jsonl` before the session is disposed, and lists the
  paths in the run result's `transcripts` map. Repeated calls of one agent within an attempt get
  their own files (`<agentId>-2.jsonl`, …) and keys (`attempt-<N>/<agentId>#2`, …); a resumed run
  uses a new attempt directory, so nothing is overwritten. This is the durable, run-scoped audit
  copy (inside the session workspace, i.e. usually the repo running the flow).

Resume semantics are **at-least-once**: a node interrupted by a pause or crash may run again, so
`code` nodes must be pure and any external side effect (a future `command` node) must be
idempotent. Every outcome — including paused/cancelled — disposes run agents and exports
transcripts; resuming rebuilds session-mode agents from the persisted session. A `parallel` node
interrupted mid-flight is re-executed from the checkpoint before it, and its branches must not
write the same state key (validated at load time).

```js
// flow.spec.js — opt out for a flow that wants listed sessions and no copies
defaults: { visibility: 'listed', transcript: 'none' }

// agents.js — or per agent
worker: { id: 'worker', persona: '…', visibility: 'hidden', transcript: 'run', … }
```

Hidden sessions cannot be opened from the Web UI (they are not in the parent's subagent catalog);
resume is unaffected (`resumeRunId` restores them through the agent registry, not the session API).
Session records are not deleted (DSH 0.2.x/0.3.0 expose no delete API); see the CHANGELOG note.

### Deterministic `code` nodes

A `code` node is a first-class non-agent step: it does the computation the flow would otherwise have to ask an agent for (parse/validate/transform JSON, filter/sort/dedupe, arithmetic, hashing). It is **not** "the flow written in code" — control flow, retries, and checkpointing stay with the engine.

```js
// flow.spec.js
normalize: { kind: 'code', run: { module: './code/normalize.mjs' }, store: 'tasks' },
count:     { kind: 'code', run: 'return { value: state.tasks.length }', store: 'taskCount' },
guard:     { kind: 'code', run: { module: './code/guard.mjs' }, timeoutMs: 5000, onError: { kind: 'goto', node: 'repair' } },
```

```js
// code/normalize.mjs — default-exported function
export default ({ state, get, fail }) => {
  const raw = get('splitResult.tasks')
  if (!Array.isArray(raw)) fail('splitResult.tasks is not an array')
  return { patch: { tasks: raw.map(t => String(t).trim()).filter(Boolean) } }
}
```

Contract:

- The body receives `{ state, item?, loopIndex?, get(path), render(template), now(), log(msg), fail(msg), signal }`. No `ctx`, no agent access.
- It returns `{ patch?: object, value?, signal?: 'break' }` (or nothing). `patch` merges into the run state; `value` is stored at the node's `store`; `signal: 'break'` exits the nearest loop.
- `fail(msg)` ends the run with `stopReason: 'failed'` (like a `fail` node, bypassing `onError`); a thrown error is a normal node error and honors `onError` (`retry`/`continue`/`goto`/`abort`).
- Bodies must be **pure**: a resume replays every code node, so I/O would run twice. `timeoutMs` (default 5s) is cooperative — it applies to async bodies and is checked at await boundaries.
- Code bodies are trusted code running in the host process, exactly like `flow.spec.js` itself (shell-level trust); they cannot reach `ctx` or start agents.
- Inline bodies (`run: 'return …'`) are convenient for one-liners; anything longer should be a module so it can be tested and reviewed.
- **Dependency hashing**: the resume gate hashes the code/tool entry module plus local relative imports recursively (static `import`/`re-export`, literal dynamic `import`, `require`; the scanner is intentionally lightweight). Bare package imports are not walked. Files read dynamically or otherwise not visible as imports must be listed in the flow-level `dependencies` array (static paths relative to the flow directory or absolute; files or directories). Missing relative imports or declared dependencies fail the flow load. Comment/format-only edits to `flow.spec.js`/`agents.js` do not change the semantic hash; their resolved objects do.

Per-agent tools & skills (loaded from absolute file/folder paths):

- `tools?: string[]` — absolute paths to **ESM plugin-module files** (`.js`/`.mjs`/`.ts`) that export a Cordis plugin (`apply(ctx)`, registering tools via `ctx.tools.register`). Each module is loaded into that agent's scope only. Loading arbitrary code is shell-level trust; missing/invalid modules fail loudly at agent creation.
- `skills?: string[]` — absolute paths to **skill folders that directly contain `SKILL.md`** (or directories containing multiple skill subfolders). The engine scans their parent as an isolated skill root (`includeDefaultRoots: false`), so only the listed skills are visible to that agent.
- `sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access'` — optional **per-agent** sandbox override seeded onto the agent session at materialization (mirrors the platform's `source: 'delegation'` events). Default (unset) follows the deployment/session policy. `danger-full-access` **bypasses confinement** so the agent's shell tools run unrestricated — required for tools that must spawn piped child processes (e.g. `playwright-cli`'s daemon uses `stdio: 'pipe'`, which fails with `EPERM` under a restricted token). Opt in explicitly per agent; treat it as shell-level trust.

`file-inspect` example: `run_workflow flow: 'file-inspect' input: { file: './x.md', dir: './docs' }` reads a specific file and a directory's contents, then produces a report collected via `outputs`. `file`/`dir` are declared `path: true`, so relative values are resolved against the session workspace before the run starts (member agents run in their own isolated cwd).

- Templates: `{state.a.b}`, `{item.x}`, `{loopIndex}`, bare vars (`{t}` for map `as`, bare paths like `{splitResult.tasks}` resolve against `state`), readers (`{filterBy(history, owner, 'g0')}`), `{path ?? fallback}`, and the run facts `{flowId}` / `{runId}`. Lookup only — logic goes in predicates.
- Input: state fields declared `required: true` must be supplied via `input` for the flow to start (e.g. `bigTask`, `taskText`, `subject`); fields without it may be filled by the flow itself. Long prompts can be imported from a file: `input: { subject: '@file:./docs/需求.md' }`. Declare a string field `path: true` when the value is a filesystem path and the producing agent should receive it **absolute**: relative input is resolved against the session workspace at load time, because each member agent's cwd is its own run-isolated workspace (`<workspace>/<flowId>/runs/<runId>/workspace/<agent>`).
- Predicates (`branch.if`, `loop.until`): `a==1`, `!splitReview.ok`, `judge.verdict=="reanalyze"`, `&&`/`||`, reader calls. `set` coerces literal `true`/`false`/numbers to typed values, so `set allPass = 'true'` is truthy against `allPass==true`.
- Every `loop` requires `maxIter` (default guidance 3); `break` exits the nearest loop (and is validated to be inside a loop); `fail` stops the run with `stopReason: 'failed'` (e.g. a loop cap reached without success).
- Spec-level `defaults: { timeoutMs, runTimeoutMs }` override the plugin's configured timeouts; a spec `timeoutMs` is clamped to `[defaultTimeoutMs, maxTimeoutMs]` (config), so it can raise a node's budget but not lower it below the configured floor.
- Decision nodes: the agent reports its answer by calling the `structured_output` tool whose argument schema is `outputSchema`; invalid arguments self-correct in-turn; empty capture retries the node (default 3). A `decision` node additionally **routes**: `routeField` names which structured-output field selects `cases` (keyed by its String value), with `default` as fallback (no match + no default → run error).
- `onError`: `abort` (default) / `retry(N)` / `continue` (writes a placeholder) / `goto`.

Outputs / report files:

- Flow-declared `outputs: ['<path template>']` are files the engine copies after the run to `outputDir/<runId>/`. Templates render with `{state, flowId, runId}`; relative paths resolve against the session workspace.
- The recommended pattern: an agent writes the report into its own workspace (write permission is natural there), the flow declares that file as an `output`, and the engine delivers it to the stable `outputDir/<runId>/` location; the tool result's `outputs` array carries the `from → to` mapping.

### Shared member workspace

By default every member agent gets its own isolated cwd under
`runs/<runId>/workspace/<agentId>/`. If a flow must let several agents cooperate on the
same project files, set `sharedWorkspace` to a path template:

```js
sharedWorkspace: '{state.projectDir}'
```

The template is rendered once at run start from the initial (or resumed) state with
`{state, flowId, runId}`, resolved against the session workspace when relative, and
created if needed. All member agents of that run then get that directory as their
session cwd. With the normal `workspace-write` sandbox this permits file tools and
processes to write inside the shared project directory without
`danger-full-access`. The resolved path (including symlinks) must stay inside the
session workspace. A run that owns a shared project holds
`.dsh-workflow-project.lock`; a concurrent run for the same directory is rejected
instead of silently overwriting files. A run acquires the lock for any
resolved shared path not already held by an ancestor; child flows reuse the
ancestor lock for the same path and acquire a different path if needed. Declare
the project directory on the top-level flow when the lock must cover the whole
run. Without `sharedWorkspace` the per-agent isolation described above still applies.

### Capability and write boundaries

`sharedWorkspace` shares the directory, not unlimited authority. Per-agent
policies narrow both tools and writes:

```js
// agents.js
research: {
  // ... persona/model/memory
  allowTools: ['read', 'write', 'edit', 'apply_patch', 'glob', 'grep'],
  denyTools: ['pwsh'],
  // relative to the agent cwd; files, directories, or simple globs
  workspaceWriteRoots: ['research/proposal-*.md'],
}
```

- `allowTools` / `denyTools` are applied to the agent's inherited tool set
  (preset and ancestor tools) using DSH's scoped tool filter. Per-agent tool
  plugins loaded by `AgentConfig.tools` are the agent's own contributions and
  are not removed by this inherited filter. Every `allowTools` name must be
  inherited; an unknown name fails agent materialization (DSH's contract).
- `workspaceWriteRoots` is enforced by a tool guard for `write`, `edit`,
  `apply_patch`, and `str_replace_editor`. Process tools (`pwsh`, `bash`,
  `run_code`, etc.) are denied for that agent because a process can bypass a
  file-tool path guard. Use a sandboxed `command` node when generated code must
  run. Delegation tools (`run_workflow`, `workflow`, `subagent`,
  `subagent_fork`) are also denied while roots are enforced. An empty
  `workspaceWriteRoots: []` means no file writes are allowed. Existing symlink/
  junction targets are resolved before matching; keep the session workspace-write
  sandbox as the OS-level backstop.
- Shared-workspace agents also get a file-tool guard protecting the engine's
  `.dsh-workflow-*` lock/marker files. This guard covers file tools; allowed shell
  tools remain governed by the session sandbox.
- Agents without a write policy can still be narrowed to read-only tools
  (`allowTools: ['read', 'glob', 'grep']`).

The math-modeling team examples give every role its own output paths and
tool list. The code agent writes `solution/` while the verifier writes only
`04-code.md`; reviewers write only `paper/review-*.md`.

### Capabilities, task approval and host execution

The engine derives a capability manifest from the flow and its agents, recursively
including statically reachable subflows: agents and models, host vs sandboxed
`command` nodes, `code` nodes, tool/plugin/skill usage, shared write roots, outputs
and limits. It is stored in `run.json`/summaries and shown in the task approval
prompt. To inspect it without running:

```text
run_workflow flow: '<flow>' inspect: true
```

A flow may declare constraints; the validator rejects actual nodes that exceed
them. A top-level declaration is also checked against its statically reachable
subflows. (`inspect` still validates structure/capabilities but skips the input
state check, so required input fields are not needed just to read the manifest.)

```js
capabilities: {
  approval: 'auto',          // default; auto asks only for host commands/code
  code: false,               // reject any code nodes
  commands: 'sandboxed',     // none | sandboxed | host
  models: ['deepseek-official/deepseek-v4-flash'],
}
```

Approval policy defaults to `auto`. An interactive agent call asks **once per
workflow task** through DSH's approval service only when the aggregated manifest
contains engine-level privilege: host-trusted `command` nodes or `code` nodes.
Agent-only, sandboxed-command, model, web, tool and filesystem-write capabilities
do not by themselves trigger this task gate. `task` always asks; `none` never
asks. Static and dynamic flows use the same rule; statically reachable subflows
participate in the aggregate. Approval covers the whole task, including
background auto-resumes; a paused run resumed in the same host and session reuses
the in-process grant, while a new session or host restart asks again. Member
sessions keep `approval/policy: 'never'`; task approval does not grant their tool
escalation. Programmatic host calls without an agent are recorded as
`unattended`. The approval decision, declared policy and manifest hash are written
to `run.json`.

The plugin also exposes a host-native service:

```js
const workflows = ctx.get('workflowTasks')
await workflows.list()
await workflows.run({ flow: 'math-modeling' }, { agent, signal })
```

`run()` executes in the current DSH host (no second host process) and returns the
same JSON payload as the tool, bounded by `maxResultChars`. An interactive service
call with an `agent` uses the same task-approval path; a call without one is an
unattended host call.

### Stage contracts, loop exhaustion and budgets

`flow.spec.js` may declare a final-state contract:

```js
returns: {
  stageStatus: { type: 'string', required: true }, // passed | maxIterations
  summary: { type: 'string', required: true },
  issues: { type: 'array', element: { type: 'string' }, required: true },
}
```

After a completed run the engine validates this shape (a missing/invalid field
turns the run into an error). A team flow can therefore expose a stable
`stageStatus`/`summary`/`issues` interface and the outer gate or dynamic advisor
reads only that interface, not private fields such as `audit.ok` or
`moderator.consensus`.

`loop.onExhausted: 'fail'` returns a failed run when `maxIter` is reached without
the `until` condition; the default `'continue'` preserves the old behavior and
lets the wrapping flow record `stageStatus: 'maxIterations'`.

Per-flow controls:

- `defaults.maxTokens` is a hard run-level token budget across member-agent calls;
  an over-budget call fails the run with `token budget exceeded`. Child flows
  track their own budget.
- DSH token usage (input/output/cache totals) is accumulated in `run.json` and
  `summaries/<runId>.json` under `usage`; each child stage run records its own
  usage.
- A completed run with `sharedWorkspace` records a deterministic `artifacts`
  manifest (relative path, SHA-256, bytes, mtime) in `run.json` and its summary.
  Engine lock/metadata files and `.git`/`node_modules` are excluded. This is a
  snapshot, not a content-addressed artifact store: it makes a stage's state
  inspectable but does not automatically invalidate later reviews. Snapshot
  failures are logged without turning a completed run into an error.

### Deterministic `command` nodes

A `command` node runs one executable (no shell) with an argument array and stores its stdout
in state — for deterministic steps that must live outside the flow's JS bundle (a Python helper,
a CLI, a data script).

```js
// flow.spec.js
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

- `run` is spawned directly with `args` (templates) — **no shell**; `cwd` defaults to the flow
  directory (template; relative values resolve against it). `parse`: `json` (default; must be
  valid JSON when `store` is set) or `text` (trimmed stdout); with no `store` the output is ignored.
- `args`, `cwd`, `env` values and `idempotencyKey` are rendered as templates: a literal `{` or `}`
  must be escaped as `\{` / `\}` (inline JSON scripts need this).
- `timeoutMs` defaults to 5s (clamped by the plugin); the child is killed on timeout,
  cancellation, or a run-budget pause. stdout/stderr are each capped at 1 MiB.
- A non-zero exit is a node error (honors `onError`); the message includes the stderr tail.
- `sandbox: 'workspace-write' | 'read-only'` runs the command through the DSH
  process sandbox (`ctx.sandbox.confine`) instead of as a trusted host child;
  `workspaceRoot` is the shared workspace (or the node's `cwd`). Omit `sandbox`
  only for trusted, flow-authored commands; generated code from an agent must use
  a sandbox (the team `code-verify` flow does this for `solution/solve.py`). If a
  backend reports partial enforcement (notably Windows ACL), the run log reports
  the enforcement level.
- **Idempotency**: resume is at-least-once, so a command with external side effects must dedupe by
  `DSH_WORKFLOW_IDEMPOTENCY_KEY` (default `<flowId>:<runId>:<nodeId>`, override with
  `idempotencyKey`). The child also gets `DSH_WORKFLOW_FLOW_ID`, `DSH_WORKFLOW_RUN_ID`,
  `DSH_WORKFLOW_NODE_ID`, and `DSH_WORKFLOW_RUN_DIR`.
  Inside loops/maps, supply a per-iteration key (for example
  `idempotencyKey: 'ledger:{runId}:{loopIndex}'` or `...:{item.id}`) — the default key only
  distinguishes the node, not repeated executions.
- **Dependency hashing**: declare local script/module files or folders in `dependencies:
  ['./tools/ledger.py', './tools/lib']` on the command node (static paths, no templates; relative
  to the flow directory or absolute). Missing declared paths fail the flow load, and the declared
  contents participate in `specHash`. A local `run` file is auto-hashed when it resolves statically
  (an absolute/path-like `run` with a static/omitted `cwd`); bare interpreter names (`python`,
  `node`) and `cwd` contents are not hashed. Python/Node imports inside scripts are not traced —
  list them in `dependencies` or a directory. Flow-level `dependencies` is also available for
  code/tool assets.
- The command runs in the plugin's host process with the user's permissions (not sandboxed) — the
  same shell-level trust as the flow's JS. Undeclared external scripts are not in `specHash`.

### Subflows (`flow` nodes)

A `flow` node calls another static flow (built-in name, sibling directory name, or a path relative
to the current flow directory):

```js
// flow.spec.js
call: {
  kind: 'flow', flow: './child',
  input: { n: '{state.n}' },   // child's initial state
  store: 'childResult',        // receives the child's final state
},
```

- `inheritState: true` starts the child with a copy of the parent state (merged with `input`) and
  merges the child's final state back into the parent. Without it the child only sees `input`.
- A subflow is an **independent child run**: it has its own runId, checkpoint, lease, agent
  workspaces, transcripts and outputs, while running under the parent's budget. Child
  `defaults.runTimeoutMs` is ignored; a parent budget pause pauses the child and parent, and
  parent resume continues the same child run from its checkpoint. Recursion is limited to depth 4,
  and direct cycles are rejected at load.
- Each invocation has a parent mapping keyed by a stable execution path (call-site / loop / map /
  parallel branch) and a generation (`gN`) for restart history. Normal parent resume resumes the
  current child run (or reuses a completed child's state); a subflow inside a `parallel` branch
  restarts as a new generation on each branch re-execution, and old generations stay as history
  in the parent's `run.json`. Child runs are **internal**: `run_workflow({ resumeRunId: childId })`
  is rejected; resume the parent instead. `takeover` propagates to expired child leases.
- Child transcripts live under `<workspace>/<childFlow>/runs/<childRunId>/agents/attempt-<N>/...`,
  and child outputs are collected under `<workspace>/<childFlow>/output/<childRunId>/` (the parent
  `outputDir` does not apply to children). The parent result's `transcripts` aggregates all
  current descendants with keys like `childFlow@childRunId/attempt-1/agent`; top-level `children`
  is a flattened list of current descendant runs (parentFlow/parentRunId, flow, runId, stopReason,
  outputs, direct transcripts, error). Historical generations are in `run.json`, not the result.
- The parent's `specHash` recursively includes each reachable subflow's semantic spec/agents plus
  its bundle (including nested subflows and declared dependencies). Missing/invalid children fail
  the parent load; a changed child definition blocks resume unless `resumeStrict=true`. The
  `flow` reference must remain a static string (not a template).

### Supervisor pattern (ledger + static flows)

An unsupervised "supervisor" is a normal static flow built from the primitives above — no
special engine node:

```text
loadLedger(command) → auditPlan(code/agent) → chooseTarget(code + agent)
→ subflow(research | planning | prove | ...) → recordResult(command) → progressCheck(code)
→ loop (maxIter) until done / budget / stall → final status report (command/agent)
```

- Keep the **ledger** outside the engine (SQLite / JSON files) and expose it through `command`
  nodes: state holds IDs and small summaries only, so checkpoints stay small and resumable.
- Make every ledger write idempotent by `DSH_WORKFLOW_IDEMPOTENCY_KEY` (or a cycle/business key);
  resume is at-least-once.
- Deterministic rules (`code`: dependency/required/supersession checks, stop conditions, stall
  counter) decide *whether* to continue; an agent decides *where* (target/action) when rules are
  ambiguous. Use `when`/`optional` for conditional/optional steps and `subflow` for the reusable
  static capabilities.
- The final cycle always produces a root status report (proved/refuted/open gaps/next actions) so
  the run returns to the original root target instead of drifting.

### Dynamic-static examples

- **`dynamic-plan`** — an agent returns a plan as data; a static `map`/`branch` skeleton executes
  each step against static subflows (`inspect` via a declared local `command` dependency,
  `summarize` via a `code` module with a local import). It shows the static graph plus dynamic
  agent output, and returns the child runs in `children`.
- **`dynamic-supervisor`** — a deterministic static tick: `command` nodes load/update a JSON
  ledger (declared dependency), `code` rules choose `inspect`/`summarize`, and static subflows
  execute the steps. Use it with `input: { goal, ledgerPath }`; it demonstrates a supervisor
  skeleton without any LLM dependency.
- Template/predicate lookups support map `as` aliases with fields (`{step.note}`,
  `step.action=='inspect'`) in addition to the default `{item.*}` form.

### Math-modeling team examples

There are three top-level math-modeling examples:

- `math-modeling`: dynamic advisor over six simple single-agent capability flows
  (`scout`, `research`, `math`, `code`, `write`, `review`). This is the baseline dynamic
  supervisor.
- `math-modeling-static`: a fully static pipeline over the multi-agent team flows. It has
  no advisor.
- `math-modeling-dynamic`: a dynamic advisor that chooses which multi-agent team flow to
  call; the collaboration/audit loops stay inside the static team flows.

The reusable team capability flows live in `examples/math-modeling-team/`:

| team flow | internal static structure | main artifact |
|---|---|---|
| `scout` | problem analyst → information researcher → synthesizer | `01-scout.md` |
| `research-team` | three proposers in parallel → critic → moderator, consensus loop (max 3) | `02-research.md` |
| `math-audit` | modeler ↔ auditor loop until `audit.ok` (max 4) | `03-math.md`, `03-audit.md` |
| `code-verify` | implementer → Python run → verifier loop until `audit.ok` (max 3) | `solution/solve.py`, `solution/results.json`, `04-code.md` |
| `paper-review` | writer ↔ reviewer loop until `accept` (max 3) | `paper/paper.md`, `paper/review-<round>.md` |

`math-modeling-static` runs `prepare → scout → research-team → math-audit → code-verify
→ paper-review → gate`; it is `completed` only when the research consensus, math audit,
code audit and paper review all pass. `math-modeling-dynamic` runs an advisor
`decision` loop (max 12) that chooses one of those team flows, passes guidance, and stops
only after the same acceptance conditions. Each team flow owns its own bounded
collaboration/audit loop, so the dynamic layer does not micromanage individual agents.

The `code` team flow invokes `python`, so Python 3 must be available on PATH. All team
flows use `sharedWorkspace: '{state.projectDir}'`: every member agent's session cwd is
the shared project directory, under the session's normal `workspace-write` sandbox,
instead of an isolated per-agent workspace. No example uses
`sandbox: 'danger-full-access'`; the project directory should be inside the session
workspace. The existing `math-modeling` baseline uses the same shared-workspace
mechanism.

### Supervisor tick / ledger contract

For unattended operation, run the supervisor as **bounded ticks** rather than a long-lived flow:

1. an external scheduler (a small Node dispatcher in the host environment, invoked while the DSH
   session is available) reads the SQLite ledger in a transaction;
2. if the ledger has a current/paused run, it calls `run_workflow` with that run's `resumeRunId`
   (and `takeover: true` once its lease is stale); otherwise it starts a new tick run;
3. the tick flow records the active run id/status in the ledger and performs one bounded cycle;
   next tick resumes it if it returned `paused` (use `autoResume: 0`; the ledger is the driver);
4. a claim/lock row or SQLite transaction prevents two ticks/supervisors from clobbering each
   other. The engine's run lease is only per run and does **not** lock the ledger.

SQLite writes in command nodes should be short `BEGIN IMMEDIATE`/WAL transactions with
`busy_timeout`, keyed by `DSH_WORKFLOW_IDEMPOTENCY_KEY` (or a cycle/business key); do not hold a
DB lock across model calls. This remains safe when multiple runs (and later multiple supervisors)
write the same DB. Different SQLite files are independent; cross-database coordination is outside
the engine. Background jobs remain tied to the DSH process — the next tick after a restart is the
recovery mechanism.

Run directories created under the session workspace:

```
<workspace>/<flowId>/agent/<agentId>/agent.cordis.yml     # materialized reference snapshot
<workspace>/<flowId>/runs/<runId>/run.json                 # lifecycle status/metadata (attempt, child mapping)
<workspace>/<flowId>/runs/<runId>/checkpoint.json          # per-node checkpoint
<workspace>/<flowId>/runs/<runId>/agents/attempt-<N>/...   # per-attempt transcripts
<workspace>/<flowId>/runs/<runId>/workspace/<agentId>/     # per-agent run-isolated cwd
<workspace>/<flowId>/output/<runId>/                      # collected outputs (outputDir default)
<workspace>/<flowId>/summaries/<runId>.json               # small terminal result summary
```

### Run metadata, transcripts and cleanup

- `run.json` is written at run start and on every pause/resume/terminal transition. It records
  `status`, `attempt`, timestamps, parent/child linkage, the child-run invocation/generation
  mapping, transcript manifest, outputs, `usage` (accumulated agent token usage), `artifacts`
  (shared-workspace snapshot), `capabilities`, `approval` and error. Resume/scheduling use it; it stays inside the run
  directory.
- `summary.json` lives in `<flow>/summaries/<runId>.json` so it survives checkpoint/run-directory
  cleanup. It is written for terminal outcomes and contains a small `result` (results over 64 KiB
  are stored with `resultTruncated`, top-level keys and a SHA-256 digest), outputs, children and
  error. Paused runs only have `run.json`.
- Transcripts are per attempt: `agents/attempt-<N>/<agent>.jsonl` (repeated calls in one attempt
  use `<agent>-2.jsonl`, ...). Result keys are `attempt-<N>/<agent>` (or `...#2`); child keys are
  `childFlow@childRunId/attempt-<N>/<agent>`. Old attempts are never overwritten.
- Recommended defaults: terminal runs are kept while they are among the newest 20 of their
  top-level flow **or** younger than 30 days (union); paused/running runs and live leases are never
  touched; child runs follow their parent group. Terminal workspaces and stale leases are
  temporary. `summary` follows the same default retention but is pruned independently.
- Manual cleanup (default dry-run):

```sh
node scripts/prune-runs.mjs --workspace <workspace> [--flow <name>] \
  --keep-days 30 --keep-runs 20 --apply
```

  It never deletes output files, custom `outputDir`s, or DSH session records. Runs without
  `run.json` are skipped. DSH has no session-delete API in 0.2.x/0.3.0; hidden member session
  records and projection caches remain user-managed.

Shared modeling project directories are a separate lifecycle. `prepare` scripts write
`.dsh-workflow-project.json`; clean only engine-marked projects with a dry-run-first command:

```sh
node scripts/prune-projects.mjs --root <workspace> --keep-days 30 [--flow <name>] [--apply]
```

Directories without the marker are never touched, projects holding the live
`.dsh-workflow-project.lock` or whose marked run is still `running`/`paused` are
protected, and `outputs/`/run directories are outside its scope.

## Consumer verification (release gate)

```sh
npm run check        # typecheck + typecheck:dsh + unit tests + build
npm pack
dsh plugin --profile compat add -w ./deepseek-ai-dsh-workflow-engine-0.0.34.tgz
dsh --profile compat --dump-config | grep tool-workflow-engine
# module loads in the profile context:
node -e "import('@deepseek-ai/dsh-workflow-engine').then(m => console.log(m.name, m.inject))"

# compatibility probes (compat-audit/ is local, not shipped in the tarball):
node compat-audit/run-probes.mjs
node compat-audit/run-cross-process.mjs   # separate processes; crash/takeover uses short lease TTL
```

`npm run typecheck:dsh` type-checks the sources against the seam packages of the **deployed** dsh
installation. Resolution order: `$DSH_SEAMS_DIR`, then the global `dsh` install
(`npm root -g` → `<dsh>/node_modules/@deepseek-ai`), then
`~/.dsh/profiles/node_modules/@deepseek-ai`. It is the drift detector for dsh upgrades — run it
after bumping the dsh version.

## Known limitations

### Execution model

- Resume is **at-least-once**: a node interrupted by pause/crash may re-run, so `code` nodes must be pure and `command` nodes with external side effects must dedupe by `DSH_WORKFLOW_IDEMPOTENCY_KEY`.
- A crashed `parallel` re-runs as a whole on resume (session-mode agents gain extra turns).
- A foreground `run_workflow` holds the parent turn (segmented by `runTimeoutMs` pause/resume); use `background: true` to move it to a job. Background job lifetime is the process lifetime — a restart keeps the checkpoint, and `resumeRunId` continues manually.
- `autoResume` is bounded to 3 and needs a positive budget; there is no unbounded self-driving loop.
- A changed spec blocks resume unless `resumeStrict=true` (reproducibility gate).
- Resume restores the workflow state/stack **and** session-mode agents' conversation memory (their persisted sessions are resumed; a missing session falls back to a fresh create).
- A subflow inside a `parallel` branch follows the parallel re-run rule: after a parent pause the branch restarts and the subflow gets a new child generation; old generations remain as history.
- Subflow resume mapping and generations are internal: child runs cannot be resumed directly, and a child run's checkpoint only makes progress when its parent resumes.

### Artifacts, sessions and platform

- Hidden member sessions are marked `origin: 'subagent'` and stay out of the sidebar, but they are not openable from the Web UI directly (use the run's `transcripts` files). Session records are still persisted on disk; DSH 0.2.x/0.3.0 expose no delete API. A `discard` retention mode is not implemented.
- Run directories and summaries are not cleaned automatically; use the manual dry-run-first `scripts/prune-runs.mjs` (see above). DSH session records are never touched by it.
- Hashing is deliberately static: code/tool transitive imports use a lightweight scanner (relative static/require/literal dynamic imports; no package internals), command scripts need explicit `dependencies` for their imports, and child flow hashes are semantic (raw formatting/comments of data modules are not hashed). Flows with subflows created before 0.0.28 will have a changed `specHash` and require `resumeStrict` or a fresh run.
- Materialized `agent.cordis.yml` files are configuration reference snapshots (model route / memory / tool selection are engine-owned) — not standalone runnable presets.
- Windows: the shipped examples use pure LLM reasoning; flows that use shell tools inherit the platform's bash/pwsh platform branching via the mounted preset.

## Compatibility

- Verified against dsh **0.2.1-rc.2** and **0.3.0-rc.1** (seam packages `@deepseek-ai/dsh-{agent,llm,session,tools,skill-filesystem}`); the manifest declares `engines.dsh: "^0.2.0 || ^0.2.1-rc.2 || ^0.3.0-rc.1"` and the same range on its optional seam peers, so dsh's install-time compatibility gate rejects a mismatched runtime instead of failing later.
- Prerelease note: `^0.2.0` alone does **not** match `0.2.1-rc.2` (semver excludes prereleases unless the comparator carries the same version tuple), hence the `^0.2.1-rc.2` alternative. A hard-pinned install can be waived per exact version with `dsh plugin allow-version`.
- Setup receives the agent as its second argument; `agentCtx.agent` remains a 0.1.x fallback. The child session records `agentPreset` and `parentSession` from the parent, and the parent's composed preset is resolved via `agentPresets.composedPreset()` before falling back to `session.header.agentPreset`.
- Delegation parity: member sessions get `sandbox/mode` (from `AgentConfig.sandbox`, else the parent's explicit override) and `approval/policy: 'never'`, both with `source: 'delegation'` — a background member never blocks on an interactive approval prompt.
- Cross-version preset alias: dsh 0.2.x renamed the built-in `code` preset to `ptc`; `AgentConfig.presetId` may name either and falls back to the other (only on an unknown-preset error, retried once).
- 0.2.x presets ship `web_search`/`web_fetch` by default (fine for static pages); JS-rendered pages and browser automation still want the `playwright-cli` skill + `sandbox: 'danger-full-access'`.

## Trust model

Loading `flow.spec.js` / `agents.js` **executes arbitrary code** — treat a flow directory like a bash script (shell-level trust, same stance as the cordis toolset). Spawned agents inherit the deployment default agent preset (which may include shell tools) and are bounded by the session permission presets (`workspace-write` by default).

## Development

```sh
npm install            # with --legacy-peer-deps; seams come from the dsh installation
npm run check          # typecheck + vitest + build
```

## Model Experience

The `run_workflow` tool adds one fixed schema to the tool catalog. Run results are truncated (`maxResultChars`, default 20000) with full results retained in the run state/checkpoint. Monitoring appends `tool-workflow/*` session events.
