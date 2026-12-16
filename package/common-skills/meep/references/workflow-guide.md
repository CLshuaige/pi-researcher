# Per-observable workflow

## Transmission or reflection spectrum

1. Build the cell, materials and source at the stated settings.
2. Add a flux monitor normal to the propagation direction, spanning the cell.
3. Run the reference configuration (vacuum or unpatterned cell) and the structure
   configuration with identical monitor, resolution and run time.
4. Divide the structure spectrum by the reference spectrum bin by bin.
5. Check that the result stays within its physical range and that the spectrum is
   smooth apart from real interference features.

## Scattering cross-section

1. Close a flux box around the object, with faces normal to each axis.
2. Run the incident configuration once to record the reference fields.
3. In the structure run, subtract the incident contribution and integrate the
   outgoing flux.
4. Normalize by the incident intensity at the same frequencies.

## Resonance frequency and quality factor

1. Place a broadband source near the mode and a probe inside the cavity.
2. Record a field component long enough to see the decay.
3. Extract the complex frequency with `mp.Harminv` over a decay window that
   starts after the source has turned off.
4. Repeat at a second resolution or a longer run and report the converged values.

## Waveguide transmission

1. Launch the guided mode with an eigenmode source, or with a dipole placed so
   that it excites the mode.
2. Put a flux monitor in the waveguide after the section of interest.
3. Normalize by a monitor in a straight reference waveguide.
4. Check that the transmitted power is stable when the monitor is moved.
