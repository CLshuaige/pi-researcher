# CalculiX deck syntax (Abaqus-style)

CalculiX reads a deck top to bottom. Keywords start with `*`; comment lines
start with `**`; continuation lines start with a blank field (10 characters).

## Execution

```bash
ccx -i model > log.ccx 2>&1     # reads model.inp from the current directory
```

- `-i` takes a jobname **without extension**; `ccx -i model.inp` becomes
  `model.inp.inp` and fails.
- Outputs are written next to the input: `model.frd`, `model.dat`, `model.sta`,
  `model.cvg` (plus a few aux files).
- Run once, synchronously, in the foreground.

## Required/typical cards

| Card | Meaning | Key data |
| --- | --- | --- |
| `*HEADING` | deck title | one free-text line, before all numbered cards |
| `*INCLUDE, INPUT=mesh.inp` | read the frozen mesh | keep after the deck heading |
| `*NODE, NSET=NALL` | nodes | node id, x, y, z (mm) |
| `*ELEMENT, TYPE=C3D8, ELSET=EALL` | elements | element id + 8 node ids |
| `*ELEMENT, TYPE=C3D20R, ELSET=EALL` | 20-node brick | element id + 20 node ids (wrap lines) |
| `*NSET, NSET=NAME` | named node set | node ids, at most 16 per line |
| `*ELSET, ELSET=NAME` | named element set | element ids |
| `*MATERIAL, NAME=STEEL` | material start | - |
| `*ELASTIC` | linear elasticity | `E, nu` (MPa) |
| `*DENSITY` | mass density for modal | t/mm^3, steel `7.85e-9` |
| `*CONDUCTIVITY` | thermal conductivity | mW/(mm*K) = 50. |
| `*SOLID SECTION, ELSET=EALL, MATERIAL=STEEL` | assign material to elements | - |
| `*STEP` | analysis step start | followed by a procedure card |
| `*STATIC` | linear static procedure | no extra line for linear static |
| `*FREQUENCY` | modal procedure | data line: number of modes |
| `*HEAT TRANSFER, STEADY STATE` | steady thermal procedure | data line `1., 1.` |
| `*BOUNDARY` | BC / prescribed value | `set, first_dof, last_dof[, value]` |
| `*CLOAD` | concentrated force | `set, dof, magnitude` |
| `*NODE FILE` | FRD nodal output request | `U, RF, NT, ...` |
| `*EL FILE` | FRD element output request | `S, HFL, ...` |
| `*NODE PRINT, NSET=NAME` | `.dat` nodal table | `U, RF, NT` |
| `*EL PRINT, ELSET=NAME` | `.dat` element table | `S, HFL` |
| `*END STEP` | step end | - |

## Continuation-line rules (fatal if wrong)

1. At most 16 items per line. C3D20R connectivity must wrap, e.g.:

```text
*ELEMENT, TYPE=C3D20R, ELSET=EALL
1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
   16, 17, 18, 19, 20
```

(the continuation line starts with a blank field; a leading comma breaks the
record and can crash ccx).

2. The element card is `element id, node1 ... nodeN`; the id is mandatory.
3. NSET id lists also wrap: at most 16 ids per line, continuation lines begin
   with a blank field.

## Degrees of freedom

| dof | meaning |
| --- | --- |
| 1 / 2 / 3 | displacement ux / uy / uz |
| 11 | temperature |

`*BOUNDARY` forms:

- `FIXED, 1, 3` - fix dofs 1-3 on set FIXED (no value).
- `NEND, 1, 1, 4.761905E-03` - prescribed ux value on set NEND (4 fields).

## Element types used by this benchmark

| type | nodes | notes |
| --- | --- | --- |
| C3D8 | 8 | first-order hex; coarse for bending, usable for axial/heat |
| C3D20R | 20 | second-order reduced-integration hex; correct for bending |
| DC3D8 | 8 | thermal element; the frozen meshes use C3D8/C3D20R and ccx accepts them in a heat step |

Use exactly the element type shipped in `mesh.inp`; do not convert.

## Unit convention

mm, N, MPa (= N/mm^2), t, s, °C. There is no unit validation: `E` in MPa with
geometry in mm, steel density `7.85e-9 t/mm^3`, conductivity `50. mW/(mm*K)`.

## Things that are NOT cards

A free-text line after `*STEP` is not a step name in ccx 2.21: it triggers
`*WARNING in calinput. Card image cannot be interpreted`. Put descriptions
only in `*HEADING` or `**` comments.
