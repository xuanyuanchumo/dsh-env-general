// R43: overview customize panel split from overview.ts.
import { moveListItem } from "../ui-prefs.js";
import type { OverviewMetricId, OverviewSectionId } from "../ui-prefs.js";

const OVERVIEW_ALL_METRICS: OverviewMetricId[] = [
  "effective",
  "runtimes",
  "system",
  "diagnostics",
  "snapshots",
];
const OVERVIEW_ALL_SECTIONS: OverviewSectionId[] = [
  "runtimes",
  "projects",
  "jobs",
  "diagnostics",
  "journal",
];

export interface OverviewCustomizeProps {
  ui: { h: any };
  customizeOpen: any;
  setCustomizeOpen: any;
  resetOverviewPrefs: any;
  overviewPrefs: any;
  updateOverview: any;
  toggleMetric: any;
  toggleSection: any;
  metricLabel: any;
  sectionLabel: any;
}

export function renderOverviewCustomizePanel(props: OverviewCustomizeProps) {
  const { h } = props.ui;
  const {
    customizeOpen,
    setCustomizeOpen,
    resetOverviewPrefs,
    overviewPrefs,
    updateOverview,
    toggleMetric,
    toggleSection,
    metricLabel,
    sectionLabel,
  } = props;
  const customizeRow = (
    key: string,
    label: string,
    visible: boolean,
    index: number,
    total: number,
    onToggle: () => void,
    onMove: (delta: number) => void,
  ) =>
    h(
      "div",
      { className: "dsh-env-customize-row", key },
      h(
        "label",
        { className: "dsh-env-check" },
        h("input", { type: "checkbox", checked: visible, onChange: onToggle }),
        label,
      ),
      h(
        "div",
        { className: "dsh-env-customize-actions" },
        h(
          "button",
          {
            className: "dsh-env-btn ghost",
            type: "button",
            title: "上移",
            "aria-label": "上移",
            disabled: index <= 0,
            onClick: () => onMove(-1),
          },
          "↑",
        ),
        h(
          "button",
          {
            className: "dsh-env-btn ghost",
            type: "button",
            title: "下移",
            "aria-label": "下移",
            disabled: index >= total - 1,
            onClick: () => onMove(1),
          },
          "↓",
        ),
      ),
    );

  const customizePanel = customizeOpen
    ? h(
        "div",
        { className: "dsh-env-customize" },
        h(
          "div",
          { className: "dsh-env-customize-head" },
          h("div", { className: "dsh-env-section-title" }, "总览界面自定义"),
          h(
            "div",
            { className: "dsh-env-customize-actions" },
            h(
              "button",
              {
                className: "dsh-env-link",
                type: "button",
                onClick: () => resetOverviewPrefs(),
              },
              "恢复默认",
            ),
            h(
              "button",
              {
                className: "dsh-env-link",
                type: "button",
                onClick: () => setCustomizeOpen(false),
              },
              "完成",
            ),
          ),
        ),
        h(
          "label",
          { className: "dsh-env-check", style: { marginBottom: "10px" } },
          h("input", {
            type: "checkbox",
            checked: overviewPrefs.compact,
            onChange: (event: any) => updateOverview({ compact: event.target.checked }),
          }),
          "紧凑模式",
        ),
        h(
          "div",
          { className: "dsh-env-customize-group" },
          h("div", { className: "dsh-env-customize-label" }, "指标卡片"),
          overviewPrefs.metrics.map((id: any, index: any) =>
            customizeRow(
              "metric-" + id,
              metricLabel[id],
              true,
              index,
              overviewPrefs.metrics.length,
              () => toggleMetric(id),
              (delta) =>
                updateOverview({
                  metrics: moveListItem(overviewPrefs.metrics, index, delta),
                }),
            ),
          ),
          OVERVIEW_ALL_METRICS.filter((id) => !overviewPrefs.metrics.includes(id)).map((id) =>
            customizeRow(
              "metric-" + id,
              metricLabel[id],
              false,
              0,
              1,
              () => toggleMetric(id),
              () => {},
            ),
          ),
        ),
        h(
          "div",
          { className: "dsh-env-customize-group" },
          h("div", { className: "dsh-env-customize-label" }, "显示分区"),
          overviewPrefs.sections.map((id: any, index: any) =>
            customizeRow(
              "section-" + id,
              sectionLabel[id],
              true,
              index,
              overviewPrefs.sections.length,
              () => toggleSection(id),
              (delta) =>
                updateOverview({
                  sections: moveListItem(overviewPrefs.sections, index, delta),
                }),
            ),
          ),
          OVERVIEW_ALL_SECTIONS.filter((id) => !overviewPrefs.sections.includes(id)).map((id) =>
            customizeRow(
              "section-" + id,
              sectionLabel[id],
              false,
              0,
              1,
              () => toggleSection(id),
              () => {},
            ),
          ),
        ),
      )
    : null;
  return customizePanel;
}
