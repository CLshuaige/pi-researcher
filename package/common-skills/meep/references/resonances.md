# Resonances and quality factors

A resonance appears as a peak in the spectrum, or as a decaying oscillation in
the time domain. The complex frequency `f = f_r + i f_i` carries both the
position and the width.

## Extraction

1. Excite the mode with a broadband source; a dipole near the antinode works
   well.
2. Record a field component at a point inside the cavity for a long time.
3. Run `mp.Harminv` over a window that starts after the source has decayed, so
   the signal is a free oscillation.
4. Report `f_r` and `Q = f_r / (2 |f_i|)`.

## Convergence

`Q` is sensitive to resolution, to the absorbing layer, and to the length of the
recorded signal. Repeat the extraction at a higher resolution and with a longer
run; report the value once it stops changing, and state the variation you saw.

## Common pitfalls

- A window that still contains the source gives a biased frequency.
- Too short a signal makes `Q` too small.
- A cavity that radiates into a poorly absorbing layer has a lowered `Q`.
