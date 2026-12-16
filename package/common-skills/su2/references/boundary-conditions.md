# Boundary conditions (SU2 8.5)

Boundary conditions are chosen by **physical situation**, not by copying the
closest tutorial. First inspect the mesh's marker names, then map each one to
the right physical role.

## 1. Decide each boundary from the physics

Answer these questions for every external boundary:

- Is the flow **compressible** (Mach/thermodynamic state given) or
  **incompressible** (velocity/pressure/constant density given)?
- **Subsonic** or **supersonic** at this boundary?
- **Inflow**, **outflow**, or **far-field** (both)?
- **Viscous** (no-slip) or **inviscid** (slip) wall?
- Wall **thermal** condition: adiabatic, isothermal, given heat flux, given
  heat-transfer coefficient?
- **Steady** or **unsteady** (does not change the type, only the numerics)?
- Is this an **ordinary boundary** or a **file-given profile / periodic pair**?

Mapping:

| Situation | Correct key |
| --- | --- |
| Viscous wall, adiabatic | `MARKER_HEATFLUX= (wall, 0.0)` |
| Viscous wall, fixed temperature | `MARKER_ISOTHERMAL= (wall, T_wall)` |
| Viscous wall, given heat flux q | `MARKER_HEATFLUX= (wall, q)` |
| Viscous wall, convective (h, T_reservoir) | `MARKER_HEATTRANSFER= (wall, h, T_reservoir)` |
| Inviscid/slip wall | `MARKER_EULER= (wall)` |
| Symmetry plane | `MARKER_SYM= (plane)` |
| Far-field subsonic in/outflow | `MARKER_FAR= (farfield)` |
| Compressible subsonic inflow | `MARKER_INLET` with total conditions |
| Compressible mass-flow inflow | `MARKER_INLET` + `INLET_TYPE= MASS_FLOW` |
| Incompressible inflow | `MARKER_INLET` + `INC_INLET_TYPE` |
| Outflow (compressible: static back pressure) | `MARKER_OUTLET= (outlet, p_back)` |
| Incompressible outflow | `MARKER_OUTLET= (outlet, p_back)` + `INC_OUTLET_TYPE` |
| Supersonic inflow | `MARKER_SUPERSONIC_INLET` |
| Supersonic outflow | `MARKER_SUPERSONIC_OUTLET` |
| Periodic pair | `MARKER_PERIODIC` |
| Inlet profile from file | `SPECIFIED_INLET_PROFILE= YES`, `INLET_FILENAME`, `INLET_PROFILE_*` |
| Wall functions for coarse near-wall meshes | `MARKER_WALL_FUNCTIONS= (wall, STANDARD_WALL_FUNCTION)` |

There is **no `MARKER_WALL` key** in SU2 8.5. `MARKER_EULER` is identical to
`MARKER_SYM` (slip walls); do not use it for a viscous no-slip wall.

## 2. Exact formats and parameter order

Direction vectors are always three components and are normalized by SU2; use
the flow direction (e.g. `(1, 0, 0)`) for an inlet normal to the domain.

### Compressible inlet - total conditions (default `INLET_TYPE= TOTAL_CONDITIONS`)

```
MARKER_INLET= ( inlet, T_total, p_total, dirx, diry, dirz )
```

Example: `MARKER_INLET= ( inlet, 300.0, 101325.0, 1.0, 0.0, 0.0 )`.
The direction must point **into** the domain.

### Compressible mass-flow inlet

```
INLET_TYPE= MASS_FLOW
MARKER_INLET= ( inlet, density, absVelocity, dirx, diry, dirz )
```

`absVelocity` is the magnitude of the velocity vector (`|V|`), not a component.

### Incompressible inlets (`INC_INLET_TYPE` list)

```
INC_INLET_TYPE= VELOCITY_INLET        # or PRESSURE_INLET
MARKER_INLET= ( inlet, T, absVelocity, dirx, diry, dirz )   # velocity inlet
MARKER_INLET= ( inlet, T, totalPressure, dirx, diry, dirz ) # pressure inlet
```

`INC_INLET_TYPE` is a **list**: one type per inlet marker in the order the
markers are listed; e.g. `INC_INLET_TYPE= (VELOCITY_INLET, VELOCITY_INLET)`. Do
not write `(marker, type)` pairs.

### Incompressible outlets (`INC_OUTLET_TYPE` list)

```
INC_OUTLET_TYPE= PRESSURE_OUTLET     # or MASS_FLOW_OUTLET
MARKER_OUTLET= ( outlet, p_back )    # gauge pressure for a pressure outlet
MARKER_OUTLET= ( outlet, mass_flow ) # target mass flow for a mass-flow outlet
```

### Compressible outlet

```
MARKER_OUTLET= ( outlet, p_back )
```

For a subsonic compressible outlet the value is the **static** back pressure;
for a supersonic outflow SU2 extrapolates and the value is typically the
free-stream static pressure. For an incompressible pressure outlet the value is
the **gauge** pressure (relative to the reference/operating pressure), so a
requirement's "0 Pa" outlet commonly means `0.0` here, not the ambient 101325.

### Supersonic boundaries

```
MARKER_SUPERSONIC_INLET= ( inlet, T_static, p_static, vx, vy, vz )
MARKER_SUPERSONIC_OUTLET= ( outlet )
```

The supersonic inlet takes the full primitive state; derive `vx, vy, vz` from
the Mach number and static temperature with the same `T`/`p`/`rho` relations
used for the free stream. Do not feed a total-condition `MARKER_INLET` to a
supersonic inflow - it is physically over-specified.

### Periodic boundaries

```
MARKER_PERIODIC= ( periodic_1, periodic_2, cx, cy, cz, ax, ay, az, tx, ty, tz )
```

`periodic_1` is the boundary, `periodic_2` its donor, the next three the rotation
center, the next three the rotation angle (radians), the last three the
translation vector.

### Wall functions

```
MARKER_WALL_FUNCTIONS= ( wall, STANDARD_WALL_FUNCTION )
```

Options: `NO_WALL_FUNCTION` (resolved boundary layer), `STANDARD_WALL_FUNCTION`
(equilibrium, solid), `ADAPTIVE_WALL_FUNCTION`, `SCALABLE_WALL_FUNCTION`,
`EQUILIBRIUM_WALL_MODEL`, `NONEQUILIBRIUM_WALL_MODEL`. Only use wall functions
when the near-wall mesh is too coarse to resolve `y+ ~ 1`; the default
(`NO_WALL_FUNCTION`) expects a resolved boundary layer.

## 3. Turbulent inlets and free stream

- A turbulent inlet needs the turbulence quantities specified at its own marker
  via `MARKER_INLET_TURBULENT`:
  - `SA`: `MARKER_INLET_TURBULENT= ( inlet, NuFactor )` (one value; eddy-viscosity
    ratio-like factor, typically 10-100),
  - `SST`: `MARKER_INLET_TURBULENT= ( inlet, TurbIntensity, RatioTurbLamViscosity )`
    (two values, e.g. `( inlet, 0.05, 10.0 )`).
- This key is only for actual **inlet markers**. Do not apply it to the
  `MARKER_FAR` far-field: there the free-stream turbulence comes from
  `FREESTREAM_TURBULENCEINTENSITY` (SST; default 0.05) and
  `FREESTREAM_TURB2LAMVISCRATIO` (SA/SST; default 10.0).
- The exact spelling is `FREESTREAM_TURB2LAMVISCRATIO` (no underscore between
  `2` and `LAM`) and `MARKER_INLET_TURBULENT`; wrong spellings are silently
  ignored by SU2, which then uses defaults.
- With `MARKER_FAR` boxing the whole domain (inlet + outlet + far field), no
  separate inlet markers exist; configure far-field conditions only.

## 4. 2D and 3D meshes

- A 2D mesh has only the physical profile markers plus the two-dimensional mesh
  structure; there are no spanwise front/back boundary markers to set, and
  SU2 8.5 does not accept a per-case "2D mode" - the mesh itself is 2D. Never
  invent `front`/`back`/`span` markers: an unknown marker tag makes the parse
  fail or silently leaves a boundary unassigned.
- For a 2D case the viscous wall length in the config appears as `REF_LENGTH`
  and `REF_AREA` (e.g. chord and chord x unit depth for coefficient
  definitions); force coefficients are per unit depth in SU2's 2D output.
- In 3D, every external face must be assigned to exactly one boundary family;
  assign symmetry/periodic/wall/far-field deliberately, and use the actual mesh
  marker names (case-sensitive `MARKER_TAG` strings).
- CGNS meshes: set `MESH_FORMAT= CGNS` (and `MESH_FILENAME= *.cgns`). The SU2
  mesh reader prints the loaded marker listing during the pre-run parse - read
  it before running the full case.

## 5. Quality checks before the production run

1. Every `MARKER_*` key in the config corresponds to a mesh marker; no
   unassigned marker remains without a boundary condition (SU2 prints a warning
   or aborts).
2. Parameter order and count match the key (see formats above); a two-value
   inlet where three are expected shifts the values silently.
3. Direction vectors point into the domain for inlets.
4. Wall thermal condition matches the requirement (adiabatic vs isothermal and
   the wall temperature value).
5. Inlet/outlet types are consistent with the solver class: `INC_*` boundaries
   in incompressible cases, `INLET_TYPE` only in compressible cases.
6. A short run prints the boundary conditions section with the expected values;
   the free-stream state and forces behave sensibly.
