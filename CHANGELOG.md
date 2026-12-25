# Changelog

## 0.0.34 — 2026-12-25

### Changed

- Task approval now defaults to `auto`: an interactive agent call asks before
  start only when the aggregated capability manifest contains engine-level
  privilege — host-trusted `command` nodes or `code` nodes. Agent-only flows,
  sandboxed commands, model calls, web tools and filesystem writes do not by
  themselves trigger the task gate. Static and dynamic flows use the same rule,
  and statically reachable subflows participate in the aggregate.
- `capabilities.approval` accepts `auto` (default), `task` (always ask) and
  `none` (never ask). `task` and `none` remain explicit overrides.
- `TaskApprovalInfo` records both the declared `policy` and the effective `mode`;
  `inspect` returns `policy`, effective `mode` and `required` so callers can see
  whether approval would be requested.

### Verification

- 27 unit-test files / 220 tests.
- Unit tests cover auto-skip for agent-only flows, auto-ask for host commands,
  explicit `task`/`none`, approval caching and approval rejection.
- 34/34 compatibility probes on dsh 0.2.1-rc.2 and 0.3.0-rc.1; they inspect the
  default `auto` decision and confirm a
  host-command flow still resolves to the effective `task` mode.

## 0.0.33 — 2026-12-24

### Added

- Host-native execution API: the plugin provides `ctx.workflowTasks` with `list()`
  and `run(args, { agent?, signal? })`, executing in the current DSH host without a
  second host process. The existing `run_workflow` tool remains the agent-facing
  entry point.
- Task-level approval: interactive agent calls ask DSH's approval service once per
  workflow task before starting. The decision, manifest hash and source are stored
  in `run.json` and summaries. Paused tasks resumed in the same host/session reuse
  the in-process grant; background auto-resumes never re-prompt. A new session or
  host restart asks again.
- Capability manifest: derived from the flow, agents and statically reachable
  subflows (agents/models, tool/plugin/skill usage, host vs sandboxed commands,
  code nodes, write scopes, outputs and limits). `run_workflow inspect: true`
  returns it without approval or execution; it is also recorded in run metadata.
- Optional `flow.capabilities` declarations constrain the task: `approval`
  (`task`/`none`), `code`, `commands` (`none`/`sandboxed`/`host`) and allowed
  `models`. Top-level declarations are also checked against subflow capabilities.
- Long-budget runs automatically use managed `ctx.jobs` background jobs when
  `background` is omitted or `'auto'` and the run budget reaches
  `autoBackgroundThresholdMs` (configurable; default 300000 ms). `false` /
  `'foreground'` and `true` / `'background'` force either path. Background start
  results include `capabilities` and `approval`.

### Verification

- 27 unit-test files / 216 tests.
- 34/34 compatibility probes on dsh 0.2.1-rc.2 and 0.3.0-rc.1, including host
  service execution, capability inspection, automatic background selection and
  existing regressions.

## 0.0.32 — 2026-12-23 (unreleased)

### Added

- Per-agent tool boundaries: `allowTools` / `denyTools` restrict inherited tools
  through DSH's scoped tool filter.
- `workspaceWriteRoots`: a per-agent write guard for `write`, `edit`, `apply_patch`
  and `str_replace_editor`; process tools are denied while roots are enforced.
- `command` nodes accept `sandbox: 'read-only' | 'workspace-write'`, executing
  through `ctx.sandbox.confine`; `code-verify` uses it for generated Python.
- `sharedWorkspace` resolution now rejects paths (including symlink targets) outside
  the session workspace; a top-level run holds `.dsh-workflow-project.lock` and
  rejects a concurrent top-level run on the same project.
- `flow.returns`: validated final-state contract. Team flows expose
  `stageStatus` / `summary` / `issues`; static and dynamic gates read the contract.
- `loop.onExhausted: 'fail'`; default `'continue'` keeps prior behavior.
- `defaults.maxTokens` run-level token budget; run metadata and summaries record
  `usage` and shared-workspace `artifacts` (SHA-256 snapshot).
- `scripts/prune-projects.mjs` for marked project directories, with dry-run default,
  lock protection and retention; prepare scripts write `.dsh-workflow-project.json`.
- Research-team proposer round now runs A/B/C in parallel with distinct state keys
  and write roots; critic/moderator still join.

### Fixed

- `parallel` now propagates a branch `failed` signal (token-budget fatal or
  `loop.onExhausted: 'fail'`) instead of reporting completion.
- Inline nodes in sequence/loop/map/decision/parallel bodies are validated for the
  new `sandbox`, `onExhausted`, and other fields.
- Failed outcomes now carry the originating node id instead of a synthetic `fail`.
- Token usage also counts failed/aborted `assistant/attempt` streams and falls back
  when `totalTokens` is missing or zero.
- Project locks are shared across a whole run tree (including parallel siblings)
  and held until the top-level run ends; project markers retain run history for
  paused-run cleanup protection.
- `returns` validation now checks array element types recursively.
- `workspaceWriteRoots` canonicalizes symlink targets, matches globs
  case-insensitively on Windows, denies empty-root writes, and denies delegated
  tools. Engine lock/marker files are protected from file-tool edits.
- `prune-projects` requires `--root`, ignores expired locks, protects paused/running
  run history, and never deletes the passed root.
- Artifact snapshots stream-hash files and use a fixed path order; snapshot failures
  do not fail a completed run.

### Verification

- 25 unit-test files / 205 tests; compatibility probes 31/31 on dsh 0.2.1-rc.2 and
  0.3.0-rc.1 (including tool policy, write-root denial, command sandbox, returns,
  token budget, usage, artifact snapshot and project lock).
- Cross-process probes 2/2 on dsh 0.3.0-rc.1 (pause/resume and crashed-lease takeover).
- Existing full math-modeling comparison runs predate the new tool policies and
  parallel proposer round; they were not re-run for this release.

## 0.0.31 — 2026-12-23 (unreleased)

### Added

- `sharedWorkspace` flow field: all member agents in a run can use one rendered project
  directory as their session cwd, under the normal `workspace-write` sandbox. The
  directory is rendered from `{state, flowId, runId}`, resolved/created at run start,
  and used instead of the per-agent isolated workspace.
- Static multi-agent team flows in `examples/math-modeling-team/`:
  - `scout`: problem analyst → information researcher → synthesizer;
  - `research-team`: proposer A/B/C → critic → moderator with a bounded consensus loop;
  - `math-audit`: modeler ↔ auditor loop until the model passes;
  - `code-verify`: implementer → Python run → verifier loop until results pass;
  - `paper-review`: writer ↔ reviewer loop until the paper is accepted.
- `math-modeling-static`: fully static top-level pipeline over the team flows, with a
  passing gate for research/math/code/paper audits.
- `math-modeling-dynamic`: advisor-level dynamic supervisor over the same team flows.
- Existing `math-modeling` now also uses `sharedWorkspace` and no longer grants
  `danger-full-access` to its member agents.

### Verification

- 22 unit-test files / 185 tests after adding shared-workspace and team-flow tests.
- 25 compatibility probes on dsh 0.2.1-rc.2 and 0.3.0-rc.1, including the
  shared-workspace member-cwd probe; 2/2 cross-process probes on 0.3.0-rc.1.
- Same-problem comparison (two-product LP, dsh 0.3.0-rc.1):
  - `math-modeling` baseline: completed, 51 min, 7 child runs, 38 KB paper,
    `review-7` accept;
  - `math-modeling-static`: completed, 102 min (one budget pause/resume), 5 child
    runs, 57 KB paper, review accept;
  - `math-modeling-dynamic`: completed, 77 min (one budget pause/resume), 5 child
    runs, 88 KB paper, review accept.
  All three produced the same core result (`x*=40`, `y*=20`, `Z*=2200`).

## 0.0.30 — 2026-12-23 (unreleased)

### Added

- `math-modeling` example: an advisor-led research team built from a static decision loop
  and six static capability subflows:
  - `scout` (problem understanding and information research),
  - `research` (modeling approach comparison),
  - `math` (pure mathematical modeling and derivation),
  - `code` (Python implementation, execution and result verification),
  - `write` (paper writing),
  - `review` (review with accept/revise/reject verdict).
- The advisor sees stage summaries, iteration numbers and review issues; review failures
  can send the team back to any upstream stage while later stages cascade by artifact
  freshness. A bounded 20-round loop prevents runaway runs.

### Verification

- 21 unit-test files / 181 tests, including load/validation of the new example and its
  static subflows.
- 24 compatibility probes on dsh 0.2.1-rc.2 and 0.3.0-rc.1; 2/2 cross-process probes on
  both versions.
- End-to-end demo on dsh 0.3.0-rc.1 solved a two-product linear-programming problem:
  the advisor ran 8 rounds, sent the code stage back after the verifier found a
  figure/data error, then completed write → review with an `accept` verdict and produced
  `paper/paper.md` (local run `mxznyd9e-51a8pb12`).

## 0.0.29 — 2026-12-23 (unreleased)

### Added

- Two dynamic-static examples:
  - `dynamic-plan`: agent-generated plan data executed by a static map/branch skeleton over
    static subflows (`inspect` with a declared local command dependency, `summarize` with a
    code module that imports a helper).
  - `dynamic-supervisor`: deterministic static tick over a JSON ledger via declared command
    dependencies, code rules choosing `inspect`/`summarize`, and static subflows.
- Template and predicate lookups now resolve fields of map `as` aliases
  (`{step.note}`, `step.action=='inspect'`), not just the whole alias or `item.*`.

### Verification

- 21 unit-test files / 181 tests, adding tool transitive-import hashing, TTL/config
  validation, and cleanup-script tests (paused/live/legacy protection, group-aware
  `--flow`, workspace/lease cleanup, independent summaries).
- 24 compatibility probes on dsh 0.2.1-rc.2 and 0.3.0-rc.1, including child output
  collection, child metadata/summary fields, multi-attempt transcript files, and
  parallel child generation/history; 2/2 cross-process probes on both versions.

## 0.0.28 — 2026-12-22 (unreleased)

### Added

- **Content hashing of code/tool dependency graphs**: code modules and agent tool modules now hash
  their local relative import graph recursively (static import/re-export, literal dynamic import,
  `require`); unresolved relative imports fail the flow load. Flow-level `dependencies` and
  command `dependencies` declare static files/folders for assets and runtime-loaded files; a
  statically resolvable local `run` file is hashed automatically. Interpreter names, `cwd`
  contents and undeclared external scripts are not hashed.
- **Recursive subflow hashing**: parent `specHash` includes each reachable child flow's semantic
  spec/agents and bundle (including nested subflows and their dependencies). Missing/invalid child
  flows fail parent load; changing a child definition blocks resume unless `resumeStrict=true`.
- **Independent child runs**: subflow invocations are real child runs with their own checkpoint,
  lease, workspace, transcripts and outputs. Parent `run.json` maps stable invocation paths to
  generations/history; normal resume continues the child, parallel branch re-execution starts a
  new generation, and old generations stay as history. Child runs share the parent budget; their
  own `defaults.runTimeoutMs` is ignored. Child runs are internal and reject direct `resumeRunId`;
  `takeover` propagates to their leases.
- **Run metadata/summaries**: `runs/<runId>/run.json` records lifecycle status, attempt, parent/child
  linkage and child mappings; `<flow>/summaries/<runId>.json` retains a small terminal result
  summary (64 KiB cap with truncation/digest), outputs, children and error.
- **Per-attempt transcripts**: files live under `agents/attempt-<N>/`; result keys are
  `attempt-<N>/<agent>` and child keys are `childFlow@childRunId/attempt-<N>/<agent>`. Parent
  results also expose a flattened `children` list of current descendants.
- **Structural IDs for inline nodes**: runtime-generated stable node IDs (from the frame scope and
  slot) and invocation paths replace the shared `inline` node id; checkpoints carry frame scopes
  and old checkpoints without scope retain the legacy fallback.
- **Lease configuration**: plugin `leaseTtlMs`/`leaseHeartbeatMs` (defaults 30s/5s) and test env
  overrides `DSH_WORKFLOW_LEASE_TTL_MS`/`DSH_WORKFLOW_LEASE_HEARTBEAT_MS`.
- **Manual cleanup**: `scripts/prune-runs.mjs` with dry-run default, union retention (newest N or
  keep-days), paused/live-lease protection, parent-grouped child cleanup, terminal workspace/stale
  lease cleanup, independent summary pruning; never touches outputs or DSH sessions.
- **Verification**: 19 unit-test files / 173 tests; 20 compatibility probes on dsh 0.2.1-rc.2 and
  0.3.0-rc.1; 2 cross-process probes covering graceful pause/restart/resume and crash/takeover
  with short lease TTL. README/README.zh merged and corrected known limitations, added metadata,
  cleanup, hashing and supervisor tick/ledger contracts.

### Changed / breaking

- Transcript result keys now include the attempt prefix (`attempt-1/<agent>`); old keys were
  `<agent>`. Existing consumers and probes must update.
- Flows with subflow nodes get a new `specHash` (child definitions are now included); existing
  checkpoints require `resumeStrict` or a new run.
- Child run IDs now include a generation (`<parentRunId>-<hash>-gN`); subflow child runs cannot be
  resumed directly.
- `summary.json` (outside run dirs) and `run.json` (inside run dirs) are new artifacts.

## 0.0.27 — 2026-12-22 (unreleased)

### Fixed

- Subflow isolation: each invocation now gets its own child run id (`<parentRunId>-<nodeId>`), so
  parallel subflows of the same child flow no longer share agent workspaces or default command
  idempotency keys; child commands receive that id as `DSH_WORKFLOW_RUN_ID` and child templates
  can use `{parentRunId}`.
- The orchestrator checkpoint now honors `hooks.isRunPaused()`, so a subflow (shared parent
  budget) pauses at its next checkpoint instead of only at agent/command boundaries.
- A decision routing failure ("no case matches ... and no default") now goes through
  `onError`/`optional` instead of always returning a node error.
- `when` must be a string predicate (validated at load time).

## 0.0.26 — 2026-12-21 (unreleased)

### Added

- **`flow` (subflow) node**: call another static flow by built-in name, sibling directory, or
  relative path. The child has its own spec/agents/personas/code/workspace, runs inside the
  parent's runId and lease, and returns its final state via `store`; `inheritState: true` starts
  from a copy of the parent state and merges the child's final state back. Child progress is not
  checkpointed — a pause inside a subflow pauses the parent and resume re-runs the subflow node
  (at-least-once). Depth limit 4, direct cycles rejected, child transcripts land under
  `agents/<childFlow>/`.
- **`when` guard** on every node (predicate evaluated before execution; false skips the node) and
  **`optional`** on leaf nodes (`agent`/`decision`/`code`/`command`/`flow`): a failure is stored as
  `{ error }` in the node's `store` (or node id) and execution continues, like `onError: continue`
  without overriding an explicit node/spec `onError`.
- README sections for subflows and the **supervisor pattern** (external ledger via `command`,
  rule-based target selection, `subflow` capabilities, progress/stall/stop and final root report).
- Tests: when/optional orchestration, subflow store/inheritState, subflow validation; probes 15
  (`smoke-subflow`) and 16 (`smoke-guards`).

### Notes

- Subflow definitions resolve at execution time; resume validates only the parent flow's specHash.
- The supervisor/ledger remains a pattern built from `command` + `code` + `agent` + `subflow` —
  no engine-level ledger primitive is added.

## 0.0.25 — 2026-12-21 (unreleased)

### Added

- **`command` node**: deterministic external step beside `code`/`agent`. Spawns one executable
  directly (`run` + template `args`, **no shell**), default `cwd` = flow directory, stores stdout
  in `store` (`parse: 'json'` default, or `'text'`), `timeoutMs` (default 5s, clamped), output cap
  1 MiB per stream, non-zero exit → node error honoring `onError`.
- Idempotency contract: resume is at-least-once; the child receives
  `DSH_WORKFLOW_IDEMPOTENCY_KEY` (default `<flowId>:<runId>:<nodeId>`, overridable via
  `idempotencyKey`), plus `DSH_WORKFLOW_FLOW_ID`/`RUN_ID`/`NODE_ID`/`RUN_DIR`. The command is
  killed on timeout, cancellation, or a run-budget pause.
- Cancellation during any primitive now returns `cancelled` (previously a cancellation during a
  running node could surface as an error).
- Tests: command executor (JSON/text/env/cwd/non-zero/timeout/abort/cap/no-store), orchestrator
  command dispatch/retry/continue, validation; probe 14 (`smoke-command`).

### Notes

- Command runs in the plugin host process with the user's rights (not sandboxed) — shell-level
  trust like the flow's JS; executables/scripts outside the flow are not hashed into `specHash`.
- `args`, `cwd`, `env` values and `idempotencyKey` are rendered as templates: literal braces must
  be escaped as `\{` / `\}` (same as other templates).

## 0.0.24 — 2026-12-21 (unreleased)

### Fixed

- **Resume context**: `map`/`loop` context (`item`, `loopIndex`, `as` variables) is derived from
  the active frames instead of transient fields, so resume inside a loop/map keeps the variables,
  and nested loops/maps restore the enclosing scope after an inner loop ends.
- **Parallel isolation**: each branch has its own execution stack; decisions, `goto`, and
  checkpoints stay inside the branch, branches inherit the enclosing map/loop context, and a pause
  inside `parallel` resumes from the last checkpoint before the parallel node (the node is
  re-executed). Validation rejects declared writes to the same state key across branches.
- **One-shot sessions**: `memory: 'none'` agent calls always mint a fresh session id (previously a
  second non-structured call reused the id and failed with `SessionAlreadyExistsError`); checkpoints
  keep only session-mode agents.
- **Session lifecycle**: every run outcome (including paused/cancelled) now disposes live agents and
  exports transcripts; the no-op dispose reuse path was removed so resumed runs release their
  sessions, and transcript exports no longer overwrite each other (first `<agent>.jsonl`, later
  `<agent>-N.jsonl`; result keys `<agent>`, `<agent>#N`).
- **Code nodes** now receive the pause signal (`runAbort`) as well as cancellation.
- **Flow bundle hashing** covers per-agent tool modules and skill-folder files; code modules
  reachable only through `decision` cases are included in the bundle and parity checks.
- **Validation**: `onError` is now validated on agent and decision nodes; decision targets
  participate in the parallel session-agent conflict check; conflicting parallel state writes fail
  at load time.
- `typecheck:dsh` prefers the global dsh install (`npm root -g`) instead of the stale
  `~/.dsh/profiles/node_modules` junction.

### Notes

- Nodes are at-least-once on resume: external side effects (future `command` nodes) must be
  idempotent. Parallel nodes paused mid-flight are re-executed from their last checkpoint.
- The new acceptance tests cover resume inside map/loop, nested loop scoping, decision routing in
  parallel branches, parallel-within-map context, node-level `onError` validation, parallel write
  conflicts, tools/skills hashing, and decision-case code modules.

## 0.0.23 — 2026-12-13 (unreleased)

### Added

- **Default member-session policy**: flows now default to `visibility: 'hidden'` (member
  sessions carry `origin: 'subagent'` and never appear in the Web sidebar, including
  "Ungrouped") and `transcript: 'run'` (a JSONL copy in `runs/<runId>/agents/<agentId>.jsonl`,
  listed in the result's `transcripts`). Both are overridable per flow (`defaults.visibility`,
  `defaults.transcript`) and per agent.
- `src/engine/policy.ts`: pure precedence resolver (agent → flow → plugin default), unit-tested.

### Changed

- `engines.dsh`: added `^0.3.0-rc.1`. Verified against dsh 0.3.0-rc.1: `typecheck:dsh` 0 errors,
  12/12 probe flows (plus the new default-policy probe) on both 0.2.1-rc.2 and 0.3.0-rc.1.
  The web profile's exact-version exemption for 0.0.22 can be revoked.
- Session records are still persisted on disk (DSH has no per-session "don't persist" or delete
  API in 0.2.x/0.3.0); this release only hides them from the sidebar and keeps a run-scoped copy.
  A `discard` retention mode is intentionally not implemented yet.

## 0.0.22 — 2026-11-20 (unreleased)

### Added

- **`visibility: 'hidden'`** on an agent (or `defaults.visibility` on the flow): the member
  session is created with DSH's `origin: 'subagent'` marker (plus `parentSession` lineage and
  `delegationDepth: 1`). The Web client hides `origin === 'subagent'` sessions from every
  workspace bucket, so workflow members no longer pile up under "Ungrouped". The transcript is
  still persisted by DSH — this is a visibility switch, not a deletion.
- **`transcript: 'run'`** on an agent: before the session is disposed, a JSONL copy is written to
  `runs/<runId>/agents/<agentId>.jsonl` (header line + every event) and listed in the run
  result's `transcripts` map. Gives every run a durable, flow-scoped audit copy.
- 15 test files / 131 tests (session-meta builder, transcript formatting/export, validation).

### Notes

- DSH has no "don't persist this session" switch and no public delete API for sessions or their
  projection-cache rows, so `hidden` cannot remove the on-disk records — only the sidebar entry.
  Existing "Ungrouped" rows from earlier runs stay until deleted manually.

## 0.0.21 — 2026-11-17 (unreleased)

### Added

- **`code` node**: a first-class deterministic step beside `agent`/`decision`. The body gets
  `{ state, item, loopIndex, get, render, now, log, fail, signal }` (no `ctx`, no agent access),
  returns `{ patch?, value?, signal?: 'break' }`, and is engine-checkpointed like any other node.
  `fail()` ends the run as `failed`; a throw honors `onError` (`retry`/`continue`/`goto`/`abort`).
  Module bodies (`{ module: './code/x.mjs' }`) are preferred over inline bodies; `timeoutMs`
  (default 5s) is cooperative. Bodies must be pure — a resume replays them.
- **Flow bundle**: `personaRef` resolves `personas/<name>.md` (`.md`/`.markdown`/`.txt`), and every
  referenced code module is hashed by content. The bundle hash is folded into `specHash`, so editing
  a persona or code module blocks a stale resume instead of mixing old and new behavior.
- `src/engine/import-fresh.ts`: one cache-busting import helper, now also used by per-agent tool
  modules (`tools: [...]`), so an edited tool module takes effect without a restart.

### Changed

- `AgentConfig.persona` is optional: exactly one of `persona` / `personaRef` is required.
- `hashSpec(spec, agents, bundle?)` hashes the flow bundle; checkpoints from before this version
  still resume when the spec and agents are unchanged and the bundle is empty.

## 0.0.20 — 2026-10-22 (unreleased)

### Added

- **Background runs** (`background: true`): the run is registered as an owned `ctx.jobs`
  job and the tool returns `{ stopReason: 'started', jobId, runId }` immediately, so a long
  flow no longer holds the parent turn. Phase changes feed the job progress line and
  `tool-workflow/*` narration lands in the job output ring; the settled job carries the same
  JSON as a foreground call. A background run requires a positive run budget
  (`flow defaults.runTimeoutMs` or plugin `runTimeoutMs`) and is rejected otherwise.
  Job outcomes are `completed | killed | failed`; `paused` settles as `failed` with a
  `paused: … (runId=…)` detail (the job vocabulary has no `paused`).
- **Bounded auto-resume** (`autoResume`, 0–3, background only): a paused background run
  resumes itself up to N times, each resume spending one fresh budget window, so total work
  stays bounded by `budget × (N + 1)`. Default 0.
- **Run-level lease** (`runs/<runId>/lease.json`, 5s heartbeat, 30s TTL): one writer per run.
  A concurrent manual resume while a background job owns the run is rejected with the current
  owner and expiry; a lease left by a crashed process needs `takeover: true`. This closes the
  last-writer-wins window between a manual resume and a background job.

### Changed

- `paused` and `cancelled` results now carry a `message` with the exact resume/kill guidance
  plus a `checkpointPath`, instead of only the state.

### Tests

- Lease acquisition/conflict/expiry/takeover/release, job-outcome mapping, and the bounded
  auto-resume loop are unit-tested; the compatibility harness gained two probes (background
  job + auto-resume, concurrent-writer rejection) and now runs 10 probes against a real dsh
  profile.

## 0.0.19 — 2026-10-22 (unreleased)

### Added

- `state.<field>.path: true`: a string input declared as a path is resolved against the
  session workspace when the flow loads, so member agents (whose cwd is their own
  run-isolated workspace) receive an absolute path. `file-inspect` (`file`, `dir`) and
  `analysis-report` (`sourceDir`) now declare it; `run_workflow flow: 'file-inspect'
  input: { file: './README.md', dir: './examples' }` works as documented.
- `npm run typecheck:dsh` (`scripts/typecheck-dsh.mjs`): type-check against the seam
  packages of the **deployed** dsh installation (`$DSH_SEAMS_DIR` or
  `~/.dsh/profiles/node_modules/@deepseek-ai`). Wired into `npm run check`.

### Fixed

- A run that paused before its first node completed left no checkpoint (a later resume
  failed with `ENOENT`). The engine now writes an initial checkpoint, and a genuinely
  missing checkpoint yields a readable error instead of a raw filesystem one.
- Flow modules are cache-busted by `mtime+size`, so editing `flow.spec.js` / `agents.js`
  takes effect within one process and the `resumeStrict` spec-changed gate is meaningful.
- Materialized `agent.cordis.yml` snapshots report the real package version instead of a
  hard-coded one.
- `workspaceRoot` falls back to the sandbox policy root (then fails loudly) instead of
  silently using `process.cwd()`.
- `src/index.ts` contained three invalid UTF-8 byte sequences; it is valid UTF-8 again.

### Changed

- Manifest: `engines.dsh: "^0.2.0 || ^0.2.1-rc.2"`; the seam packages are declared as
  **optional** peer dependencies (dsh provides them through its healed profile tree) and
  devDependencies are realigned to 0.2.1-rc.2. Prerelease note: `^0.2.0` alone does not
  match `0.2.1-rc.2`, hence the second alternative.
- Per-agent sessions record `agentPreset` + `parentSession`, inherit the parent's composed
  preset (`agentPresets.composedPreset()` first, `session.header.agentPreset` as fallback),
  pin `approval/policy: 'never'` so background members never block on an approval prompt,
  and inherit the parent's explicit sandbox override when `AgentConfig.sandbox` is unset.
- `AgentConfig.sandbox` is typed as the exported `SandboxMode`.
- PR4 documentation/assets: README compatibility and install references updated,
  CHANGELOG added, generated run directories ignored, stale `0.0.1` / `0.0.15` tarballs
  removed.

## 0.0.18 — 2026-10-22 (unreleased)

- dsh 0.2.1-rc.2 compatibility: `AgentSetup` typed against the real `Agent` (0.1.x
  `agentCtx.agent` retained as fallback), platform event declarations for
  `sandbox/mode` / `approval/policy`, optional seam peers + `engines.dsh`, and a
  deployment-seam typecheck (`typecheck:dsh`).
- Verified with 7 probes (`compat-audit/run-probes.mjs`) against a real dsh `compat`
  profile: composition, `list`, agent call, decision/structured output, flow reload,
  pause→resume with session memory, and first-node pause.

## 0.0.17 — previous GitHub tag

See the repository history before this release.
