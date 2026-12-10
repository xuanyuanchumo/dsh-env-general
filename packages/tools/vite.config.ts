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
      neverBundle: [
        "@deepseek-ai/cordis",
        "@deepseek-ai/dsh-llm",
        "@deepseek-ai/dsh-tools",
        "@deepseek-ai/schemastery",
        "dsh-env-core",
        "dsh-env-runtime",
      ],
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: ["src/**/*.ts"],
      thresholds: { statements: 97, branches: 87, functions: 93, lines: 97 },
    },
  },
};
