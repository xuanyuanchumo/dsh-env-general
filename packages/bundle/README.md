# dsh-env-general

Composition layer for the unified environment and runtime manager.

Installing this package adds four profile layers through `cordis.patch.yml`:

1. `dsh-env-core` — six-scope environment engine, plans, snapshots, diagnostics.
2. `dsh-env-system` — Windows registry and POSIX shell providers.
3. `dsh-env-runtime` — runtime version discovery, download and activation.
4. `dsh-env-tools` — 18 model-facing tools.

```bash
dsh plugin --profile <name> add dsh-env-general
dsh --profile <name> --dump-config
```

The capability packages do not declare `dsh.bundle`; only this package does.
