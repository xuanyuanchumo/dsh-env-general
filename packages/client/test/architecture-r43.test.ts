import { describe, expect, it } from "vitest";
import { MESSAGES } from "../src/client/i18n.js";
import { EN_MESSAGES } from "../src/client/i18n-en.js";
import { ZH_MESSAGES } from "../src/client/i18n-zh.js";
import { TEXT_EN } from "../src/client/text.js";
import { TEXT_EN_BASE } from "../src/client/text-en-base.js";
import { TEXT_EN_2 } from "../src/client/text-en-2.js";
import { TEXT_EN_3 } from "../src/client/text-en-3.js";
import { TEXT_EN_4 } from "../src/client/text-en-4.js";
import { TEXT_EXTRA } from "../src/client/text-more.js";
import * as views from "../src/views.js";
import * as viewsMachine from "../src/views-machine.js";
import * as sources from "../src/client/components/runtime-sources.js";
import * as signatureFields from "../src/client/components/runtime-signature-fields.js";

describe("R43 client module boundaries", () => {
  it("keeps i18n dictionaries and text catalog assembled from split modules", () => {
    expect(MESSAGES.zh).toBe(ZH_MESSAGES);
    expect(MESSAGES.en).toBe(EN_MESSAGES);
    const expected = {
      ...TEXT_EN_BASE,
      ...TEXT_EN_2,
      ...TEXT_EN_3,
      ...TEXT_EXTRA,
      ...TEXT_EN_4,
    };
    expect(TEXT_EN).toEqual(expected);
    expect(Object.keys(TEXT_EN).length).toBeGreaterThan(0);
  });

  it("keeps views and runtime sources compatibility re-exports bound to split modules", () => {
    expect(views.documentStamp).toBe(viewsMachine.documentStamp);
    expect(views.buildMachineStatus).toBe(viewsMachine.buildMachineStatus);
    expect(sources.cleanSignatureKeys).toBe(signatureFields.cleanSignatureKeys);
    expect(sources.signatureKeyCount).toBe(signatureFields.signatureKeyCount);
  });
});
