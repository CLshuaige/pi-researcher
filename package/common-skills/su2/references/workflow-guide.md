# Execution and time-budget checklist

The goal is one valid production run, not a long trial-and-error loop. Budget the
run before starting it and keep the final artifacts consistent.

## 1. Preflight (cheap, catches most failures)

1. Read the requirement and `RUNTIME.md`: solver binary, MPI availability,
   execution line, wall-time budget.
2. Confirm the mesh file name/format in the case root and list its markers.
3. Verify the planned free-stream/initial state against the requirement:
   Mach/Re/AoA, T/p/velocity, wall thermal condition, turbulence model,
   steady/unsteady.
4. Check the config for the output contract: `VOLUME_FILENAME= flow`,
   `PARAVIEW` in `OUTPUT_FILES`, `CONV_FILENAME= history`.
5. Validate the config without a long run: `SU2_CFD -d config.cfg` parses it and
   exits; a `ITER= 10` warm-up additionally exercises mesh reading, boundary
   matching and the first residuals.

## 2. Estimate the cost before production

- Cost scales with mesh size x iterations. Time a short run (`ITER= 10` or a few
  inner iterations for unsteady), then multiply by the planned iteration count.
- If the estimate exceeds the remaining budget, reduce work in this order:
  1. improve convergence (CFL strategy, multigrid, linear-solver accuracy);
  2. use MPI when `RUNTIME.md` says it is linked (synchronous, same command);
  3. reduce unnecessary output frequency;
  4. only if the requirement allows, reduce iterations/mesh.
- Never leave a case running detached in the background: the judged run must
  complete inside the agent session.
- **Hard budget: at most two solver invocations per case** (one short validation
  + one production run, or the production run alone). No warm-up/restart/CFL
  sweep unless the production run shows a real defect (nan/INF, divergence,
  `before convergence` with rising residuals, or a fixed config/BC error).

## 3. Validation step (cheap, at most one)

Prefer `SU2_CFD -d config.cfg` (parse only, exits in seconds). Only when the
startup state itself must be exercised, run one short validation (`ITER= 10`
steady, `TIME_ITER= 2-3` unsteady) and check:

- header prints the expected dimensions and solver class;
- the free-stream/initial state matches the requirement (Mach, Re, T, p,
  velocity, viscosity);
- every boundary marker was found and the boundary section shows the intended
  values;
- the first residuals are finite and decreasing (no `NaN`/`Inf`);
- the output directory gets the expected files.

Fix everything before the production run. Small warm-up cost, large avoided
loss.

## 4. Production run and verification

1. Run the full case synchronously with the execution line from `RUNTIME.md`
   (`SU2_CFD config.cfg > log.SU2_CFD 2>&1`, or the MPI form if MPI is linked).
2. Verify, in this order:
   - exit status and log tail: `Exit Success (SU2_CFD)`, no `before convergence`;
   - `history.csv` exists and its final `rms[Rho]` (or the judged residual) is
     <= -6;
   - `flow.vtu` (steady) or at least one `flow_*.vtu` (unsteady) exists;
   - integral outputs/physical behavior are sensible;
   - the config in the case root is the one that produced the run.
3. If verification fails, diagnose with `references/failure-patterns.md`,
   change one thing, clean stale outputs, and re-run at most once. Do not re-run
   blindly hoping for a different result, and do not re-run a passing case to
   chase a tighter residual.
4. If the solver prints no new log output for ~60 s, check once with
   `tail -n 5 log.SU2_CFD` and `ps -o pid,etime,cmd -C SU2_CFD`; if the process
   is stuck, stop and report the environment problem instead of retrying with
   longer timeouts.
5. Stop when the contract is met: no post-processing, no cosmetic re-runs, no
   renaming.

## 5. Long and unsteady runs

- For unsteady cases, choose `TIME_STEP` from the physics (e.g. resolve the
  shedding period with >= 20-50 steps/cycle), `MAX_TIME` to cover 3-5 periods,
  and `INNER_ITER` (5-20) so dual-time iterations converge each step. Confirm
  convergence per step from the log, not just the outer residual.
- If the run must be split, use `RESTART_SOL= YES` with
  `SOLUTION_FILENAME`/`RESTART_ITER`, keep the physical-time sequence and output
  numbering continuous, and chain the chunks synchronously.
- Never change CFL/model/BC between chunks of the same physical run.

## 6. Finish line

Before stopping:

- [ ] `config.cfg` is the exact config used for the judged run.
- [ ] `history.csv`, `log.SU2_CFD`, `flow*.vtu` are the same run's artifacts.
- [ ] Convergence gate satisfied (`rms[Rho] <= -6`) and log shows success.
- [ ] Output names follow the contract (`flow.vtu`/`flow_*.vtu`, not renamed).
- [ ] No stale files from an earlier failed attempt are presented as results.
