// R43: runtime editor modal registry composed from per-modal modules.
import type { Ui } from "../types.js";
import { createRuntimeAddModal } from "./runtime-add-modal.js";
import { createRuntimeRootModal } from "./runtime-root-modal.js";
import { createRuntimeSelectModal } from "./runtime-select-modal.js";

export function createRuntimeEditor(ui: Ui) {
  return {
    RuntimeSelectModal: createRuntimeSelectModal(ui),
    RuntimeAddModal: createRuntimeAddModal(ui),
    RuntimeRootModal: createRuntimeRootModal(ui),
  };
}
