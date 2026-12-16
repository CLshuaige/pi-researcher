# config.cfg format (SU2 8.5)

`config.cfg` is a flat key/value file. Keys are case-sensitive enough to match
the template exactly; string values that contain spaces use quotes
(`MESH_FILENAME= "my case.su2"`). Lists use parentheses:
`( value1, value2, ... )`. Comments start with `%`. One option per line.

This page is a **curated, validated reference**, not a substitute for the
case requirement. Values marked *(default)* may be omitted; the ones used in
the skeletons below are known-good for SU2 8.5.0.

## 1. Mesh

```
MESH_FILENAME= mesh.su2
MESH_FORMAT= SU2
```

`MESH_FORMAT` is `SU2` for `*.su2` and `CGNS` for `*.cgns` (or `*.cgns` files
with the `MESH_FORMAT= CGNS` line). The mesh is given by the case; never
generate or download a mesh. The file must be the one the requirement names.

## 2. Problem definition

```
SOLVER= RANS
KIND_TURB_MODEL= SST
```

`SOLVER` and turbulence selection are described in
`references/solver-selection.md`. For compressible flows the template default is
`SOLVER= EULER`; for incompressible flows choose `INC_EULER`,
`INC_NAVIER_STOKES` or `INC_RANS`. `MATH_PROBLEM= DIRECT` *(default)* for a
forward simulation; restart uses `RESTART_SOL`.

## 3. Compressible free stream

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
FREESTREAM_VELOCITY= ( 0.0, 0.0, 0.0 )
```

- `INIT_OPTION= REYNOLDS` *(default)* derives density/viscosity/velocity from
  Re, Mach, L and the free-stream T/p; `INIT_OPTION= TD_CONDITIONS` uses
  thermodynamic conditions directly.
- `FREESTREAM_OPTION= TEMPERATURE_FS` *(default)* or `PRESSURE_FS`; with
  `TEMPERATURE_FS` you specify pressure + temperature, with `PRESSURE_FS`
  pressure + density. Do not mix the two conventions.
- `MACH_NUMBER`/`REYNOLDS_NUMBER`/`FREESTREAM_TEMPERATURE` must be exactly the
  requirement's values; if the requirement omits one, use the documented
  default only after checking it is physically plausible and state the
  assumption in a config comment.
- `AOA` (angle of attack) and `SIDESLIP_ANGLE` are in degrees.
- `GAMMA_VALUE= 1.4` *(default)*, `GAS_CONSTANT= 287.058` *(default)*.

## 4. Incompressible initialization and energy equation

```
INC_NONDIM= DIMENSIONAL
INC_DENSITY_MODEL= CONSTANT
INC_DENSITY_INIT= 1.2886
INC_VELOCITY_INIT= ( 1.0, 0.0, 0.0 )
INC_ENERGY_EQUATION= NO
INC_TEMPERATURE_INIT= 288.15
INC_INTERNAL_ENERGY_INIT= 2.5E5
```

- `INC_NONDIM` *(default `INITIAL_VALUES`)*: `DIMENSIONAL` keeps SI inputs;
  `INITIAL_VALUES` nondimensionalizes by the initialization values; use
  `DIMENSIONAL` when the config values are physical.
- `INC_DENSITY_MODEL= CONSTANT` *(default)*, `BOUSSINESQ`, `VARIABLE` (with
  `FLUID_MODEL= INC_IDEAL_GAS` for buoyancy), or `FLAMELET`.
- `INC_DENSITY_INIT` is the initial density **in kg/m3**. There is **no
  `DENSITY_CONSTANT` key** in SU2 8.5 - a common wrong key from older notes.
- `INC_ENERGY_EQUATION= NO` *(default)*; set `YES` with
  `INC_TEMPERATURE_INIT`/`INC_INTERNAL_ENERGY_INIT` when heat transfer or
  natural convection is required.
- `BODY_FORCE= NO` *(default)*; for gravity/buoyancy:
  `BODY_FORCE= YES`, `BODY_FORCE_VECTOR= ( 0.0, -9.81, 0.0 )`.
- `VISCOSITY_MODEL= CONSTANT_VISCOSITY`, `MU_CONSTANT= ...` for incompressible
  cases with constant properties.

## 5. Fluid and transport properties

```
FLUID_MODEL= STANDARD_AIR          % IDEAL_GAS / INC_IDEAL_GAS / CONSTANT_DENSITY
GAMMA_VALUE= 1.4
GAS_CONSTANT= 287.058
SPECIFIC_HEAT_CP= 1004.703        % air, J/kg/K
MOLECULAR_WEIGHT= 28.96           % kg/kmol, incompressible ideal gas
THERMODYNAMIC_PRESSURE= 101325.0  % operating pressure, incompressible
VISCOSITY_MODEL= SUTHERLAND       % or CONSTANT_VISCOSITY
MU_REF= 1.716E-5                  % Sutherland reference viscosity
MU_T_REF= 273.15                  % Sutherland reference temperature
SUTHERLAND_CONSTANT= 110.4
MU_CONSTANT= 1.716E-5             % only for CONSTANT_VISCOSITY
CONDUCTIVITY_MODEL= CONSTANT_PRANDTL   % or CONSTANT_CONDUCTIVITY
THERMAL_CONDUCTIVITY_CONSTANT= 0.0257  % only for CONSTANT_CONDUCTIVITY
PRANDTL_LAM= 0.72
PRANDTL_TURB= 0.90
```

Use `STANDARD_AIR` for air without custom properties, `IDEAL_GAS` when the
requirement gives a custom `GAMMA_VALUE`/`GAS_CONSTANT`, and `INC_IDEAL_GAS`
with `SPECIFIC_HEAT_CP`/`MOLECULAR_WEIGHT` for incompressible buoyant gas.
`SUTHERLAND` is the default compressible air viscosity; `CONSTANT_VISCOSITY`
is typical for incompressible cases with a given mu/nu.

## 6. Turbulence keys

```
KIND_TURB_MODEL= SA               % only NONE, SA, SST
SA_OPTIONS= NONE                  % CAUCHY_LOITSYANSKII, NEGATIVE, COMPRESSIBILITY, ROTATION-...
FREESTREAM_TURB2LAMVISCRATIO= 10.0
FREESTREAM_TURBULENCEINTENSITY= 0.05
MARKER_INLET_TURBULENT= ( inlet, 0.05, 10.0 )   % SST: (marker, intensity, ratio)
% MARKER_INLET_TURBULENT= ( inlet, 10.0 )       % SA: (marker, NuFactor)
CONV_NUM_METHOD_TURB= SCALAR_UPWIND
MUSCL_TURB= NO
```

There is no `KOMEGA_SST`; `SA_NEG` is not a `KIND_TURB_MODEL` value. See
`references/boundary-conditions.md` for which inlet markers need
`MARKER_INLET_TURBULENT`.

## 7. Numerical methods

```
NUM_METHOD_GRAD= GREEN_GAUSS                % or WEIGHTED_LEAST_SQUARES
CFL_NUMBER= 10.0                            % start moderate, adapt as needed
CFL_ADAPT= NO                               % YES with CFL_ADAPT_PARAM for stiff cases
CFL_ADAPT_PARAM= ( 0.1, 2.0, 10.0, 100.0, 0.001, 0 )
MUSCL_FLOW= YES                             % second order; not mandatory
SLOPE_LIMITER_FLOW= VENKATAKRISHNAN         % or NONE, VAN_ALBADA_EDGE
VENKAT_LIMITER_COEFF= 0.05
JST_SENSOR_COEFF= ( 0.5, 0.02 )
CONV_NUM_METHOD_FLOW= ROE                   % or JST, HLLC, AUSM, FDS (incompressible)
TIME_DISCRE_FLOW= EULER_IMPLICIT
LINEAR_SOLVER= FGMRES
LINEAR_SOLVER_PREC= ILU
LINEAR_SOLVER_ERROR= 1E-6
LINEAR_SOLVER_ITER= 5
MGLEVEL= 0                                  % 3 + W_CYCLE for larger meshes
MGCYCLE= V_CYCLE
```

- 1st-order upwind (`MUSCL_FLOW= NO`) is valid and more dissipative; use it to
  stabilize a hard case. A limiter is a precision/stability choice, not a
  required entry. `MUSCL_FLOW= YES` is needed for 2nd-order upwind.
- `CONV_NUM_METHOD_FLOW` must be set explicitly (compressible: `ROE`, `JST`,
  `HLLC`, `AUSM`; incompressible: `FDS` or `JST`) even though the upstream
  template shows `ROE` - the template passes the value explicitly and 8.5 has
  no reliable hard default. A config without it aborts with "Config file is
  missing the CONV_NUM_METHOD_FLOW option" (observed for RANS and INC solvers).
  For RANS also set `CONV_NUM_METHOD_TURB= SCALAR_UPWIND`.
- `JST` is dissipative but robust for transonic flows; `FDS`/`JST` are the
  incompressible choices, `ROE`/`AUSM`/`HLLC` the usual compressible ones.
- See `references/solver-selection.md` for CFL and multigrid strategy.

## 8. Iteration and convergence controls

Steady:

```
ITER= 1000
CONV_FIELD= RMS_DENSITY          % compressible; RMS_PRESSURE / RMS_ENTHALPY etc. for others
CONV_RESIDUAL_MINVAL= -6         % benchmark gate; -8 is fine if template-derived
CONV_STARTITER= 10
```

Unsteady:

```
TIME_DOMAIN= YES
TIME_MARCHING= DUAL_TIME_STEPPING-2ND_ORDER
TIME_STEP= 0.01
MAX_TIME= 25.0
INNER_ITER= 10
TIME_ITER= 2500
```

`CONV_FIELD` chooses the monitored quantity; its final `rms[...]` value in
`history.csv` is what the benchmark gate reads (`rms[Rho]`). Set
`CONV_RESIDUAL_MINVAL= -6`; a template-derived `-8` is acceptable. Never
tighten the target to `-10`, `-12` or `-20` "for safety": the gate is `-6`,
tighter targets only add iterations, and a case that already satisfies the
gate must not be re-run. A re-run is justified only by a real defect (nan/INF,
divergence, `before convergence` with rising residuals, or a fixed config/BC
error) - see the stop rules in `SKILL.md`.
`OUTPUT_WRT_FREQ` for unsteady controls how often `flow_*.vtu` files and
surface outputs are written (one value per `OUTPUT_FILES` entry).

## 9. Output contract

```
OUTPUT_FILES= ( RESTART, PARAVIEW )
VOLUME_FILENAME= flow
CONV_FILENAME= history
RESTART_FILENAME= restart_flow
SURFACE_FILENAME= surface_flow
OUTPUT_WRT_FREQ= 1000
VOLUME_OUTPUT= ( COORDINATES, SOLUTION, PRIMITIVE )
```

- `VOLUME_FILENAME= flow` is **mandatory**: the code default is
  `vol_solution`, and the benchmark only accepts `flow.vtu` / `flow_*.vtu`.
- Allowed output formats include `PARAVIEW`, `PARAVIEW_LEGACY`, `TECPLOT`,
  `CSV`, `SURFACE_CSV`, `RESTART`, `CGNS`, `STL_ASCII`, ...
  (`PARAVIEW_MULTIBLOCK` is not a valid 8.5 entry).
- Steady runs write `flow.vtu`; unsteady runs write `flow_00000.vtu`,
  `flow_00001.vtu`, ... with `OUTPUT_WRT_FREQ` steps per file.
- `history.csv` (default `CONV_FILENAME= history`, CSV enabled by
  `TABULAR_FORMAT= CSV` *(default)*) is required for verification.
- Do not rename the outputs after the run. Do not delete `history.csv`.

## 10. Minimal validated skeletons

Values in the skeletons below are illustrative (standard-air defaults); always
take the physical numbers from the case requirement and keep the keys/structure.
### 10.1 Steady compressible RANS over a no-slip wall with far field

```
MESH_FILENAME= mesh.su2
MESH_FORMAT= SU2
SOLVER= RANS
KIND_TURB_MODEL= SA
MACH_NUMBER= 0.2
AOA= 0.0
INIT_OPTION= REYNOLDS
FREESTREAM_OPTION= TEMPERATURE_FS
FREESTREAM_PRESSURE= 101325.0
FREESTREAM_TEMPERATURE= 288.15
REYNOLDS_NUMBER= 5.0E6
REYNOLDS_LENGTH= 1.0
FREESTREAM_TURB2LAMVISCRATIO= 10.0
MARKER_HEATFLUX= ( wall, 0.0 )
MARKER_FAR= ( farfield )
MARKER_SYM= ( symmetry )
NUM_METHOD_GRAD= WEIGHTED_LEAST_SQUARES
CONV_NUM_METHOD_FLOW= ROE
CONV_NUM_METHOD_TURB= SCALAR_UPWIND
CFL_NUMBER= 10.0
ITER= 3000
CONV_FIELD= RMS_DENSITY
CONV_RESIDUAL_MINVAL= -6
OUTPUT_FILES= ( RESTART, PARAVIEW, SURFACE_CSV )
VOLUME_FILENAME= flow
CONV_FILENAME= history
```

### 10.2 Steady incompressible with velocity inlet and pressure outlet

```
MESH_FILENAME= mesh.su2
MESH_FORMAT= SU2
SOLVER= INC_NAVIER_STOKES
KIND_TURB_MODEL= NONE
FLUID_MODEL= CONSTANT_DENSITY
INC_NONDIM= DIMENSIONAL
INC_DENSITY_MODEL= CONSTANT
INC_DENSITY_INIT= 1000.0
INC_VELOCITY_INIT= ( 1.0, 0.0, 0.0 )
INC_ENERGY_EQUATION= NO
INC_TEMPERATURE_INIT= 300.0
CONV_NUM_METHOD_FLOW= FDS
VISCOSITY_MODEL= CONSTANT_VISCOSITY
MU_CONSTANT= 1.0E-3
INC_INLET_TYPE= VELOCITY_INLET
MARKER_INLET= ( inlet, 293.15, 1.0, 1.0, 0.0, 0.0 )
INC_OUTLET_TYPE= PRESSURE_OUTLET
MARKER_OUTLET= ( outlet, 0.0 )
MARKER_HEATFLUX= ( wall, 0.0 )
CFL_NUMBER= 10.0
ITER= 3000
CONV_FIELD= RMS_PRESSURE
CONV_RESIDUAL_MINVAL= -6
OUTPUT_FILES= ( RESTART, PARAVIEW )
VOLUME_FILENAME= flow
CONV_FILENAME= history
```

### 10.3 Unsteady variant

Add to 10.1/10.2:

```
TIME_DOMAIN= YES
TIME_MARCHING= DUAL_TIME_STEPPING-2ND_ORDER
TIME_STEP= 0.01
MAX_TIME= 25.0
INNER_ITER= 10
TIME_ITER= 2500
OUTPUT_WRT_FREQ= 250
```

### 10.4 Supersonic inviscid variant

```
SOLVER= EULER
KIND_TURB_MODEL= NONE
MACH_NUMBER= 2.5
FREESTREAM_PRESSURE= 100000.0
FREESTREAM_TEMPERATURE= 300.0
MARKER_SUPERSONIC_INLET= ( inlet, 300.0, 100000.0, 869.286, 0.0, 0.0 )
MARKER_SUPERSONIC_OUTLET= ( outlet )
MARKER_EULER= ( upper, lower )
CONV_NUM_METHOD_FLOW= HLLC
CFL_NUMBER= 5.0
```

(In 10.4 the inlet velocity components are `vx, vy, vz`; derive them from the
stated Mach number and static state.)
