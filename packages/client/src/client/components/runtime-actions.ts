// R43: runtime action modal registry composed from per-modal modules.
import type { Ui } from "../types.js";
import { createInstallModal } from "./runtime-install-modal.js";
import { createLockModal } from "./runtime-lock-modal.js";
import { createUseModal } from "./runtime-use-modal.js";

export function createRuntimeActions(ui: Ui) {
  return {
    InstallModal: createInstallModal(ui),
    UseModal: createUseModal(ui),
    LockModal: createLockModal(ui),
  };
}
