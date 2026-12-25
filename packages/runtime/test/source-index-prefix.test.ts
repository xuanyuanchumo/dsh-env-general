import { describe, expect, it } from "vitest";
import { SourceIndexStore, type SourceIndexHost } from "../src/source-index.js";
import type { RuntimeDoc } from "../src/types.js";

describe("SourceIndexStore.forgetSequences boundaries", () => {
  it("only drops sequence records whose source id matches at a separator boundary", () => {
    const doc = {
      indexSequences: {
        "node|foo|https://a.test/index.json|json|unsigned": { sequence: 1 },
        "node|foobar|https://b.test/index.json|json|unsigned": { sequence: 2 },
        "node|other|https://c.test/index.json|json|unsigned": { sequence: 3 },
        "python|foo|https://d.test/index.json|json|unsigned": { sequence: 4 },
      },
    } as unknown as RuntimeDoc;
    const host: SourceIndexHost = {
      config: { defaultMirror: "https://example.test", indexCacheMs: 0, indexTimeoutMs: 0 },
      document: () => doc,
      lock: async (_key, task) => task(),
      saveDocument: async () => {},
    };
    const store = new SourceIndexStore(host);

    store.forgetSequences("node", "foo");
    expect(Object.keys(doc.indexSequences ?? {}).sort()).toEqual([
      "node|foobar|https://b.test/index.json|json|unsigned",
      "node|other|https://c.test/index.json|json|unsigned",
      "python|foo|https://d.test/index.json|json|unsigned",
    ]);

    store.forgetSequences("node");
    expect(Object.keys(doc.indexSequences ?? {})).toEqual([
      "python|foo|https://d.test/index.json|json|unsigned",
    ]);
  });
});
