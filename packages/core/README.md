# dsh-env-core

Six-scope environment engine for dsh-env-general.

- Scope chain: `sys → user → dshGlobal → profile → session → project`.
- Writes are staged as plans with diffs and revision checks.
- PATH is composed segment-wise and tracked by a per-scope ledger.
- State is stored through a KV unit when available, otherwise `state.json`.

Service name: `envCore`.
