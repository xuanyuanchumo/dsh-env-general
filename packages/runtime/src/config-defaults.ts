// R43: built-in runtime specifications and default sources.
import { join } from "node:path";
import { defaultDataDir } from "dsh-env-core";
import type { RuntimeSpec, SourceSpec } from "./types.js";
import { EXE, WINDOWS } from "./platform.js";

export function defaultRuntimes(dataDir?: string): RuntimeSpec[] {
  const home = dataDir ?? defaultDataDir();
  const adoptOs = WINDOWS ? "windows" : process.platform === "darwin" ? "mac" : "linux";
  const adoptArch = process.arch === "arm64" ? "aarch64" : "x64";
  const adoptium = (feature: number): SourceSpec => ({
    id: `java-${feature}`,
    kind: "official",
    url: `https://api.adoptium.net/v3/assets/latest/${feature}/hotspot?architecture=${adoptArch}&image_type=jdk&os=${adoptOs}&vendor=eclipse`,
    format: "adoptium",
  });
  return [
    {
      id: "node",
      displayName: "Node.js",
      adapter: "auto",
      envKey: "NODE_HOME",
      root: join(home, "runtimes", "node"),
      binSubdir: WINDOWS ? "" : "bin",
      exe: `node${EXE}`,
      versionArgs: ["--version"],
      sources: [
        {
          id: "node-official",
          kind: "official",
          url: "https://nodejs.org/dist/index.json",
          format: "node",
        },
      ],
    },
    {
      id: "npm",
      displayName: "npm",
      adapter: "native",
      envKey: "NPM_HOME",
      root: join(home, "runtimes", "npm"),
      binSubdir: "",
      exe: WINDOWS ? "npm.cmd" : "npm",
      versionArgs: ["--version"],
      // Package-manager shims must stay ahead of the Node segment so switching
      // npm does not get shadowed by the npm bundled in the active Node.
      pathPriority: 100,
      launchers: [
        { name: "npm", script: "bin/npm-cli.js" },
        { name: "npx", script: "bin/npx-cli.js" },
      ],
      sources: [
        {
          id: "npm-registry",
          kind: "official",
          url: "https://registry.npmjs.org/npm",
          format: "npm",
        },
      ],
    },
    {
      id: "pnpm",
      displayName: "pnpm",
      adapter: "native",
      envKey: "PNPM_HOME",
      root: join(home, "runtimes", "pnpm"),
      binSubdir: "",
      exe: WINDOWS ? "pnpm.cmd" : "pnpm",
      versionArgs: ["--version"],
      pathPriority: 100,
      launchers: [
        { name: "pnpm", script: "bin/pnpm.mjs" },
        { name: "pnpx", script: "bin/pnpx.mjs" },
        { name: "pn", script: "bin/pnpm.mjs" },
        { name: "pnx", script: "bin/pnpx.mjs" },
      ],
      sources: [
        {
          id: "pnpm-registry",
          kind: "official",
          url: "https://registry.npmjs.org/pnpm",
          format: "npm",
        },
      ],
    },
    {
      id: "python",
      displayName: "Python",
      adapter: "auto",
      envKey: "PYTHON_HOME",
      root: join(home, "runtimes", "python"),
      binSubdir: WINDOWS ? "" : "bin",
      exe: WINDOWS ? "python.exe" : "python3",
      versionArgs: ["--version"],
      // Windows embeddable installs commonly use `python310` / `python27`
      // instead of full semver directory names; probe the binary for the exact
      // patch when the name is not enough.
      probeUnknown: true,
      // Windows keeps pip and console scripts in `Scripts`; POSIX installs the
      // interpreter in `bin`. Both segments are expressed through the home
      // variable so a switch never leaves an absolute install path on PATH.
      pathSegments: WINDOWS ? ["{env}", "{env}/Scripts"] : ["{env}/{bin}"],
      sources: [
        {
          id: "python-standalone",
          kind: "official",
          // python-build-standalone publishes relocatable CPython builds with
          // pip bundled for Windows, macOS and Linux; the single release object
          // keeps the index payload small enough for slow networks.
          url: "https://api.github.com/repos/astral-sh/python-build-standalone/releases/latest",
          format: "python",
        },
      ],
    },
    {
      id: "java",
      displayName: "Java (Temurin JDK)",
      adapter: "auto",
      envKey: "JAVA_HOME",
      root: join(home, "runtimes", "java"),
      binSubdir: "bin",
      exe: `java${EXE}`,
      versionArgs: ["-version"],
      // `jdk-17` is a common vendor folder name and has no patch number. Probe
      // for a full version first; if the JDK still reports only `17`, the
      // family parser canonicalizes it to 17.0.0.
      probeUnknown: true,
      sources: [8, 17, 21, 25].map(adoptium),
    },
    {
      id: "maven",
      displayName: "Maven",
      adapter: "native",
      envKey: "MAVEN_HOME",
      root: join(home, "runtimes", "maven"),
      binSubdir: "bin",
      exe: WINDOWS ? "mvn.cmd" : "mvn",
      versionArgs: ["--version"],
      // M2_HOME is still read by older Maven wrappers and IDE integrations;
      // MAVEN_HOME remains the primary home variable.
      env: [{ key: "M2_HOME", value: "{home}" }],
      sources: [
        {
          id: "maven-central",
          kind: "official",
          url: "https://repo.maven.apache.org/maven2/org/apache/maven/apache-maven/maven-metadata.xml",
          format: "maven",
        },
      ],
    },
    {
      id: "gradle",
      displayName: "Gradle",
      adapter: "native",
      envKey: "GRADLE_HOME",
      root: join(home, "runtimes", "gradle"),
      binSubdir: "bin",
      exe: WINDOWS ? "gradle.bat" : "gradle",
      versionArgs: ["--version"],
      sources: [
        {
          id: "gradle-services",
          kind: "official",
          url: "https://services.gradle.org/versions/all",
          format: "gradle",
        },
      ],
    },
    {
      id: "go",
      displayName: "Go",
      adapter: "auto",
      envKey: "GO_HOME",
      root: join(home, "runtimes", "go"),
      binSubdir: "bin",
      exe: `go${EXE}`,
      versionArgs: ["version"],
      probeUnknown: true,
      // GOROOT is what editors and build tools read; the `go` command itself
      // can infer it from the executable path, but external integrations often
      // do not. Built-in home variables follow the `<TOOL>_HOME` convention
      // (R27), while GOROOT stays as the ecosystem compatibility variable.
      env: [{ key: "GOROOT", value: "{home}" }],
      sources: [
        { id: "go-official", kind: "official", url: "https://go.dev/dl/?mode=json", format: "go" },
      ],
    },
    {
      id: "rust",
      displayName: "Rust",
      adapter: "auto",
      envKey: "RUST_HOME",
      root: join(home, "runtimes", "rust"),
      binSubdir: "bin",
      exe: `rustc${EXE}`,
      versionArgs: ["--version"],
      // rustup installs toolchain binaries under the toolchain root and keeps
      // the `rustup` proxy plus cargo subcommands in CARGO_HOME/bin. Both
      // directories matter: the first runs rustc/cargo, the second exposes
      // rustup and `cargo <subcommand>`.
      pathSegments: ["{env}/{bin}", "{env:CARGO_HOME}/{bin}"],
      sources: [],
    },
  ];
}
