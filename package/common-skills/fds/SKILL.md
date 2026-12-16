---
name: fds
description: 用 NIST FDS 做火灾动力学模拟：按自然语言需求生成 case.fds，提交到平台求解服务运行，产出热释放速率、测点时间序列与烟气结果。适用于火灾场景、烟气输运、喷淋与通风排烟分析。
---

# FDS 火灾动力学模拟

用 **NIST FDS**（Fire Dynamics Simulator，LES 火灾/烟气求解器）完成一次火灾模拟：按需求生成一个 `case.fds` 输入文件，交给平台求解服务运行，取回随时间变化的结果。

求解器安装在服务端，**不要在本机执行 `fds` 命令，也不要自己拼 Shell 或 `curl`**。执行、轮询和取结果都由后台求解工具完成。

## 何时使用

- 火灾热释放速率（HRR）、烟气温度与能见度、CO/CO₂ 浓度随时间变化；
- 房间、隧道、中庭等空间内的烟气蔓延与排烟效果；
- 喷淋、机械排烟、开口通风等工况对比。

不适用：纯 CFD 不可压缩流动、结构强度、电磁场。

## 执行流程

1. **先收集硬性参数**：空间尺寸、开口位置与尺寸、火源位置/面积/热释放速率、模拟时长 `T_END`、需要输出的观测量（DEVC 的 ID、QUANTITY、坐标）与采样间隔。用户没给且会改变结论时，用 `ask_user` 一次问清 2–4 个关键项，其余按合理默认值处理并在结果中说明。
2. **准备输入**：调用 `prepare_solver_simulation`，`solver: "fds"`，`requirement` 写清上面的物理与观测量。返回 `ready: true` 后取回 `files`（`case.fds`）。若 `ready: false`，按 `missing_information` 补信息或询问用户。
3. **启动**：调用 `start_solver_simulation`，把上一步的 `solver`、`requirement`、`files`、`options` 原样传回，拿到 `run_id`。
4. **轮询**：用 `get_solver_simulation_status` 按 `run_id` 查询，直到 `completed` / `failed` / `stopped`。不要在两次轮询之间做无关工作，也不要并行提交同一算例。
5. **取结果**：`get_solver_simulation_result` 拿状态、校验结果和数值摘要；`list_solver_artifacts` 看产物清单；需要细节时用 `read_solver_artifact` 读取 `case_hrr.csv`、`case_devc.csv`、`case.out` 等文本产物。读取 CSV 先看表头和前几行，不要整份灌入上下文。

## 结果与验收

一次成功的算例应满足：

- `status: "completed"` 且 `validation.success: true`；
- 产物包含 `case.out`、`case_hrr.csv`、`case_devc.csv`；
- 需求里点名的 DEVC 设备都出现在结果中，时间列覆盖到接近 `T_END`（通常 ≥95%）。

用户只关心"算得对不对、结论是什么"。向用户汇报时讲清了什么条件、跑出什么数、是否通过校验，不要复述内部工具调用顺序。

## 失败处理

- `failed`：先读日志（`read_solver_artifact` 取 `case.out` / `err`）定位是 namelist 语法、网格/CFL、还是 `T_END` 设置问题，再改需求重跑；
- 同一个 `run_id` 只允许一次自动修复重试：`repair_solver_simulation`，仍失败就把日志里的具体错误交给用户，不要反复重试；
- `stopped`：说明是用户中止，不要当作失败结论。

## 领域参考

按需读取，不要一次全读：

- [输入 namelist](references/input-namelists.md)：`&HEAD`/`&MESH`/`&REAC`/`&SURF`/`&DEVC`/`&TIME` 的字段与常见写法；
- [网格与 CFL](references/meshing-and-cfl.md)：网格尺寸、`D*/dx` 取值与稳定性；
- [输出文件](references/output-files.md)：各类 CSV/文本产物的列含义；
- [失败模式](references/failure-patterns.md)：常见报错与对应修法。
