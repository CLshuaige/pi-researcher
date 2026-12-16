# Failure patterns and fixes

## "Source width > cell width"

A source or flux region has an infinite extent in a direction where the cell is
finite. Give both of them a finite span in every dimension.

## Fields diverge or become NaN

Usually the resolution is too low for the material contrast, or a material
overlaps a boundary in an inconsistent way. Increase the resolution, check the
geometry, and check that the source amplitude is reasonable.

## Noisy spectrum at the band edges

The Gaussian source has little power there. Widen the source spectrum relative
to the band, extend the run, or accept the noisier bins.

## Flux does not decay

The absorbing layer is too thin or absent in a direction that radiates, or the
structure traps the field. Widen the absorbing layer and run longer.

## Harminv returns no modes or unstable modes

The signal is too short, still contains the source, or the mode is not excited.
Move the probe, extend the recording, and start the window after the source.

## Out of memory

The cost grows with the cell volume and with resolution. Reduce the cell, lower
the resolution outside the region of interest, or use symmetry when the
structure allows it.
