# dsh-env-tools

30 model-facing tools for dsh-env-general.

- `env_*` (17): list, get, set, unset, import, bundle, diff, apply, rollback, diagnose, journal, export, project, and four vault tools (`env_vault_set`, `env_vault_import`, `env_vault_remove`, `env_vault_list`).
- `runtime_*` (10): list, select, versions, install, remove, use, lock, job, add, detect.
- `source_*` (3): list, add, test.

Writes return a plan by default. Secret reveal requests `ctx.approval` and falls back to `confirmReveal`; vault values only store a `DSH_ENV_<SCOPE>_<KEY>` refId.
