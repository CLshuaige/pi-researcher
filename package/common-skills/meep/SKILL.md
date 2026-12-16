---
name: meep
description: 用 Meep 做 FDTD 电磁仿真：按案例编号提交到平台求解服务，运行预置光学/电磁算例，产出透射反射谱、共振频率与场结果，并与冻结参考数据比对评分。适用于薄膜、超表面与微腔等电磁响应分析。
---

# Meep 电磁 FDTD 仿真

用 **Meep** 求解 Maxwell 方程：从服务端预置算例中选一个案例编号提交，取回光谱、共振特性与场结果。

**本平台只支持服务端预置案例**：不能自己写 `case.py` 本地跑，也不要拼 Shell 或 `curl`。执行、轮询与取结果都由后台求解工具完成。

## 何时使用

- 薄膜/多层介质的透射、反射谱；
- 共振腔的频率与品质因子、模式分布；
- 周期结构与 PML 边界下的散射、吸收特性。

不适用：结构强度、流体、燃烧。

## 可用案例

先调用 `list_simulation_solvers`，从 Meep 项的 `benchmark_cases` 取当前可用编号，例如：

- `Basic/FresnelTransmission/1`：单界面菲涅耳透射；
- `Basic/ThinFilmEtalon/1`：薄膜法布里–珀罗标准具；
- `Basic/LossyHalfSpace/1`：有损半空间反射；
- `Intermediate/FilmReflectance`、`Intermediate/DiskWhisperingGallery`。

只用列表里真实存在的编号，不要臆造案例路径。

## 执行流程

1. **确认案例编号**：用户描述的场景若对应某个预置案例，直接用该编号；对应不上时说明当前仅支持上述案例，请用户从列表中选，不要假装能跑任意几何。
2. **准备输入**：调用 `prepare_solver_simulation`，`solver: "meep"`，`requirement` 写清光学场景与关注的观测量，`files: []`（预置案例不需要输入文件），`options: { "meep_case": "<编号>" }`。返回 `ready: true` 表示案例可运行。
3. **启动**：调用 `start_solver_simulation`，传回同样的 `solver`、`requirement`、`files: []`、`options`，拿到 `run_id`。
4. **轮询**：`get_solver_simulation_status` 查到 `completed` / `failed` / `stopped`；Meep 单案例通常十几秒到几分钟，不要频繁打断。
5. **取结果**：`get_solver_simulation_result` 取摘要（含 `summary.mean_transmission`、`summary.benchmark` 分数与校验分项）；`list_solver_artifacts` 看 `spectrum.csv`、`results.h5`、`run.log` 等；`read_solver_artifact` 读 `spectrum.csv` 前几行与 `run.log` 尾部。

## 结果与验收

- `status: "completed"` 且 `validation.success: true`；
- `summary.benchmark.status` 为 `ok`，`numerical_score` 接近 1.0 表示与冻结参考一致；
- 产物包含 `spectrum.csv` 与 `results.h5`。

向用户汇报案例、关键数值（如平均透射率）、与参考的偏差和是否通过校验，不要复述内部调用顺序。

## 失败处理

- 失败先读 `run.log` 尾部定位原因（环境缺 `meep`/`h5py`、案例路径不存在、数值不稳定）；
- 同一案例可重新提交一次；`repair_solver_simulation` 只允许一次自动修复，仍失败把日志错误交给用户；
- 服务返回 `available: false` 时说明后端 Meep 环境未就绪，不要继续尝试提交。

## 领域参考

按需读取：

- [单位与约定](references/units-conventions.md)、[通量归一化](references/flux-normalization.md)：`spectrum.csv` 的物理含义；
- [材料](references/materials.md)：介质参数与色散模型；
- [周期与 PML](references/periodic-pml.md)：边界设置；
- [共振](references/resonances.md)：频率与 Q 值提取；
- [工作流指南](references/workflow-guide.md)、[失败模式](references/failure-patterns.md)。
