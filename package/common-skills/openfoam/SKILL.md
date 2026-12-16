---
name: openfoam
description: 用 OpenFOAM 做通用 CFD 与传热分析：按需求组织 0/ constant/ system/ 算例目录并提交到平台求解服务运行，产出残差日志与场结果。适用于不可压缩流、湍流、传热与共轭传热、多相流。
---

# OpenFOAM 通用 CFD 与传热

用 **OpenFOAM** 完成一个 CFD 算例：按需求组织 `0/`、`constant/`、`system/` 目录，提交到平台求解服务运行，取回残差历史与场结果。

求解器在服务端运行，**不要在本机执行 `foamRun`/`blockMesh`，也不要自己拼 Shell 或 `curl`**。执行、轮询与取结果都由后台求解工具完成。

## 何时使用

- 不可压缩/低速流动、内流与外流；
- 湍流（RANS/LES）、传热与共轭传热；
- 多相流（VOF）与需要自定义求解器设置的多物理场算例。

不适用：可压缩气动（优先 SU2）、火灾与烟气（FDS）、结构强度（CalculiX）。

## 执行流程

1. **先确认物理与几何**：流体属性、湍流模型、边界条件类型与数值、是否传热、网格来源（自行生成还是用户提供）、模拟时长或收敛判据、关注的观测量。
2. **准备输入**：调用 `prepare_solver_simulation`，`solver: "openfoam"`，`requirement` 写清物理设置和目录结构要求，附件用 `files`（`path` 保留 `0/U`、`system/controlDict` 这样的相对路径，`content` 写文件内容）。`ready: true` 后取回 `files`；`ready: false` 时按 `missing_information` 补齐。
3. **启动**：调用 `start_solver_simulation`，传回 `solver`、`requirement`、`files`、`options`，拿到 `run_id`。
4. **轮询**：`get_solver_simulation_status` 查到终态，同一算例不要重复提交。
5. **取结果**：`get_solver_simulation_result` 取摘要与校验；`list_solver_artifacts` 看产物；`read_solver_artifact` 读日志与 `postProcessing/` 下的文本结果，日志只读尾部残差。

## 结果与验收

- `status: "completed"` 且 `validation.success: true`；
- 求解日志出现正常结束标志，残差收敛到目标或达到设定终止条件；
- 所请求的场与后处理量出现在产物中。

向用户汇报物理设置、边界条件、收敛情况和关键观测量，不要复述内部调用顺序。

## 失败处理

- 常见失败是字典键值不兼容版本、边界条件与场文件不匹配、`controlDict` 结束条件设错、网格质量差导致发散；
- 读日志尾部定位具体报错后改字典重跑；
- 同一 `run_id` 只允许一次自动修复：`repair_solver_simulation`；仍失败把报错交给用户。

## 领域参考

按需读取，不要一次全读：

- 算例搭建：[case-setup](references/case-setup.md)、[case-recipes](references/case-recipes.md)；
- 网格：[mesh-and-blockmesh](references/mesh-and-blockmesh.md)；
- 物理与数值：[boundary-conditions](references/boundary-conditions.md)、[turbulence-setup](references/turbulence-setup.md)、[numerics-and-schemes](references/numerics-and-schemes.md)、[solver-selection](references/solver-selection.md)；
- 传热与多相：[heat-transfer](references/heat-transfer.md)、[conjugate-heat-transfer](references/conjugate-heat-transfer.md)、[multiphase-vof](references/multiphase-vof.md)；
- 结果与排错：[log-parsing-and-residuals](references/log-parsing-and-residuals.md)、[post-processing](references/post-processing.md)、[error-recovery](references/error-recovery.md)、[failure_patterns](references/failure_patterns.md)；
- 字段与字典对照：[field-and-dictionary-matrix](references/field-and-dictionary-matrix.md)、[function-objects](references/function-objects.md)。
