# math-modeling-static

全静态数学建模团队示例：没有 advisor，顶层就是固定 sequence：

```text
prepare → scout → research-team → math-audit → code-verify → paper-review → gate
```

所有协作/审核逻辑都在静态团队 flow 内部（`examples/math-modeling-team/`）。
最终只有以下条件都满足时 `status` 才是 `completed`：

- research-team 的 `moderator.consensus == true`；
- math-audit 的 `audit.ok == true`；
- code-verify 的 `audit.ok == true`；
- paper-review 的 `audit.verdict == 'accept'`。

运行：

```text
run_workflow flow: 'math-modeling-static' input: {
  problem: '@file:./examples/math-modeling/problem.example.md',
  projectDir: './modeling-static'
}
```

`projectDir` 应在会话工作区内；`code-verify` 需要 PATH 上有 Python 3。
