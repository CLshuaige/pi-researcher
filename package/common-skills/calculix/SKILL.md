---
name: calculix
description: 用 CalculiX 做结构与传热有限元分析：按需求生成 model.inp（Abaqus 风格输入）并包含冻结网格，提交到平台求解服务运行，产出位移、应力、模态或温度场结果。适用于结构强度、模态与稳态传热。
---

# CalculiX 结构与热分析

用 **CalculiX**（`ccx`）做有限元分析：按需求生成一份 Abaqus 风格的 `model.inp`，连同网格文件提交到平台求解服务，取回位移/应力/模态/温度结果。

求解器在服务端运行，**不要在本机执行 `ccx`，也不要自己拼 Shell 或 `curl`**。执行、轮询与取结果都由后台求解工具完成。

## 何时使用

- 静力强度：位移、反力、von Mises 应力；
- 模态：固有频率与振型；
- 稳态传热：温度场与热流。

不适用：流体与燃烧（用 OpenFOAM / FDS）、电磁（用 Meep）。

## 执行流程

1. **先确认分析类型与输入**：分析类型（静力/模态/稳态传热）、材料参数（弹性模量、泊松比、密度、导热系数）、约束与载荷、单位制、网格文件是否已有。**网格是必需项**：用户没给网格时说明需要 `mesh.inp`，不要自行编造网格。
2. **准备输入**：调用 `prepare_solver_simulation`，`solver: "calculix"`，`requirement` 写清几何、材料、约束、载荷、观测量，附件用 `files` 传入。`ready: true` 后取回 `files`；`ready: false` 时按 `missing_information` 补齐。
3. **启动**：调用 `start_solver_simulation`，传回 `solver`、`requirement`、`files`、`options`，拿到 `run_id`。
4. **轮询**：`get_solver_simulation_status` 查到终态，同一算例不要重复提交。
5. **取结果**：`get_solver_simulation_result` 取摘要与校验；`list_solver_artifacts` 看产物；`read_solver_artifact` 读 `log.ccx`、`.dat`、`.frd` 中的文本部分，注意 `.frd` 很大，只读需要片段。

## 结果与验收

- `status: "completed"` 且 `validation.success: true`；
- 日志里出现正常的 job finished，且没有 `*ERROR`；
- 结果字段覆盖所请求的观测量（如 `*NODE FILE U, RF`、`*EL FILE S`、传热用 `NT` / `HFL`）；
- 模态分析还要给出频率表。

向用户汇报分析类型、边界条件、关键量与是否通过校验，不要复述内部调用顺序。

## 失败处理

- 常见失败是 deck 语法、`*INCLUDE` 网格路径、单位制不一致、约束不足导致刚体位移；
- 读日志定位报错后修 deck 重跑；
- 同一 `run_id` 只允许一次自动修复：`repair_solver_simulation`；仍失败把具体报错交给用户。

## 领域参考

按需读取：

- [输入语法](references/deck-syntax.md)：关键字卡片与写法；
- [分析类型](references/analysis-types.md)：静力/模态/传热各自的卡片组合；
- [网格与节点集](references/mesh-and-nsets.md)：`*NSET`/`*ELSET` 与网格文件配合；
- [输出与观测量](references/output-and-qoi.md)：结果块与 `.dat` 输出；
- [失败模式](references/failure-patterns.md)：报错与修法。
