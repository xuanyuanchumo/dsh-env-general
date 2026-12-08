# dsh-env-system

System providers for dsh-env-general.

- Windows: reads and writes `HKCU\Environment` and the machine environment key through `reg.exe`.
- POSIX: maintains a marked block in `~/.profile`.
- Writes are read back and verified; child-process environments can be sanitized.

Service name: `envSystem`.
