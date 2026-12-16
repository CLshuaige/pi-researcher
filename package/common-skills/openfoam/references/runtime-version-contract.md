# Runtime version contract

## Dataset provenance and translation rule

LLMBench's Basic and Advanced OpenFOAM requirements are **v10-origin**:
they were developed from the OpenFOAM v10-based `cfdllmbench/FoamBench`
dataset. Consequently, a solver name or dictionary term in the requirement
may be v10 vocabulary. Treat that vocabulary as a statement of physics and
requested outputs, not as permission to override the selected runtime.

`RUNTIME.md` is authoritative for the case format to author. When it selects
v13, translate v10-origin solver and dictionary names to the complete native
v13 contract below while preserving the requested physics, boundary
conditions, fields, numerics, and deliverables. When it selects v10, keep the
v10 contract. Do not mix branches and do not choose a branch merely because a
legacy executable name appears in the task.

Use this reference immediately after reading `RUNTIME.md`. Select exactly one
branch from the runtime's `version`; never combine names or dictionary syntax
from both branches. Treat solver names in the task as physics intent when the
selected runtime has superseded that executable.

## Contract table

| Concern | Foundation v10 | Foundation v13 |
|---|---|---|
| Transient incompressible request (`pisoFoam`/`pimpleFoam`) | direct requested binary | `foamRun` with `incompressibleFluid` |
| `controlDict` selector | `application pisoFoam;` or requested binary | `solver incompressibleFluid;` |
| Viscosity dictionary | `constant/physicalProperties` | `constant/physicalProperties` |
| Momentum-transport dictionary | `constant/momentumTransport` | `constant/momentumTransport` |
| Transient algorithm block | `PISO` for `pisoFoam`; `PIMPLE` for `pimpleFoam` | `PIMPLE` |
| Standard solver log | `log.<requested-binary>` | `log.foamRun` |

Foundation v10 had already consolidated fluid properties into
`physicalProperties`; `momentumTransport` had replaced
`turbulenceProperties` before v10. Do not regress either Foundation branch to
the older/ESI file names merely because the requirement originated from a
v10 benchmark. The important v10-to-v13 transition here is from conventional
solver applications to the modular `foamRun` application introduced in
Foundation v11.

The v13 compatibility wrappers may accept a command such as `pisoFoam`, but
they still execute `foamRun -solver incompressibleFluid` and require the v13
`PIMPLE` and `constant/` dictionaries. Prefer invoking `foamRun` directly so
the authored case and log name reflect what actually runs.

## Foundation v13 incompressible contract

For a task that says “use pisoFoam” while `RUNTIME.md` says `v13`, preserve
the requested transient incompressible physics and use all of the following.

`system/controlDict`:

```c++
solver          incompressibleFluid;
```

`constant/physicalProperties`:

```c++
viscosityModel  constant;
nu              1e-05 [m^2/s];
```

`constant/momentumTransport` for k-epsilon RAS:

```c++
simulationType  RAS;
RAS
{
    model           kEpsilon;
    turbulence      on;
    printCoeffs     on;
}
```

`system/fvSolution`:

```c++
PIMPLE
{
    nOuterCorrectors          1;
    nCorrectors               2;
    nNonOrthogonalCorrectors  0;
    momentumPredictor         yes;
    pRefCell                  0;
    pRefValue                 0;
}
```

In `solve.py`, execute `foamRun`, redirect it to `log.foamRun`, and propagate
its non-zero return code. Continue to run `blockMesh` and `checkMesh` first,
using `log.blockMesh` and `log.checkMesh`.

Before executing, verify the branch mechanically from the authored files:

```bash
test -f constant/physicalProperties
test -f constant/momentumTransport
grep -q 'solver[[:space:]]*incompressibleFluid' system/controlDict
grep -q '^PIMPLE' system/fvSolution
```

Do not create `transportProperties`, `turbulenceProperties`, or a `PISO`
block in this v13 branch.

## Foundation v10 contract

For `RUNTIME.md` version `v10`, use the requested direct solver binary. A
`pisoFoam` task therefore uses `application pisoFoam;`,
`constant/physicalProperties`, `constant/momentumTransport`, and a `PISO`
block. In `solve.py`, execute `pisoFoam` and write `log.pisoFoam`.

Do not translate this branch to the v13 modular solver interface.
