# dsh-env-runtime

Runtime version manager for dsh-env-general.

- Install: download, optional SHA-256 check, `tar` extraction, binary verification; accepts exact versions, `18.x` prefixes, and `lts`/`latest`/`stable`/channel.
- Sources: Node official index, Go official index, Generic JSON/text. `priority` chooses the first source; failed index/download/checksum falls through to the next source with an aggregated error.
- Activate: rewrites `PATH` and `<RUNTIME>_HOME` in one scope through `envCore`.

Service name: `envRuntime`.
