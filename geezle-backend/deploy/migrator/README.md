# Minimal migration client

The candidate migrator is a one-shot Prisma CLI image. It installs only the
locked dependencies needed by `prisma migrate deploy` and the checked-in Prisma
config, rather than inheriting the backend build stage and its Jest/tooling
development dependencies. That keeps test-only `glob` out of the image.

The CLI is pinned to Prisma 7.10.1, within the backend's existing `^7.10.0`
range. `@prisma/config` 7.10.1 pins `effect` 3.20.0, which is affected by
GHSA-7589-6fvf-x4pw; the scoped manifest override pins the compatible patched
`effect` 3.22.1. The separate lockfile records the complete CLI dependency
tree. The application dependency manifest and generated client remain unchanged.

`DS-0026` (“No HEALTHCHECK defined”) remains visible for this one-shot job. Its
exit status is the migration outcome; a Docker health probe would not report
the migration result. The existing time-bounded scan-policy disposition remains
in force and must be re-reviewed by its recorded review date.
