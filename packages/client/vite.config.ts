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
      neverBundle: ["@deepseek-ai/cordis", "@deepseek-ai/schemastery"],
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: ["src/**/*.ts"],
      exclude: ["src/client/**"],
      thresholds: { statements: 95, branches: 86, functions: 96, lines: 94 },
    },
  },
};
