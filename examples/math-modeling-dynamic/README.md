# math-modeling-dynamic

动态导师 + 静态团队能力的组合示例：

```text
prepare → advisor decision loop → one team flow → loop → stop
```

导师只做阶段级选择（`scout` / `research-team` / `math-audit` / `code-verify` /
`paper-review` / `stop`），不操作团队内部的具体讨论、审核和修复循环。团队 flow 来自
`examples/math-modeling-team/`。

只有 research consensus、math audit、code audit 都通过，且 paper review 为 `accept` 时，
导师才应选择 `stop`；最多 12 轮，未达到条件则状态为 `incomplete`。

运行：

```text
run_workflow flow: 'math-modeling-dynamic' input: {
  problem: '@file:./examples/math-modeling/problem.example.md',
  projectDir: './modeling-dynamic'
}
```

所有成员 agent 通过 `sharedWorkspace` 共享项目目录，在 `workspace-write` 下读写。
