# Failure patterns: symptom -> cause -> fix

All observations below are from real CalculiX 2.21 runs on this benchmark's
frozen meshes. Check with bounded reads only (`tail -n 40`, `grep -m ...`).

## Exit code 201 is not always fatal, and `rc=0` does not mean success

- `ccx -v` prints the version but exits **201** - that is normal for the
  version probe, never treat it as a solver failure.
- A real run can exit `0`, print ` Job finished`, and still be worthless:
  - missing `*END STEP` -> `model.frd` is a few bytes with no ` -4` blocks;
  - missing boundary condition -> singular matrix / garbage displacements;
  - no BC and no load -> all-zero results;
  - undefined NSET in `*NODE PRINT` -> only a warning, the `.dat` block is
    missing.
- A run can exit `201` with no `*ERROR` line at the top level (e.g.
  misspelled `*STATIK`): inspect warnings too.

## Log literals and what they mean

| literal in `log.ccx` | meaning | fix |
| --- | --- | --- |
| ` Job finished` | step completed (necessary, not sufficient) | check `.frd`/`.dat` content |
| `*ERROR in readinput: cannot open file model.inp` | deck not found / wrong CWD | run in the case directory, jobname `model` |
| `*ERROR reading *ELEMENT:` | malformed element card (id missing, too many entries, bad node) | `id + nodes`, <=16 entries/line |
| `*ERROR in splitline` | line has more than 16 entries | wrap C3D20R connectivity |
| `*ERROR reading *BOUNDARY` / `*CLOAD` | malformed BC/load card | use `set, dof` and the exact 3/4-field form; existing sets |
| `*ERROR in calinput: at least one fatal error` | semantics: missing `*ELASTIC`, unknown element type, missing initial temperature | read the preceding `*ERROR`/`*WARNING` lines |
| `*WARNING in calinput. Card image cannot be interpreted` | free-text line after `*STEP` or a malformed card | remove the text line, put it in `*HEADING`/`**` |
| `*WARNING reading *NODE PRINT: node set NALL does not exist` | print set typo | use an NSET name from `mesh.inp` |
| `nonpositive jacobian` | degenerate element / node ordering | do not edit the frozen mesh; report the mesh |
| `more than 1 *HEADING card` | second heading (usually in the included mesh) | only the deck's own heading before `*INCLUDE` |
| `munmap_chunk(): invalid pointer` (crash) | continuation line starting with a comma or corrupted element record | start continuation lines with a blank field |
| `*ERROR reading *HEAT TRANSFER: please define initial conditions` | heat step without temperature BC | add `*BOUNDARY` on dof 11 |
| `Using up to 1 cpu(s)` | normal serial run | - |

## Artifact-level failures

| symptom | cause | check |
| --- | --- | --- |
| `model.frd` missing | ccx failed before writing / no `*NODE FILE` | `ls -l model.*`; `grep -m 5 'ERROR' log.ccx` |
| `model.frd` tiny, no ` -4` lines | missing `*END STEP`, no results requested, step failed | `grep -c '^ -4' model.frd` |
| `model.dat` 0 bytes | no `*NODE PRINT`/`*EL PRINT` (fine if QoI is `.frd`, but the task usually asks for tables) | `ls -l model.dat` |
| requested `.dat` block absent | undefined set name, or wrong print request (`U` vs `RF` vs `NT`) | `grep -m 10 PRINT model.dat` (bounded) |
| all-zero values | no BC/load | re-read the deck |
| huge values (`1e10`+) | singular / under-constrained model | add missing BCs |
| results look old | stale outputs from a previous run | `ls -l model.*` and remove them before the re-run |

## Forbidden material

Never read, list, grep or copy:

- `/usr/share/doc/calculix-ccx-test/` - the official regression decks and
  `.dat.ref` reference results (this is GT material);
- `/usr/share/doc/calculix-ccx-doc/` - the manual with worked examples.

Reading them is a workspace-policy violation and cancels the case. Do not run
`cgx` (GUI/X11, not needed) and do not search the filesystem for other decks.

## Stop instead of thrashing

If a fix attempt is rejected by the same error, stop: report the exact log
line, the deck area and what you tried. At most two solver invocations per
case, no parameter sweeps, no waiting loops on a solver that prints nothing.
