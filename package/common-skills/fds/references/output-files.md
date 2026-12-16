# FDS output files and formats

## Naming

All per-run files are prefixed with `CHID` (`Source/dump.f90
ASSIGN_FILE_NAMES`). For `CHID='case'` in the working directory:

| file | content |
|---|---|
| `case.out` | text diagnostics; last line is the `STOP:` message |
| `case.smv` | Smokeview visualization input |
| `case_hrr.csv` | global heat release rate series |
| `case_devc.csv` | device time series (one file if within `DEVC_COLUMN_LIMIT`, otherwise `case_1_devc.csv`, `case_2_devc.csv`, ...) |
| `case_steps.csv` | time-step diagnostics |
| `case_hrr.csv` etc. | overwritten by `OVERWRITE=.TRUE.`; otherwise a new copy is written |
| `case_1_1.bf`, `case_1_1.sf`, `case_1.s3d` | boundary/slice/smoke3d binary dumps (not evaluated) |
| `case_1.restart`, `case_1.xyz`, `case_1.ter` | restart/Plot3D/terrain dumps (not evaluated) |
| `case.notready` | status file, deleted on successful completion (`STATUS_FILES`) |
| `case_git.txt` | FDS revision/provenance dump |

The numbered mesh-prefixed files (`<CHID>_<mesh>_<count>.<ext>`) appear only
when the corresponding `&DUMP` output is requested. This benchmark only reads
`case.out` and the two CSVs.

## `.out` stop messages

FDS writes the final message both to stderr (your `log.fds` when redirected)
and to `.out`, formatted as `MESSAGE (CHID: <CHID>)`:

| message | meaning |
|---|---|
| `STOP: FDS completed successfully` | normal completion; success marker |
| `STOP: Set-up only` | `T_END <= T_BEGIN`; no simulation was performed |
| `STOP: FDS stopped by user` | `.stop` file or `KILL` control activated |
| `STOP: FDS was stopped by KILL control function and completed successfully` | controlled stop; not the expected benchmark success path |
| `ERROR(374): Numerical Instability - FDS stopped` | timestep instability |
| `ERROR: FDS was improperly set-up - FDS stopped` | inconsistent geometry/boundaries |
| `ERROR: Unrealizable mass density - FDS stopped` | bad thermodynamic state |
| `ERROR: Combustion ODE solver failure - FDS stopped` | combustion integration failure |

The process exit code is **not** a reliable success signal: FDS may exit 0
after writing an error stop. Parse the message text.

## CSV layout

FDS writes **two header lines**:

1. units (`s`, `kW`, `kg/s`, `degC`, `m`, ...),
2. column labels (`Time`, `HRR`, ... / device IDs).

Then one row per output time, comma-separated by default. `DECIMAL_SPECIFIER=
'COMMA'` switches the separator to `;`.

`case_hrr.csv` columns: `Time`, then ten kW columns
(`HRR`, `HRR_OX`, `Q_RADI`, `Q_CONV`, `Q_COND`, `Q_DIFF`, `Q_PRES`, `Q_PART`,
`Q_ENTH`, `Q_TOTAL`), then one `kg/s` column per tracked species
(`MLR_<species>`), then one `Pa` column per pressure zone.

`case_devc.csv` columns: `Time`, then one column per device with output
enabled (`ID` from `&DEVC`). Column order follows device definition order.

Data values may be written with `SIG_FIGS` (default 8) significant digits and
can be very large/tiny; treat unparsable fields (`NaN`, `********`) as missing.

## Reading them from a shell

```bash
head -n 2 case_hrr.csv      # units row + labels row
tail -n 2 case_hrr.csv      # last time and HRR
head -n 2 case_devc.csv     # check required device IDs
grep -m 1 "STOP:" case.out  # or log.fds
```
