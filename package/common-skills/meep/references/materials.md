# Materials in Meep

Meep describes materials with `mp.Medium`. The most common forms are:

```python
mp.Medium(index=n)                      # lossless, non-magnetic
mp.Medium(epsilon=eps)                  # lossless relative permittivity
mp.Medium(epsilon=eps, D_conductivity=sigma)   # lossy conductor
```

## Lossless dielectrics

`index` and `epsilon` are equivalent for non-magnetic media (`epsilon = n**2`).
Anisotropy is set with `epsilon_diag` / `epsilon_offdiag`; a frequency-dependent
response is set with `E_susceptibilities` (Lorentz, Drude, Debye models).

## Lossy media and conductivity

You cannot give Meep a constant complex permittivity. The supported way to add
absorption is a frequency-independent electric conductivity `sigma`, which Meep
interprets as

    epsilon(omega) = epsilon_real * (1 + 1j * sigma / omega),   omega = 2*pi*f

so the imaginary part falls off as `1/f` and the loss tangent
`tan(delta) = eps'' / eps' = sigma / omega` is largest at low frequency. The
conversion to hit a target imaginary part `eps_target` at a centre frequency
`f0` is

    sigma = 2*pi*f0*eps_target / epsilon_real

A positive `sigma` absorbs; the sign convention is fixed by Meep (do not try to
negate it). Because the loss is dispersive, any analytic reference used to
validate the run must use the same `1/f` model, not a constant complex index.

## Dispersive media

Lorentz and Drude susceptibilities are fitted from material data with
`mp.LorentzianSusceptibility` / `mp.DrudeSusceptibility`; a fit is only valid
inside the fitted band. Verify a fit by comparing the material's
`epsilon(freq)` against the measured data before trusting a broadband result.

## Practical checks

- Confirm that the structure you built has the intended material where you
  expect it (for example with a material function or by probing the fields).
- Keep the absorbing layer outside the region of interest; a lossy medium inside
  the PML adds absorption that is easy to mistake for physics.
- Lossy runs need the same reference normalization as lossless ones: run the
  empty cell with identical monitors first.
