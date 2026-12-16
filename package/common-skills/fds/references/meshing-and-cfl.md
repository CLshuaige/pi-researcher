# Mesh sizing, CFL and runtime

## Characteristic fire diameter D*

FDS documentation recommends resolving the fire with D*/dx roughly between 4
and 16 for LES, where

```
D* = ( Q / (rho_inf * c_p * T_inf * sqrt(g)) )^(2/5)
```

For Q = 300 kW, rho_inf ~ 1.2 kg/m^3, c_p ~ 1.0 kJ/(kg K), T_inf = 293 K,
g = 9.81 m/s^2: D* ~ 0.74 m. With dx = 0.118 m that is D*/dx ~ 6 - a coarse
but workable LES resolution for a Verification-style case. Coarser than ~4 is
under-resolved; finer than 16 wastes runtime for no benchmark benefit.

## Grid requirements

- One `MESH` only: `IJK * dx` must rotate exactly to the `XB` extents. If the
  requirement gives a cell size, choose IJK accordingly (e.g. 4.0 m / 0.118 m =
  34 cells).
- Keep cells cubic and the same size in all three directions unless the
  requirement says otherwise.
- Mesh alignment: FDS resolves boundaries along grid planes; align OBST/VENT
  faces to cell faces so the fire and doorway occupy whole cells.
- FDS's default pressure solver is an FFT Poisson solver: a mesh may be
  stretched in at most two coordinate directions, and open vents need
  Dirichlet pressure boundaries. Multi-mesh runs are out of scope here.

## Time step and CFL

- `DT` defaults to automatic: `DT = CFL_MAX * dx / V_char` with
  `V_char ~ max(0.1, 0.2 sqrt(g (z_max - z_min)))` (or the wind speed if any).
- LES/VLES defaults are `CFL_VELOCITY_NORM=1`(LES)/`2`(VLES), with `VN_MAX`
  0.8 and `VN_MIN` 0.6; DNS uses `CFL_MAX=0.5`, `CFL_MIN=0.4`.
- Leave CFL defaults alone for a first run. Only if `ERROR(374): Numerical
  Instability` appears, lower `CFL_MAX` (e.g. 0.8) and re-run once.
- `T_END` is physical seconds. The default `T_END=1.0` is almost always wrong.

## Output cadence

- `DT_HRR` and `DT_DEVC` control CSV writes; use the cadence in the
  requirement (typically 0.5 s).
- FDS writes at the first time step at or after each multiple of the interval,
  so times land slightly above 0.5, 1.0, 1.5, ... seconds.
- The last written time can be a little below `T_END`; benchmark coverage
  tolerates 5%.

## Runtime expectations

- Tracer-bullet case: 4.0 x 3.2 x 2.0 m, dx = 0.118 m (15,606 cells), 20 s
  physical time with SMOKE3D=.FALSE., one process -> about 4 minutes on a current CPU (measured 233 s)
  (hundreds to a few thousand time steps). The runner's GT timeout is
  14,400 s, so runtime is not a concern at this size.
- Single process only: run `fds case.fds` directly. `mpirun`/`mpiexec` with one
  rank is still an MPI launch and is not supported by this benchmark.
- All runtime is wall-clock inside the case budget; do not run grid
  convergence studies.

## Smokeview and binary dumps

`case.smv` and any `.bf`/`.sf`/`.s3d`/`.restart` files are not evaluated by
this benchmark. Do not spend time post-processing them.
