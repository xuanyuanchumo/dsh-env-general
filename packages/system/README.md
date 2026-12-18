# dsh-env-system

System providers for dsh-env-general.

- Windows: reads and writes `HKCU\Environment` and the machine environment key through `reg.exe`; reads PowerShell 5.1/7 profiles and Git Bash rc in the read-only `shell` domain; optional controlled PowerShell shell sampling.
- POSIX: maintains a marked block in `~/.profile` and syncs existing bash/zsh/fish startup files (fish uses `set -gx` syntax); missing rc files are not created.
- Reads and writes are verified by read-back; child-process environments can be sanitized; Windows shell sampling uses a minimal child environment.

Service name: `envSystem`.
