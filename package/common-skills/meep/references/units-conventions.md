# Meep units and conventions

Meep works in dimensionless units: length in units of the lattice constant `a`,
time in units of `a / c`, and frequency in units of `c / a`. Results are
reported in these units unless the task states a physical scale.

## Frequency bins

`fcen` is the centre frequency and `df` the width of the source band. A flux
monitor with `nfreq` bins records `nfreq` equally spaced frequencies spanning
`fcen - df/2` to `fcen + df/2`; `mp.get_flux_freqs` returns them. Keep the
observables in the same order as these bins.

## Two and three dimensions

In two dimensions the fields are uniform in the invariant direction and the flux
is a power per unit length. In three dimensions the flux is a power. Ratios of
two fluxes with the same monitor geometry are dimensionless in both cases.

## Resolution

`resolution` is the number of pixels per unit length. It controls the accuracy
of the discretization and the cost of the run; it does not change the units of
the result.
