// R43: scope chip bar renderer split from app.ts.
import type { ScopeView } from "./contracts.js";
import type { Ui } from "./types.js";

export interface ScopeChipsDeps {
  scopes: ScopeView[];
  scope: string;
  setScope: (value: string) => void;
  setError: (value: string) => void;
  setRevealed: (updater: any) => void;
  setFilter: (value: string) => void;
  setKindFilter: (value: string) => void;
}

export function renderScopeChips(ui: Ui, deps: ScopeChipsDeps) {
  const { h, scopeLabelOf } = ui;
  const { scopes, scope, setScope, setError, setRevealed, setFilter, setKindFilter } = deps;
  const scopeChips = h(
    "div",
    { className: "dsh-env-scopebar" },
    scopes.map((row: ScopeView) =>
      h(
        "button",
        {
          key: row.id,
          className: "dsh-env-scope" + (row.id === scope ? " active" : ""),
          "aria-pressed": row.id === scope,
          onClick: () => {
            setScope(row.id);
            setError("");
            setRevealed({});
            setFilter("");
            setKindFilter("all");
          },
          title: row.readOnly ? "只读作用域" : row.id,
        },
        scopeLabelOf(row.id),
        h("span", { className: "dsh-env-count" }, String(row.count ?? 0)),
      ),
    ),
  );
  return scopeChips;
}
