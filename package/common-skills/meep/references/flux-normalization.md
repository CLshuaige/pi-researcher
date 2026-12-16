# Flux normalization

A flux monitor records the Poynting flux through a surface at every frequency
bin. Meep's flux values are already integrated over the monitor area, so a ratio
of two spectra with the same monitor geometry is directly meaningful.

## Reference run

When the observable is a ratio, run the same cell without the feature of
interest (no slab, no scatterer, straight waveguide) and keep the monitor
identical. The ratio cancels the source spectrum, the monitor area and the
numerical constants.

## Reflection

The reflected wave travels back towards the source, so a single monitor on the
source side sees both the incident and the reflected field. Separate them by
running the reference configuration and subtracting the complex DFT fields of
the two runs at the same bins before computing the flux. A time-gated
measurement (record the field, window the incident pulse out, transform the
remainder) is an alternative when the two pulses are separated in time.

## Scattering

For a scatterer, the outgoing flux is the flux of the total field minus the flux
of the incident field. Record the incident fields by running the same cell
without the object, then subtract the complex fields bin by bin and integrate
the result over the closed surface. Normalize by the incident intensity at the
same frequency.

## Units

In two dimensions the flux is a power per unit length (a width); in three
dimensions it is a power (an area). Keep the same convention in the numerator
and the denominator so the ratio stays dimensionless.
