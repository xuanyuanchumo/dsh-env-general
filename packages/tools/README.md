# dsh-env-tools

18 model-facing tools for dsh-env-general.

- `env_*` (9): list, get, set, unset, diff, apply, rollback, diagnose, export.
- `runtime_*` (6): list, versions, install, remove, use, detect.
- `source_*` (3): list, add, test.

Writes return a plan by default. Secret reveal requires `confirmReveal`.
