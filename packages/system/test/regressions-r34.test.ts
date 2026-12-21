import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inspectManagedBlock, readPosix, writePosix } from "../src/index.js";

const temporary: string[] = [];
const BEGIN = "# >>> dsh-env-general >>>";
const END = "# <<< dsh-env-general <<<";

afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
});

describe("duplicate managed profile blocks (R34)", () => {
  it("merges every complete block in order and collapses them on write", async () => {
    const home = await mkdtemp(join(tmpdir(), "dsh-env-r34-profile-"));
    temporary.push(home);
    const file = join(home, ".profile");
    await writeFile(
      file,
      [
        "# top",
        BEGIN,
        "export A='one'",
        "export B='stale'",
        END,
        "# middle",
        BEGIN,
        "export A='two'",
        "export C='three'",
        END,
        "# bottom",
        "",
      ].join("\n"),
    );
    expect(await readPosix(file)).toEqual({ A: "two", B: "stale", C: "three" });

    await writePosix({ set: {}, unset: ["B"] }, file);
    const text = await readFile(file, "utf8");
    expect(await readPosix(file)).toEqual({ A: "two", C: "three" });
    expect(text.match(/dsh-env-general >>>/g)).toHaveLength(1);
    expect(text).not.toContain("export B=");
    expect(text).toContain("# top");
    expect(text).toContain("# middle");
    expect(text).toContain("# bottom");
  });

  it("starts a newly created profile with the managed block", async () => {
    const home = await mkdtemp(join(tmpdir(), "dsh-env-r34-new-"));
    temporary.push(home);
    const file = join(home, ".profile");
    await writePosix({ set: { FOO: "bar" }, unset: [] }, file);
    const text = await readFile(file, "utf8");
    expect(text.startsWith(`${BEGIN}\nexport FOO='bar'\n${END}`)).toBe(true);
    expect(await readPosix(file)).toEqual({ FOO: "bar" });
  });

  it("counts assignments across every complete managed block", () => {
    const text = [
      BEGIN,
      "export A='1'",
      END,
      "export OUTSIDE='x'",
      BEGIN,
      "set -gx B 2",
      "export C='3'",
      END,
    ].join("\n");
    expect(inspectManagedBlock(text)).toEqual({ managed: true, managedKeys: 3 });
    const unterminated = ["# <<< dsh-env-general <<<", "export A=1", BEGIN].join("\n");
    expect(inspectManagedBlock(unterminated)).toEqual({ managed: false, managedKeys: 0 });
  });
});
