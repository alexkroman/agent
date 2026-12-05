---
"@alexkroman1/aai-cli": patch
---

`aai init --skip-install` scaffolds a project without installing its
dependencies, for a caller that installs them itself. The e2e suite uses it, so
it no longer runs an install against the real registry before installing from
its mock one.
