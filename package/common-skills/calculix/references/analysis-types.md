# Analysis types: static, modal, steady heat

Three procedures cover every CalculiXBench basic case. Pick the one the task
names; never mix them in one step.

## 1. Linear static (`*STATIC`)

Use for: axial tension, cantilever bending, prescribed-displacement and
reaction-force cases.

```text
*HEADING
Cantilever beam, clamped at x=0, tip load -z
*INCLUDE, INPUT=mesh.inp
*MATERIAL, NAME=STEEL
*ELASTIC
210000., 0.3
*SOLID SECTION, ELSET=EALL, MATERIAL=STEEL
*STEP
*STATIC
*BOUNDARY
FIXED, 1, 3
*CLOAD
TIP, 3, -25.
*NODE FILE
U, RF
*EL FILE
S
*NODE PRINT, NSET=TIP
U
*NODE PRINT, NSET=FIXED
RF
*EL PRINT, ELSET=EALL
S
*END STEP
```

Rules:
- add the BCs needed to suppress rigid-body motion; an under-constrained model
  is singular and its results are garbage.
- minimal restraint must remove all six rigid-body modes. For an axial bar,
  `NFIX, 1, 1` (ux on the x = 0 face) plus `NORG, 2, 3` (uy, uz at the origin)
  still leaves rotation about the bar axis free: the origin lies on that axis.
  Add one off-axis lateral constraint that does no work on the Poisson
  expansion, e.g. `NXTOP, 3, 3` (uz at a node with y > 0, z = 0, where the
  free expansion has vz = 0). ccx may solve a rank-deficient system silently
  and return an arbitrary rigid drift in the displacement field.
- `*CLOAD` magnitude is per node; signs follow the global axes.
- reactions (`RF`) are the reaction on the structure, opposite the applied
  load - a positive sum is normal.
- add `*NODE PRINT`/`*EL PRINT` only for the tables the task asks for.

## 2. Modal (`*FREQUENCY`)

Use for: natural frequencies / eigenvalue tasks. Change from the static deck:
add `*DENSITY` and its value after `*ELASTIC`; remove `*CLOAD`; replace
`*STATIC` with `*FREQUENCY` and a data line with the number of modes; keep the
clamp BC (a free-free model has six zero modes and no useful frequency).

```text
*HEADING
Modal cantilever, clamped at x=0
*INCLUDE, INPUT=mesh.inp
*MATERIAL, NAME=STEEL
*ELASTIC
210000., 0.3
*DENSITY
7.85e-9
*SOLID SECTION, ELSET=EALL, MATERIAL=STEEL
*STEP
*FREQUENCY
5,
*BOUNDARY
FIXED, 1, 3
*NODE FILE
U
*EL FILE
S
*END STEP
```

Eigenvalues are written to `model.dat` (see `output-and-qoi.md`); no
`*NODE PRINT` is needed for the frequency table.

## 3. Steady heat transfer (`*HEAT TRANSFER, STEADY STATE`)

Use for: temperature fields and heat fluxes. Replace elasticity with
conductivity; temperature BCs use dof 11; the procedure needs the data line
`1., 1.` (otherwise ccx adds a nonlinear geometric warning).

```text
*HEADING
Steady heat conduction in a bar, 100 C at x=0, 0 C at x=100
*INCLUDE, INPUT=mesh.inp
*MATERIAL, NAME=STEEL
*CONDUCTIVITY
50.
*SOLID SECTION, ELSET=EALL, MATERIAL=STEEL
*STEP
*HEAT TRANSFER, STEADY STATE
1., 1.
*BOUNDARY
NFIX, 11, 11, 100.
NEND, 11, 11, 0.
*NODE FILE
NT
*EL FILE
HFL
*NODE PRINT, NSET=NALL
NT
*EL PRINT, ELSET=EALL
HFL
*END STEP
```

Rules:
- at least one temperature BC is mandatory; with only one, the other end is
  adiabatic and the field is uniform.
- temperature output is `NT`; heat flux is `HFL` (qx, qy, qz per unit area;
  the element print gives all integration points).
- a prescribed face heat flux is applied as nodal `*CFLUX` on dof 11:
  `*CFLUX` then `node-or-NSET, 11, <mW per node>` (positive = into the body;
  split the total face flux over the face nodes). `*DFLUX` targets element
  faces and needs surface definitions; ccx 2.21 has no `*HEAT GENERATION`
  card - do not use it.

## 4. Thermal stress (static step with temperature)

Uniform heating of an axially restrained bar uses `*EXPANSION`, a
stress-free `*INITIAL CONDITIONS, TYPE=TEMPERATURE` and a `*TEMPERATURE`
load (both accept NSET names):

```text
*MATERIAL, NAME=STEEL
*ELASTIC
210000., 0.3
*EXPANSION
1.2E-05
*SOLID SECTION, ELSET=EALL, MATERIAL=STEEL
*INITIAL CONDITIONS, TYPE=TEMPERATURE
NALL, 20.
*STEP
*STATIC
*BOUNDARY
NFIX, 1, 1
NEND, 1, 1
NORG, 2, 3
*TEMPERATURE
NALL, 120.
*END STEP
```

Rules:
- `*TEMPERATURE` requires the thermal `*INITIAL CONDITIONS`; the expansion
  strain is `alpha * (T - T_initial)`.
- fully restraining both ends gives `sigma = -E*alpha*dT`; keep lateral
  restraint minimal (one origin node) so the stress state stays uniaxial.

## Choosing / validating

| Task asks for | procedure | output requests |
| --- | --- | --- |
| displacement, reaction, stress | `*STATIC` | `*NODE FILE U, RF` / `*EL FILE S` |
| natural frequency, mode shape | `*FREQUENCY` | `*NODE FILE U` |
| temperature, heat flow | `*HEAT TRANSFER, STEADY STATE` | `*NODE FILE NT` / `*EL FILE HFL` |

These `*NODE FILE` / `*EL FILE` requests are mandatory: the runner compares the
whole DISP/STRESS/FORC (static), NDTEMP/FLUX (heat) or DISP (modal) fields, so a
missing field fails the field check even when the `.dat` QoIs are correct.
