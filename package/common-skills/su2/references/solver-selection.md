# Solver and model selection (SU2 8.5)

Choose the physics first, then write boundary conditions and numerics that match
it. The requirement text is authoritative; do not silently substitute tutorial
defaults.

## 1. Choose `SOLVER`

| Physics | `SOLVER` |
| --- | --- |
| Compressible, inviscid | `EULER` |
| Compressible, viscous, laminar | `NAVIER_STOKES` with `KIND_TURB_MODEL= NONE` |
| Compressible, viscous, turbulent | `RANS` with `KIND_TURB_MODEL= SA` or `SST` |
| Incompressible, inviscid | `INC_EULER` |
| Incompressible, viscous, laminar | `INC_NAVIER_STOKES` with `NONE` |
| Incompressible, viscous, turbulent | `INC_RANS` with `SA` or `SST` |

- "Incompressible" means the requirement describes the flow by velocity/pressure
  or density treated as constant (low Mach number liquid/gas flow, buoyancy,
  cylinder wake). Do not use a compressible solver for this.
- "Compressible" means Mach number and thermodynamic state are given or implied
  (airfoils, nozzles, supersonic wedges). Do not use an incompressible solver.
- Turbulence is a property of the viscous model: `RANS`/`INC_RANS` require
  `SA` or `SST`; `NAVIER_STOKES`/`INC_NAVIER_STOKES` require `NONE`.
- Transient physics (vortex shedding, pitching/rotating, start-up transients)
  normally still uses the same `SOLVER` with `TIME_DOMAIN= YES`; a steady
  solver with a fixed iteration count is not a transient simulation.

## 2. Turbulence model (`KIND_TURB_MODEL`)

Only three values exist in SU2 8.5: `NONE`, `SA`, `SST`.

| Model | When to use | Key parameters |
| --- | --- | --- |
| `SA` | Attached/lightly separated boundary layers, cheapest one-equation model, flat plates, airfoils, wedges | `FREESTREAM_TURB2LAMVISCRATIO` (default 10); inlet `MARKER_INLET_TURBULENT= (marker, NuFactor)` |
| `SST` | Separated flows, adverse pressure gradients, bluff bodies, more robust for complex wakes | `FREESTREAM_TURBULENCEINTENSITY` (default 0.05) and `FREESTREAM_TURB2LAMVISCRATIO`; inlet `MARKER_INLET_TURBULENT= (marker, intensity, ratio)` |

Do not invent `KOMEGA_SST`, `KOMEGA`, `SA_NEG`, `SA_DES` or `LM` as
`KIND_TURB_MODEL` values. `SA_NEG` does not exist in 8.5 (negative-SA is an
option: `SA_OPTIONS= NEGATIVE`). `KIND_TRANS_MODEL` and LES/DES are separate
features and are not needed for the basic cases.

## 3. Compressible free-stream state and consistency

Typical block (template defaults shown where the requirement is silent):

```
MACH_NUMBER= 0.2
AOA= 0.0
SIDESLIP_ANGLE= 0.0
INIT_OPTION= REYNOLDS
FREESTREAM_OPTION= TEMPERATURE_FS
FREESTREAM_PRESSURE= 101325.0
FREESTREAM_TEMPERATURE= 288.15
REYNOLDS_NUMBER= 5.0E6
REYNOLDS_LENGTH= 1.0
FREESTREAM_TURBULENCEINTENSITY= 0.05
FREESTREAM_TURB2LAMVISCRATIO= 10.0
GAMMA_VALUE= 1.4
GAS_CONSTANT= 287.058
```

- With `INIT_OPTION= REYNOLDS` and `FREESTREAM_OPTION= TEMPERATURE_FS`, SU2
  derives density/viscosity/velocity from Mach, Re, reference length and the
  free-stream thermodynamic state. Supply all the quantities the requirement
  gives and let SU2 compute the rest - do not hand-compute a density that
  contradicts the given (T, p, Re).
- Internal consistency that must hold:
  - `p = rho * R * T`, `a = sqrt(gamma * R * T)`, `U = M * a`,
  - `Re = rho * U * L / mu`, where `mu` from `VISCOSITY_MODEL` (Sutherland at
    free-stream temperature),
  - if the requirement gives Re and T but not p, use the documented default
    `FREESTREAM_PRESSURE= 101325` (SI) and keep it fixed,
  - if it gives p and T but not Re, derive Re from the same relations and state
    the assumption in the config comments,
  - never invent unrelated values (a different Re or T changes the answer
    completely - the judged fields depend on it).
- After starting the run, check the header/free-stream lines of `log.SU2_CFD`
  and the first `history.csv` columns: the printed `Mach`, `Re`, temperature,
  pressure, density, velocity, and viscosity must match the requirement. If the
  solver prints a different Re or T, the config is wrong even if it runs.
- `RESTART_SOL= NO` for a fresh run; use `YES` with `SOLUTION_FILENAME` only for
  chunked/restarted runs.

## 4. Incompressible state and energy equation

Typical block for a forced-convection or cylinder case:

```
INC_NONDIM= DIMENSIONAL
INC_DENSITY_MODEL= CONSTANT
INC_DENSITY_INIT= 1.2886
INC_VELOCITY_INIT= ( 1.0, 0.0, 0.0 )
INC_ENERGY_EQUATION= NO
INC_TEMPERATURE_INIT= 288.15
```

- `INC_NONDIM= DIMENSIONAL` keeps SI units so velocities, temperatures and
  pressures in the config are physical values. With `INITIAL_VALUES` (default)
  the solver nondimensionalizes by the initial values; only use that when the
  requirement is itself given in reference units.
- `INC_DENSITY_MODEL= CONSTANT` for uniform-density flows; use `VARIABLE` with
  `FLUID_MODEL= INC_IDEAL_GAS`, `SPECIFIC_HEAT_CP`, `MOLECULAR_WEIGHT` and
  `INC_ENERGY_EQUATION= YES` when buoyancy/heat transfer is part of the physics
  (natural convection). `BODY_FORCE= YES` plus `BODY_FORCE_VECTOR= (0, -9.81, 0)`
  for gravity.
- For a natural-convection case driven by a temperature difference, the
  requirement's Rayleigh number is usually satisfied by setting density and
  viscosity consistently; derive them from the stated fluid properties rather
  than copying a tutorial value.
- `VISCOSITY_MODEL= CONSTANT_VISCOSITY` with `MU_CONSTANT` is typical for
  incompressible cases where the requirement gives a kinematic/dynamic
  viscosity or Re with constant properties. Use `SUTHERLAND` only when a
  temperature-dependent gas viscosity is required.

## 5. Fluid and transport-property models

| Need | Config |
| --- | --- |
| Air with default cp/gamma (compressible) | `FLUID_MODEL= STANDARD_AIR` (default) |
| Custom gamma/R (compressible) | `FLUID_MODEL= IDEAL_GAS`, `GAMMA_VALUE`, `GAS_CONSTANT` |
| Incompressible energy transport | `FLUID_MODEL= INC_IDEAL_GAS`, `SPECIFIC_HEAT_CP`, `MOLECULAR_WEIGHT` |
| Constant density | `FLUID_MODEL= CONSTANT_DENSITY`, `INC_DENSITY_INIT` |
| Temperature-dependent gas viscosity | `VISCOSITY_MODEL= SUTHERLAND` + `MU_REF`, `MU_T_REF`, `SUTHERLAND_CONSTANT` |
| Constant viscosity | `VISCOSITY_MODEL= CONSTANT_VISCOSITY` + `MU_CONSTANT` |
| Heat conduction | `CONDUCTIVITY_MODEL= CONSTANT_PRANDTL` (default) or `CONSTANT_CONDUCTIVITY` + `THERMAL_CONDUCTIVITY_CONSTANT` |

Defaults for air: `MU_REF= 1.716E-5`, `MU_T_REF= 273.15`,
`SUTHERLAND_CONSTANT= 110.4`, `PRANDTL_LAM= 0.72`,
`PRANDTL_TURB= 0.90`, `SPECIFIC_HEAT_CP= 1004.703`, `GAS_CONSTANT= 287.058`.

## 6. Steady versus unsteady

- Steady: `TIME_DOMAIN= NO` (default), `ITER` iterations, `CONV_FIELD`,
  `CONV_RESIDUAL_MINVAL`. Use for flows the requirement calls steady.
- Unsteady (periodic wake, prescribed motion, time-accurate transient):
  `TIME_DOMAIN= YES` plus one of
  `TIME_MARCHING= DUAL_TIME_STEPPING-2ND_ORDER` (preferred),
  `DUAL_TIME_STEPPING-1ST_ORDER`, `TIME_STEPPING`, `HARMONIC_BALANCE`;
  `TIME_STEP` in seconds and `MAX_TIME` in seconds (or `TIME_ITER` as the number
  of physical steps), with `INNER_ITER` dual-time iterations per step.
  `OUTPUT_WRT_FREQ` then writes `flow_00000.vtu`, `flow_00001.vtu`, ...
  (five-digit physical-time suffix) - this is what `flow_*.vtu` means.
- In unsteady mode residuals are judged per physical step (inner convergence)
  and by a periodic/statistically stationary signal over the last cycles. A
  residual that stays flat at a small value with a periodic CD history is
  normal; a residual that keeps growing means the time step or inner CFL is
  wrong.
- `MAX_TIME`/`TIME_STEP` should cover enough periods to reach a periodic state
  (e.g. at least 3-5 shedding cycles) within the run budget; start the output
  frequency early enough to capture the signal.

## 7. Numerical scheme by regime

| Regime | `CONV_NUM_METHOD_FLOW` | Notes |
| --- | --- | --- |
| Subsonic/transonic external | `ROE` or `JST` | 2nd order with `MUSCL_FLOW= YES` + `SLOPE_LIMITER_FLOW= VENKATAKRISHNAN` for shocks |
| Supersonic/hypersonic | `ROE`, `HLLC`, `AUSM` | MUSCL + limiter; `JST` is less robust across strong shocks |
| Incompressible | `FDS` (`JST` also works) | Set `CONV_NUM_METHOD_FLOW` explicitly for `INC_*` solvers; MUSCL optional |
| Strongly separated/bluff body | `ROE` + SST | lower CFL, 1st order start if unstable |

- `MUSCL_FLOW= YES` is required for a second-order upwind scheme but is **not**
  mandatory: first-order upwind is more dissipative yet stable and valid when
  the requirement does not demand high-order accuracy. A limiter is a
  precision/stability choice, not a required entry.
- `CONV_NUM_METHOD_FLOW` must be written explicitly for every solver (the
  template shows values but has no reliable hard default); RANS also needs
  `CONV_NUM_METHOD_TURB= SCALAR_UPWIND`. A missing key aborts before solving.
- Defaults: `NUM_METHOD_GRAD= GREEN_GAUSS`, `JST_SENSOR_COEFF= (0.5, 0.02)`,
  `TIME_DISCRE_FLOW= EULER_IMPLICIT`, `LINEAR_SOLVER= FGMRES`,
  `LINEAR_SOLVER_PREC= ILU`, `LINEAR_SOLVER_ERROR= 1E-6`,
  `LINEAR_SOLVER_ITER= 5`, `MGLEVEL= 0`.
- For large meshes `MGLEVEL= 3` with `MGCYCLE= W_CYCLE` can accelerate
  convergence; verify a short run first. For tougher flows, reducing the
  linear-solver tolerance or increasing `LINEAR_SOLVER_ITER` can help.

## 8. CFL strategy (no universal number)

`CFL_NUMBER` is a numerical knob, not a physical constant. Start moderate and
adapt:

- Steady compressible: start 10-50; RANS often tolerates 100+ but 10-50 is a
  safer first run; transonic/supersonic with strong shocks: start 1-10.
- `CFL_ADAPT= YES` with
  `CFL_ADAPT_PARAM= (factor-down, factor-up, CFL-min, CFL-max, linear-tol, start-iter)`,
  e.g. `(0.1, 2.0, 10.0, 100.0, 0.001, 0)` for stiff cases; this ramps CFL as
  residuals drop and backs off when they stall.
- If residuals rise or the case diverges: halve CFL, switch `MUSCL_FLOW= NO`
  for the first few hundred iterations, or move to a more dissipative flux
  (`JST`), then tighten again. If residuals plateau while loads are stable, do
  not just raise CFL blindly - inspect the physics (limit cycle, boundary
  condition mismatch, turbulence model).
- If iterations are exhausted while residuals are still falling: increase
  `ITER`, improve convergence with multigrid/linear solver, or use MPI, rather
  than lowering `CONV_RESIDUAL_MINVAL` below the required floor.
- Explicit `RUNGE-KUTTA_EXPLICIT` needs a much smaller CFL than implicit
  `EULER_IMPLICIT`; keep implicit unless the requirement is explicit.

## 9. Reference values and coefficients

`REF_LENGTH` and `REF_AREA` only affect force/moment coefficients, not the
solution. Set them to the requirement's reference chord/length and area (for a
2D airfoil typically chord and chord x unit depth if the requirement defines
Cd/Cl that way); otherwise leave the template defaults. `REF_ORIGIN_MOMENT_X`
only affects moment coefficients. Do not change reference values to force a
coefficient to match a target.

## 10. Parallelism and run budget

- Check `RUNTIME.md`: if MPI is linked, `mpirun -np N SU2_CFD config.cfg > log.SU2_CFD 2>&1`
  runs synchronously and is acceptable; choose N from the available cores and
  keep the same physics. Do not hardcode a machine-specific rank count as a
  physics requirement.
- Estimate the cost before the production run: mesh size x iterations. A short
  `ITER= 10` timing run plus the runtime budget tells you whether to reduce
  iterations, rely on multigrid, or parallelize.
- For long unsteady runs, `TIME_ITER`/`MAX_TIME` may be split across restarted
  runs (`RESTART_SOL= YES`, `SOLUTION_FILENAME`, `RESTART_ITER`); keep the
  physical-time sequence and output numbering consistent.
