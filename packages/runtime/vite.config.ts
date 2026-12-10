export default {
  pack: {
    entry: ["src/index.ts"],
    format: ["esm"],
    platform: "node",
    target: "node24",
    outDir: "lib",
    outExtensions: () => ({ js: ".js", dts: ".d.ts" }),
    dts: false,
    deps: {
      neverBundle: ["@deepseek-ai/cordis", "@deepseek-ai/schemastery", "dsh-env-core"],
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    testTimeout: 20_000,
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: ["src/**/*.ts"],
      thresholds: { statements: 95, branches: 89, functions: 94, lines: 95 },
    },
  },
};
