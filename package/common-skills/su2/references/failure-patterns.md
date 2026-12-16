# Failure patterns: symptom -> cause -> fix

Diagnose from bounded evidence only: the last lines of `history.csv`,
`tail -n 40 log.SU2_CFD`, and `ls` of the case root. Never open the whole log.
Configuration rules live in `references/config-format.md`,
`references/boundary-conditions.md` and `references/solver-selection.md`; this
file only maps symptoms to causes.

## 1. The run succeeds but the case is recorded as failed

### 1.1 `vol_solution.vtu` instead of `flow.vtu`
- **Symptom:** solver exits successfully, but the workspace contains
  `vol_solution.vtu` (or `vol_solution_00001.vtu`), and the benchmark reports
  `output_ok: false`.
- **Cause:** `VOLUME_FILENAME` was omitted. SU2's code default is
  `vol_solution`; the template's `flow` value is not a default.
- **Fix:** set `VOLUME_FILENAME= flow`, delete stale outputs, re-run. Do not
  just rename the file after the run - the re-run is cheap and keeps evidence.

### 1.2 `flow_*.vtu` missing for an unsteady case
- **Cause:** `TIME_DOMAIN= YES` but `OUTPUT_WRT_FREQ` too large / `MAX_TIME` too
  short, or `PARAVIEW` missing from `OUTPUT_FILES`.
- **Fix:** check `OUTPUT_FILES` contains `PARAVIEW`, and that at least one
  output time falls inside the simulated interval; align `OUTPUT_WRT_FREQ` with
  `OUTPUT_FILES` order.

### 1.3 `history.csv` missing
- **Cause:** output list lacks convergence output, or `CONV_FILENAME` changed,
  or the run aborted before the first write.
- **Fix:** keep the default `CONV_FILENAME= history`, ensure the run writes
  tabular output (`TABULAR_FORMAT= CSV`), and do not delete it.

## 2. Convergence-related

### 2.1 Final `rms[Rho]` > -6 though iterations finished
- **Symptom:** history ends with a residual plateau (e.g. -4.3, -5.6) and a
  large `ITER`; loads may look stable.
- **Cause (check in this order):**
  1. residual is physically limited: steady RANS reaches a limit cycle, or the
     case is unsteady and a steady run cannot converge - use
     `TIME_DOMAIN= YES` if the physics is transient;
  2. CFL too high/too low for the scheme - reduce CFL and let it settle, or
     enable `CFL_ADAPT`;
  3. the free-stream state contradicts the requirement (invented Re/T makes the
     flow harder or different, and no divergence appears because the solver
     remains bounded);
  4. boundary conditions mismatch (e.g. wrong inlet type, missing wall thermal
     condition, supersonic inflow treated as subsonic);
  5. too few iterations for the mesh - raise `ITER` / use multigrid before
     touching the gate.
- **Fix:** identify which of the above matches the evidence, change only that,
  and re-run. Never "fix" it by lowering `CONV_RESIDUAL_MINVAL` below -6 or by
  hard-coding a larger CFL without checking stability.

### 2.2 Residual keeps rising
- **Cause:** CFL too aggressive, wrong flux scheme for the regime, corrupted
  boundary condition, or a genuinely unsteady case.
- **Fix:** halve `CFL_NUMBER` (or start 1-5), switch `MUSCL_FLOW= NO` and a
  dissipative flux (JST) for the first hundreds of iterations, then switch back
  only if needed. If it still diverges, inspect boundary values in the header.

### 2.3 `before convergence` in the log
- **Symptom:** log ends with a message about stopping before convergence and
  the benchmark rejects it.
- **Cause:** iterations/budget ended while residuals were still falling, or the
  case was killed/restarted with a bad state.
- **Fix:** increase `ITER` or reduce cost (better numerics, MPI); for restarts
  verify `RESTART_SOL= YES` and a matching solution file.

### 2.4 Iterations exhausted but still falling
- **Cause:** budget too small for the mesh/CFL.
- **Fix:** improve convergence (CFL, multigrid, linear solver, MPI) or raise
  `ITER` within the time budget - not by changing the convergence gate.

### 2.5 Re-running a case that already satisfies the gate
- **Symptom:** the run already ended with `rms[Rho] <= -6` and `Exit Success`,
  but it is re-run with `CONV_RESIDUAL_MINVAL` tightened to -10/-12/-20, a
  different CFL, more iterations, or extra probes.
- **Cause:** "more iterations / tighter target = better" misconception. The
  benchmark gate is `-6`; tightening it does not improve the score, it only
  burns the time budget and risks changing the physics.
- **Fix:** stop as soon as the gate and success conditions hold. Do not edit the
  config after the judged run. Re-run only after a real defect (nan/INF,
  divergence, `before convergence` with rising residuals, a config/BC error or a
  missing output file).

### 2.6 Solver command prints nothing (apparent hang)
- **Symptom:** `SU2_CFD`/`mpirun` returns no output for minutes; repeated tool
  calls with longer timeouts all fail the same way.
- **Cause:** usually an environment/MPI/sandbox startup problem, sometimes a
  truly pathological case - not a config syntax error (those abort with text).
- **Fix:** after ~60 s of no new log output, check once with
  `tail -n 5 log.SU2_CFD` and `ps -o pid,etime,cmd -C SU2_CFD`; if it is stuck,
  stop, do not repeat the command, and report the environment problem in the
  final message. Never escalate to 150/300/600 s waits or an iteration/CFL
  sweep to "get around" a hang.

## 3. Solver/model configuration errors

### 3.1 `RANS` without a turbulence model
- **Symptom:** parse error or immediate abort (e.g. "turbulence model must be
  specified").
- **Cause:** `SOLVER= RANS` with `KIND_TURB_MODEL= NONE`, or a turbulence model
  set on `EULER`/`NAVIER_STOKES`.
- **Fix:** RANS/INC_RANS -> SA or SST; laminar viscous -> NONE on
  NAVIER_STOKES/INC_NAVIER_STOKES. See solver-selection.

### 3.2 Incompressible requirement solved with a compressible solver (or reverse)
- **Symptom:** converges but the judged fields are physically wrong (or it is
  very slow to converge at M << 0.3).
- **Cause:** wrong `SOLVER` family for the requirement.
- **Fix:** choose the family from the requirement's given quantities. Check the
  solver prints "incompressible" vs "compressible" in the header.

### 3.3 Unknown/invalid boundary key
- **Symptom:** parse error such as unknown `MARKER_WALL`, or a marker value that
  is ignored.
- **Cause:** keys from tutorials/older versions that do not exist in 8.5.
- **Fix:** use the current names: `MARKER_HEATFLUX`/`MARKER_ISOTHERMAL`/
  `MARKER_HEATTRANSFER` for walls, `MARKER_EULER` for slip, `MARKER_FAR` for
  far field, `MARKER_INLET`/`MARKER_OUTLET` for in/outflow. There is no
  `MARKER_WALL`; `MARKER_EULER` is not a no-slip wall.

### 3.4 Inlet/outlet parameter order or count wrong
- **Symptom:** runs but velocities/temperatures are absurd, or SU2 complains
  about the number of values.
- **Cause:** wrong signature for the chosen boundary/regime.
- **Fix:** match the table in boundary-conditions; e.g. compressible
  `MARKER_INLET= (marker, T_total, p_total, dx, dy, dz)`;
  `INLET_TYPE= MASS_FLOW` -> `(marker, rho, |V|, dir)`;
  incompressible velocity inlet -> `(marker, T, |V|, dir)` and the inlet must be
  listed in `INC_INLET_TYPE`. Direction is 3 components.

### 3.5 Incompressible case missing `INC_INLET_TYPE`/`INC_OUTLET_TYPE`
- **Symptom:** parse error or wrong behavior at the in/outflow.
- **Fix:** declare one type per inlet/outlet marker (list form), e.g.
  `INC_INLET_TYPE= VELOCITY_INLET` / `INC_OUTLET_TYPE= PRESSURE_OUTLET`.

### 3.6 Marker name mismatch
- **Symptom:** parse error/abort naming a marker that does not exist, or a
  boundary silently left without condition.
- **Fix:** list markers from the mesh (`grep -m 20 '^MARKER_TAG' mesh.su2` for
  SU2 meshes, or the parser's marker listing for CGNS) and use exactly those
  names. 2D meshes have no front/back markers - do not invent them.

### 3.7 "Config file is missing the CONV_NUM_METHOD_FLOW option"
- **Symptom:** abort in `InitializeNumerics` before any iteration, stating the
  option is missing.
- **Cause:** `CONV_NUM_METHOD_FLOW` omitted. The upstream template passes it
  explicitly and SU2 8.5 has no reliable hard default (seen for RANS and INC
  solvers).
- **Fix:** set it explicitly - `ROE`/`JST`/`HLLC`/`AUSM` for compressible,
  `FDS`/`JST` for incompressible - and add
  `CONV_NUM_METHOD_TURB= SCALAR_UPWIND` for RANS.

## 4. Physics/unit mistakes that "converge" but score badly

### 4.1 Invented Re, T, p or density
- **Symptom:** final NMSE is off by a scale factor (e.g. ~1.1 or millions);
  the solution looks qualitatively right.
- **Cause:** the requirement omits a quantity (or the runner copied a tutorial
  value) and the config uses a different Re/T than the reference.
- **Fix:** derive the state from the requirement (p = rho R T, a = sqrt(gamma R
  T), U = M a, Re = rho U L / mu); when a quantity is genuinely absent, use the
  documented default and note the assumption. If the requirement itself is
  incomplete relative to the reference (missing Re in the case text), even a
  correct derivation cannot match - report the mismatch, do not tune the rest
  to compensate.
- **Check:** the free-stream values printed in `log.SU2_CFD`/early history must
  match the requirement.

### 4.2 Wall thermal condition wrong
- **Symptom:** heat transfer/temperature fields wrong; drag may look plausible.
- **Fix:** adiabatic -> `MARKER_HEATFLUX= (wall, 0.0)`; fixed temperature ->
  `MARKER_ISOTHERMAL= (wall, T)`; specified flux -> `MARKER_HEATFLUX` with q;
  convective -> `MARKER_HEATTRANSFER`. Match the requirement's "adiabatic",
  "isothermal at X K", "heat flux q" exactly.

### 4.3 Turbulence inlet not specified / applied to the wrong marker
- **Symptom:** slow convergence or wrong boundary-layer/wake statistics.
- **Fix:** `MARKER_INLET_TURBULENT` applies only to real inlet markers: SA one
  value `(marker, NuFactor)`, SST two values `(marker, intensity, ratio)`.
  Far-field turbulence uses `FREESTREAM_TURBULENCEINTENSITY` and
  `FREESTREAM_TURB2LAMVISCRATIO` (exact spellings).

### 4.4 Wrong fluid model / gamma / R / cp / mu
- **Symptom:** temperatures or forces biased by a constant factor.
- **Fix:** air defaults: gamma 1.4, R 287.058, cp 1004.703, Sutherland mu.
  Custom gas -> `FLUID_MODEL= IDEAL_GAS` with the requirement's values.
  Constant-viscosity incompressible -> `VISCOSITY_MODEL= CONSTANT_VISCOSITY`,
  `MU_CONSTANT`.

## 5. Numerics/format misc

### 5.1 "MUSCL required / limiter must be enabled"
- **Wrong belief** - a 1st-order run (`MUSCL_FLOW= NO`) is valid; `MUSCL_FLOW`
  is only needed for 2nd-order upwind. Do not switch schemes solely because a
  note says so; choose based on stability/accuracy needs.

### 5.2 Unknown key in template / older-version key
- **Symptom:** parse error naming a key.
- **Cause:** keys from older SU2 (e.g. `KIND_INIT_OPTION`, `DENSITY_CONSTANT`,
  `FREESTREAM_TURBULENTINTENSITY`, `FREESTREAM_NU_FACTOR`, `KOMEGA_SST`).
- **Fix:** current names: `INIT_OPTION= REYNOLDS|TD_CONDITIONS`,
  `INC_DENSITY_INIT`, `FREESTREAM_TURBULENCEINTENSITY`,
  `FREESTREAM_TURB2LAMVISCRATIO`, `KIND_TURB_MODEL= NONE|SA|SST`. Compare
  against `references/config-format.md`; do not mix versions.

### 5.3 Unsteady case behaves like steady
- **Symptom:** no `flow_*.vtu`, periodic forces absent, residual plateaus.
- **Cause:** `TIME_DOMAIN` not set, missing `TIME_MARCHING`, `MAX_TIME` too
  short, `TIME_STEP` too large, or `INNER_ITER` too small to dual-time converge.
- **Fix:** add the unsteady block, check the solver header says
  "dual time stepping", ensure `MAX_TIME/TIME_STEP` spans multiple periods and
  `OUTPUT_WRT_FREQ` is small enough.

### 5.4 Config file problems
- **Symptom:** "error parsing config", unknown string, or a value silently
  ignored.
- **Cause:** wrong syntax (missing parentheses/quotes, list where scalar
  expected), `%` comments inside a value, or a marker list that doesn't match
  the mesh.
- **Fix:** validate with `SU2_CFD -d config.cfg` (parses and exits); use one
  option per line, parentheses for lists, quotes for paths with spaces.

### 5.5 Timeout / too slow
- **Symptom:** run killed at the budget.
- **Fix:** estimate cost before the production run, time one short `ITER=10`
  validation (once - not a sweep), reduce mesh/iterations only if the
  requirement allows, use MPI (synchronous
  `mpirun -np N SU2_CFD ... > log.SU2_CFD 2>&1`), and avoid unnecessary output
  frequency. Do not spend the budget on warm-up/restart/CFL experiments.

## 6. Triage tree (do in order)

1. Did the config parse? (`SU2_CFD -d config.cfg`)
2. Did the run exit successfully? (`tail -n 40 log.SU2_CFD`, look for
   `Exit Success (SU2_CFD)`, absence of `before convergence`)
3. Are the required outputs present with the contract names?
   (`ls flow*.vtu history.csv`)
4. Does the final `rms[Rho]` satisfy <= -6? If not, use section 2.
5. Are the integral quantities physically sensible (CD/CL, mass balance,
   temperature)? If not, section 4.
6. Is the final config the one that produced the outputs? (no edits after the
   judged run)
