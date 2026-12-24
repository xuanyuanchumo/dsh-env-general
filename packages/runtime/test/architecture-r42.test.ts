import { describe, expect, it } from "vitest";
import * as archive from "../src/archive.js";
import * as download from "../src/download.js";
import * as downloadErrors from "../src/download-errors.js";

describe("R42 runtime module boundaries", () => {
  it("keeps download compatibility re-exports bound to the split modules", () => {
    expect(download.extractArchive).toBe(archive.extractArchive);
    expect(download.assertSafeEntryName).toBe(archive.assertSafeEntryName);
    expect(download.assertContainedSymlinks).toBe(archive.assertContainedSymlinks);
    expect(download.symlinkEscapes).toBe(archive.symlinkEscapes);
    expect(download.isDiskFullError).toBe(downloadErrors.isDiskFullError);
    expect(download.isFatalTransferError).toBe(downloadErrors.isFatalTransferError);
    expect(download.localWriteError).toBe(downloadErrors.localWriteError);
  });
});
