# dsh-env-general

Composition layer for the unified environment and runtime manager.

Installing this package adds five profile layers through `cordis.patch.yml`:

1. `dsh-env-core` — six-scope environment engine, plans, snapshots, diagnostics, project globs, `${VAR}` interpolation.
2. `dsh-env-system` — Windows registry and POSIX shell providers, user/sys scope sync.
3. `dsh-env-runtime` — runtime discovery, user-selected families, explicit installs only, background jobs, custom runtime families, activation.
4. `dsh-env-tools` — 30 model-facing tools, vault refs and approval seam.
5. `dsh-env-client` — Web panel and loopback bridge.

```bash
dsh plugin --profile <name> add dsh-env-general
dsh --profile <name> --dump-config
```

The capability packages do not declare `dsh.bundle`; only this package does. They are `private` workspace packages and are not published separately. This package is the only public npm entry point; the five layers ship inside its `bundledDependencies`.
