---
name: su2
description: 用 SU2 做可压缩气动与 CFD 分析：按需求生成 config.cfg 与网格输入，提交到平台求解服务运行，产出残差历史与流场结果。适用于翼型/叶栅绕流、内外流气动性能与收敛性评估。
---

# SU2 可压缩气动仿真

用 **SU2** 求解可压缩流动：按需求生成 `config.cfg`，连同网格文件提交到平台求解服务，取回收敛历史与流场结果。

求解器在服务端运行，**不要在本机执行 `SU2_CFD`，也不要自己拼 Shell 或 `curl`**。执行、轮询与取结果都由后台求解工具完成。

## 何时使用

- 翼型、叶型、叶栅的升阻力、表面压力与马赫数分布；
- 亚声速/跨声速/超声速内外流，伴随收敛过程诊断；
- 需要残差历史与流场可视化产物的气动评估。

不适用：不可压缩低速流动（用 OpenFOAM）、燃烧与烟气（用 FDS）、结构强度（用 CalculiX）。

## 执行流程

1. **先确认输入条件**：来流马赫数、攻角、雷诺数/湍流模型、参考量（弦长、参考面积）、网格文件是否已有。**网格是必需项**：用户没提供网格文件时，先说明需要 `*.su2`/`*.cgns` 网格，不要凭空生成。
2. **准备输入**：调用 `prepare_solver_simulation`，`solver: "su2"`，`requirement` 写清物理条件与关注的观测量，附件用 `files`（`path` + `content`）传入。返回 `ready: true` 后取回 `files`；`ready: false` 时按 `missing_information` 补齐。
3. **启动**：调用 `start_solver_simulation`，传回 `solver`、`requirement`、`files`、`options`，拿到 `run_id`。
4. **轮询**：`get_solver_simulation_status` 按 `run_id` 查询到终态；同一算例不要重复提交。
5. **取结果**：`get_solver_simulation_result` 取摘要与校验结果；`list_solver_artifacts` 看产物；`read_solver_artifact` 读 `history.csv`、`log.SU2_CFD` 等文本文件，先看尾部收敛信息。

## 结果与验收

- `status: "completed"` 且 `validation.success: true`；
- 稳态算例看 `history.csv` 末段残差是否下降到目标量级（常见要求 `rms[Rho]` ≤ 1e-6），而不是只看迭代步数；
- 产物包含 `history.csv`、`log.SU2_CFD` 与体流场文件（`flow.vtu` / `flow_*.vtu`）。

向用户汇报时给出来流条件、收敛情况、关键气动量（如升阻力系数）和是否通过校验，不要复述内部调用顺序。

## 失败处理

- 常见失败是配置键值不匹配、网格边界标记（marker）与 `MARKER_*` 不一致、CFL 过大导致发散；
- 读 `log.SU2_CFD` 末尾定位具体报错后修配置重跑；
- 同一 `run_id` 只允许一次自动修复：`repair_solver_simulation`；仍失败就把日志错误交给用户。

## 领域参考

按需读取：

- [配置格式](references/config-format.md)：`config.cfg` 的键与取值；
- [边界条件](references/boundary-conditions.md)：marker 与边界类型对应关系；
- [求解器选择](references/solver-selection.md)：可压/不可压、稳态/非稳态的选择；
- [工作流指南](references/workflow-guide.md)：从网格到收敛的完整步骤；
- [失败模式](references/failure-patterns.md)：报错与修法。
