# Periodic boundaries and absorbing layers

## Bloch periodic boundaries

Set `k_point` on the simulation to make the pair of boundaries along an axis
periodic with the given Bloch wavevector. Normal incidence corresponds to a zero
`k_point`.

Use periodic boundaries only along the directions in which the structure repeats.
The remaining directions need an absorbing layer, otherwise the outgoing wave
returns and contaminates the spectrum.

## Absorbing layers

PML converts outgoing waves into absorbed ones. A layer that is too thin
reflects, especially at grazing incidence and at the low-frequency end of the
band; a layer that is too thick costs resolution. Check convergence by widening
the layer slightly.

## Periodic unit cells

With periodic boundaries the flux is per unit cell. Normalize by a reference
run of the same cell without the feature, and keep the monitor spanning the same
area. For oblique incidence, phase the source or use a `k_point` consistent with
the incident wave.
