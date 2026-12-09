export default {
  build: {
    lib: {
      entry: "src/client/main.ts",
      name: "__DSH_ENV_CLIENT_BUNDLE__",
      formats: ["iife"],
      fileName: () => "dsh-env-client.bundle.js",
    },
    outDir: "lib/client-bundle",
    emptyOutDir: true,
    minify: false,
    target: "es2022",
    sourcemap: false,
  },
};
