# Changelog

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
