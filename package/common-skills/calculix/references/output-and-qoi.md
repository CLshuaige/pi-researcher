# Output files and QoI extraction

## Files written by one `ccx -i model > log.ccx 2>&1`

| file | content | exists when |
| --- | --- | --- |
| `log.ccx` | stdout: banner, equation counts, ` Job finished`, timing | always (your redirection) |
| `model.frd` | mesh + result blocks (DISP, STRESS, FORC, NDTEMP, FLUX, ...) | `*NODE FILE` / `*EL FILE` were requested |
| `model.dat` | text tables from `*NODE PRINT` / `*EL PRINT`; eigenvalue table | print requests were made |
| `model.sta` | one summary line per step/increment | always |
| `model.cvg` | convergence history (header only for linear static) | always |
| `model.vtu` | runner post-processing of `model.frd` (best effort) | after the run |

`.dat` is the high-precision QoI source: 7 significant digits, exact
integration-point values. `.frd` has 5 significant digits and
extrapolated/averaged nodal values; the runner also uses it for full-field
spatial comparison, so the deck must request the required fields (static
`U, RF` + `S`; steady heat `NT` + `HFL`; modal `U`). `.frd` is not a
high-precision QoI source - keep scalar QoIs in `.dat`.

## `.dat` block formats

Each block has a one-line title, then a blank line, then rows.

Displacements:

```text
 displacements (vx,vy,vz) for set TIP and time  0.1000000E+01
         181 -0.01434533  0.0001587498 -0.1905956
```

Forces (reaction forces):

```text
 forces (fx,fy,fz) for set FIXED and time  0.1000000E+01
           1  100.0000  1.234E-14  2.5E-01
```

Stresses (element, integration point, 6 components):

```text
 stresses (elem, integ.pnt.,sxx,syy,szz,sxy,sxz,syz) for set EALL and time  0.1000000E+01
         1   1  1.000000E+01  ...
```

Temperatures:

```text
 temperatures for set NALL and time  0.1000000E+01
           1  100.0000
```

Heat flux (note: ccx 2.21 prints `set` and the set name without a space):

```text
 heat flux (elem, integ.pnt.,qx,qy,qz) for setEALL and time  0.1000000E+01
         1   1  50.00000  ...
```

Eigenvalues / frequencies (modal step), in `model.dat`:

```text
 E I G E N V A L U E   O U T P U T

 MODE NO       EIGENVALUE                      FREQUENCY
                                    REAL PART (RAD/TIME)    (CYCLES/TIME)          IMAGINARY PART
       1   0.6478359E+10   0.8048826E+05   0.1281010E+05   0.0000000E+00
```

The frequency in **cycles per second (Hz)** is the next-to-last real column
(`0.1281010E+05` = 12810.1 Hz in this example); the column before it is
rad/s. The runner parses this table; you do not need to post-process it.

## Bounded verification commands

```bash
tail -n 20 log.ccx                       # look for " Job finished"
grep -m 5 '^\*ERROR' log.ccx             # fatal lines start at column 0
grep -c '^ -4' model.frd                 # >=1 result block
grep -m 5 'displacements' model.dat      # requested QoI tables present
grep -m 5 'temperatures' model.dat
ls -l model.frd model.dat model.sta model.cvg
```

## `.frd` caveats

- Results only exist if `*NODE FILE` / `*EL FILE` were requested.
- The runner compares whole fields: a missing required field (e.g. `S` for a
  static case, `HFL` for heat) fails the field check even if `.dat` QoIs pass.
- Values are nodal extrapolations/averages (5 digits); element data is
  printed with the element number, not the original integration point.
- `model.frd` can exist as a header-only few-byte file if the step produced no
  results (e.g. missing `*END STEP`) - absence of ` -4` blocks means failure.
- `.frd` header contains DATE/TIME/HOST and compiler strings: never compare
  or hash whole files.
- Do not read `model.frd` directly into context; the runner parses it for the
  field comparison and the `.dat` tables for QoIs.

## `model.sta` / `model.cvg`

`.sta` is a one-line-per-increment summary (`STEP  INC  ITRS  TOT TIME  ...`);
`.cvg` holds convergence history and is header-only for linear static. They
are audit evidence, not QoIs - do not edit them.
