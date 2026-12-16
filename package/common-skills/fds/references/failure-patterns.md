# FDS failure patterns and bounded diagnosis

Use this table together with bounded reads (`tail -n 40 log.fds`,
`grep -m 5 -n "STOP:" log.fds`, `grep -m 5 -n "^ERROR" case.out`). Never dump
the full log into context.

| symptom (exact-ish text) | root cause | bounded check | fix |
|---|---|---|---|
| `ERROR(102): Input file ... not found in the current directory.` | wrong file name or working directory | `ls -l` | run `fds case.fds` from the case root |
| `ERROR(108): No periods allowed in CHID` | `&HEAD CHID='a.b'` | `grep -m 1 "CHID" case.fds` | use a dot-free CHID (benchmark: `case`) |
| `ERROR(113): No MESH line(s) defined.` | `&MESH` missing / group not closed by `/` | count `/` after `&MESH` | add `&MESH IJK=..., XB=... /` |
| `ERROR(110)`: cylindrical / IJK(2)==1 conflict | inconsistent mesh options | check `&MESH` | use Cartesian single mesh |
| `ERROR(112)`: number of MPI processes > number of meshes | launched with `mpirun -n N`, N > grids | `ps`/command history | serial `fds case.fds` |
| `STOP: Set-up only` | `T_END <= T_BEGIN` | `grep T_END case.fds` | `T_END=30.0` in `&TIME` |
| `ERROR: FDS was improperly set-up - FDS stopped` | VENT/OBST geometry outside mesh or overlapping inconsistently | check every `XB` against `&MESH XB` | align faces to mesh bounds / cell faces |
| `ERROR(374): Numerical Instability - FDS stopped` | CFL too large / unphysical heat release | check `CFL_MAX`, `HRRPUA`, cell size | lower `CFL_MAX` (0.8), refine only if required |
| `ERROR: Unrealizable mass density - FDS stopped` | bad initial/ambient state | check `TMPA`, `&INIT`, `&MISC` overrides | restore physically sensible values |
| `ERROR: Combustion ODE solver failure` | fuel/chemistry setup | check `&REAC FUEL=` | use a predefined FUEL such as `PROPANE` |
| no `STOP:` line at all | process killed / timeout / still running | `tail -n 40 log.fds` | run in foreground; check wall time |
| `case_hrr.csv` missing | CHID mismatch or `DT_HRR` disabled | `ls *_hrr.csv`; `grep -m 1 DUMP case.fds` | CHID `case`, positive `DT_HRR` |
| required DEVC ID missing in `case_devc.csv` | typo/duplicate/absent device | `head -n 2 case_devc.csv`; `grep -m 5 DEVC case.fds` | copy IDs verbatim from the requirement |
| run stops early (last time << `T_END`) | solver aborted / very large dt instability | `tail -n 20 case.out`; `tail -n 2 case_hrr.csv` | fix reported error, then one re-run |
| `ERROR: External program failure` | coupled external process failed | check for `RAMP`/external program cards | remove coupling; not needed for Basic cases |

## Stop rule reminder

At most two FDS invocations per case. Make the optional set-up-only run count:
it catches namelist/geometry errors cheaply. After a production run, inspect
the four gates (input, stop message, artifacts, coverage) and stop.
