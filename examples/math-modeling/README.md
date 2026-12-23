# math-modeling

一个由导师 agent 驱动的数学建模团队流程，展示“静态能力 flow + 动态决策循环”。

## 静态能力 flow

| flow | 作用 | 主要产物 |
|---|---|---|
| `scout` | 读懂题目、信息搜索、提炼数据/假设 | `01-scout.md` |
| `research` | 比较建模方案并给出推荐 | `02-research.md` |
| `math` | 纯数学建模、推导与证明 | `03-math.md` |
| `code` | 编写并运行 Python 求解程序，验收结果 | `solution/solve.py`、`solution/results.json`、`04-code.md` |
| `write` | 写完整建模论文 | `paper/paper.md` |
| `review` | 审稿并给出 accept/revise/reject | `paper/review-<iteration>.md` |

## 动态 supervisor

顶层 `math-modeling` 是一个静态决策骨架：

```text
prepare → advisor decision loop → one static subflow → loop
                       ↓ review.verdict == accept
                     finish
```

导师 `advisor` 根据各阶段摘要、iteration 和审稿 issues 选择下一个静态能力；
审稿要求 revise/reject 时，导师可以回退到任一上游阶段，之后按
research → math → code → write → review 的依赖顺序继续。最多 20 轮；
达到上限仍未 accept 时最终状态为 `incomplete`。

## 运行

```text
run_workflow flow: 'math-modeling' input: {
  problem: '@file:./examples/math-modeling/problem.example.md',
  projectDir: './modeling-project'
}
```

`problem.example.md` 是可直接用于试跑的两产品线性规划示例题目。

`projectDir` 必须在会话工作区内；流程会在其中创建 `problem.md`、`paper/`、
`solution/` 和各阶段中间产物。`code` 阶段要求系统有可用的 `python` 命令。

该流程会真实调用多个 agent 和 Python 求解，耗时可能较长；建议用后台 job 运行。
一次线性规划示例的完整试跑约 50 分钟：导师共进行 8 轮决策，`code` 验收发现图表数据
问题后回退 `code` 修复，随后继续 `write` → `review`，最终 `review` 给出 `accept`。

因为六个静态能力是独立 child run，各自拥有独立 workspace，而项目文件需要跨
阶段共享，示例中的 advisor 和成员 agent 显式设置了
`sandbox: 'danger-full-access'`。如果不希望授予该权限，应改成由宿主提供共享
工作区/文件服务，而不是直接把 `projectDir` 指向 child workspace 之外。
