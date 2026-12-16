# FDS namelist quick reference

FDS input is a sequence of Fortran namelist groups, each starting with
`&GROUP` and closed by a single `/`. Keywords are case-insensitive; character
values are quoted. Groups are read in a fixed order internally
(`Source/read.f90 READ_DATA`), but you may write them in any order.

## &HEAD

| parameter | meaning |
|---|---|
| `CHID` | run identifier; output files are `<CHID>.out`, `<CHID>_hrr.csv`, ... No `.` allowed. Defaults to the input filename (without `.fds`) |
| `TITLE` / `FYI` | free text |

## &MESH

| parameter | meaning |
|---|---|
| `IJK` | cell counts `I,J,K` |
| `XB` | mesh bounds `XMIN,XMAX,YMIN,YMAX,ZMIN,ZMAX` |
| `ID` | mesh identifier (needed for multi-mesh) |
| `MPI_PROCESS` | rank assignment (multi-mesh only; not used here) |

Defaults: `IJK=10,10,10`, `XB=0,1,0,1,0,1`. `IJK*dx` must equal the `XB`
extent in each direction. Single-mesh cases are required in this benchmark.

## &TIME

| parameter | meaning |
|---|---|
| `T_END` | end time (s). **Default is 1.0 s** - always set it |
| `T_BEGIN` | start time (default 0) |
| `DT` | fixed time step; default `-1` = automatic (CFL based) |
| `LOCK_TIME_STEP`, `LIMITING_DT_RATIO` | timestep control |
| `RESTART` etc. | restart control (not used in Basic cases) |

`T_END <= T_BEGIN` turns the run into a set-up-only check
(`STOP: Set-up only`), useful once to validate the deck.

## &MISC (common subset)

| parameter | meaning |
|---|---|
| `TMPA` | ambient temperature (degC, default 20) |
| `CFL_MAX` | max CFL number (mode dependent) |
| `SIMULATION_MODE` | `'VLES'` (default), `'LES'`, `'DNS'`, `'SVLES'` |
| `TURBULENCE_MODEL` | default `'null'`; LES sets `'DEARDORFF'` when not given |
| `RADIATION` | default `.TRUE.` |
| `GVEC` | gravity vector, default `(0,0,-9.81)` |

## &REAC

```
&REAC FUEL='PROPANE', SOOT_YIELD=0.01 /
```

`FUEL` selects a predefined fuel (single-step mixture-fraction combustion).
Optional `CO_YIELD`, `SOOT_YIELD`, `C`, `H`, `O` for custom fuels. Radiation
is on by default.

## &SURF / &OBST / &VENT

```
&SURF ID='BURNER', HRRPUA=500.0, COLOR='RED' /
&OBST XB=x1,x2, y1,y2, z1,z2, SURF_ID='INERT' /
&VENT XB=x1,x2, y1,y2, z1,z2, SURF_ID='OPEN' /
```

- `HRRPUA` = heat release rate per unit area (kW/m^2); `HRR` = total kW.
- `OBST` is a solid obstruction; default surface is `INERT`.
- `VENT` applies a surface to a mesh boundary or a solid face; zero thickness
  in the surface normal direction. `SURF_ID='OPEN'` = open to ambient.
- Multiple surfaces are separated by spaces: `SURF_ID='INERT' 'BURNER'`.

## &DEVC (devices / time series)

```
&DEVC ID='T_CEIL', QUANTITY='TEMPERATURE', XYZ=2.0,1.6,1.9 /
```

| quantity | unit | notes |
|---|---|---|
| `TEMPERATURE` | degC | gas temperature at a point |
| `THERMOCOUPLE` | degC | idealized thermocouple |
| `VISIBILITY` | m | smoke visibility |
| `HRRPUV` | kW/m^3 | volumetric heat release rate |
| `U-VELOCITY`, `V-VELOCITY`, `W-VELOCITY` | m/s | scalar components |
| `VELOCITY` | m/s | vector; writes multiple columns - avoid unless intended |

The `ID` becomes the CSV column label, so it must be unique and exact.
Devices are written every `DT_DEVC` seconds; the CSV header has two lines
(units, then labels).

## &DUMP

```
&DUMP DT_HRR=0.5, DT_DEVC=0.5 /
```

| parameter | meaning |
|---|---|
| `DT_HRR` | HRR output interval (s) |
| `DT_DEVC` | device output interval (s) |
| `DT_RESTART` | restart file interval |
| `DT_SLCF`, `DT_BNDF`, `DT_ISOF`, `DT_SMOKE3D` | slice/boundary/isosurface/smoke dumps |

Defaults are `-1` (auto). Setting a positive interval pins the cadence.

## Minimal single-room template

```
&HEAD CHID='case', TITLE='room fire' /
&MESH IJK=34,27,17, XB=0.0,4.0, 0.0,3.2, 0.0,2.0 /
&TIME T_END=30.0 /
&MISC TMPA=20.0 /
&REAC FUEL='PROPANE' /
&SURF ID='BURNER', HRRPUA=500.0 /
&VENT XB=1.5,2.5, 1.3,1.9, 0.0,0.0, SURF_ID='BURNER' /
&VENT XB=4.0,4.0, 0.6,1.8, 0.0,1.6, SURF_ID='OPEN' /
&DEVC ID='T_CEIL', QUANTITY='TEMPERATURE', XYZ=2.0,1.6,1.9 /
&DUMP DT_HRR=0.5, DT_DEVC=0.5 /
&TAIL /
```

Run with `fds case.fds > log.fds 2>&1` in the directory that holds the deck.
