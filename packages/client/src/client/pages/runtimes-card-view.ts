// R43: runtime page card renderer split from runtimes.ts.
import { errorText } from "../types.js";
import { sameUiPath } from "../runtime-paths.js";

export interface RuntimeCardUi {
  h: any;
  icon: any;
  badge: any;
  t: any;
}

export interface RuntimeCardContext {
  activeOf: any;
  activeSourceLabel: any;
  activeSourceTitle: any;
  updateBadge: any;
  openVersions: any;
  openInstall: any;
  openLock: any;
  openUse: any;
  setModal: any;
  planDone: any;
  callTool: any;
  notify: any;
  probing: any;
  probingRef: any;
  setProbing: any;
}

export function renderRuntimeCard(ui: RuntimeCardUi, ctx: RuntimeCardContext, row: any) {
  const { h, icon, badge, t } = ui;
  const {
    activeOf,
    activeSourceLabel,
    activeSourceTitle,
    updateBadge,
    openVersions,
    openInstall,
    openLock,
    openUse,
    setModal,
    planDone,
    callTool,
    notify,
    probing,
    probingRef,
    setProbing,
  } = ctx;
  const activeVersion = activeOf(row);
  const installed: string[] = Array.isArray(row.installed) ? row.installed : [];
  const orderedInstalled =
    activeVersion && installed.includes(activeVersion)
      ? [activeVersion, ...installed.filter((item) => item !== activeVersion)]
      : installed;
  const adapter = row.adapter || "native";
  const nativeInstalled: string[] = Array.isArray(row.nativeInstalled) ? row.nativeInstalled : [];
  const showNativeRoot =
    adapter !== "native" && row.nativeRoot && !sameUiPath(row.nativeRoot, row.root);
  const extraKeys = (row.env || []).map((item: any) => item.key);
  const launcherNames = (row.launchers || []).map((item: any) => item.name);
  const sourceCount = (row.sources || []).length;
  return h(
    "div",
    {
      className: "dsh-env-runtime" + (activeVersion ? " has-active" : ""),
      key: row.id,
      "data-runtime-id": row.id,
    },
    h(
      "div",
      { className: "dsh-env-runtime-head" },
      h(
        "div",
        { className: "dsh-env-runtime-title" },
        h(
          "div",
          { className: "dsh-env-runtime-name" },
          h("span", { className: "dsh-env-runtime-title-text" }, row.displayName || row.id),
          row.displayName && row.displayName !== row.id
            ? h("code", { className: "dsh-env-runtime-id", title: "运行时 ID" }, row.id)
            : null,
          badge(adapter, "path"),
          row.selected === false ? badge("未选", "path") : null,
          row.custom ? badge("自定义", "path") : null,
          row.rootOverride ? badge("根已覆盖", "path") : null,
          row.envKeyOverride ? badge("变量已覆盖", "path") : null,
          row.adapterOverride ? badge("安装方式已覆盖", "path") : null,
          row.locked ? badge(`锁定 ${row.locked}`, "lock") : null,
          updateBadge(row),
        ),
        h(
          "div",
          { className: "dsh-env-runtime-root-line" },
          h("span", { className: "dsh-env-runtime-field-label" }, "根"),
          h(
            "code",
            {
              className: "dsh-env-runtime-root",
              title: row.root || "未探测到根目录",
            },
            row.root || "未探测到根目录",
          ),
        ),
        showNativeRoot
          ? h(
              "div",
              { className: "dsh-env-runtime-root-line" },
              h("span", { className: "dsh-env-runtime-field-label" }, "回退"),
              h(
                "code",
                { className: "dsh-env-runtime-root", title: row.nativeRoot },
                row.nativeRoot,
              ),
              nativeInstalled.length
                ? h(
                    "span",
                    { className: "dsh-env-runtime-inline-note" },
                    t("runtimes.nativeVersionCount", {
                      count: nativeInstalled.length,
                    }),
                  )
                : null,
            )
          : null,
        h(
          "div",
          { className: "dsh-env-runtime-tags" },
          h(
            "span",
            {
              className: "dsh-env-runtime-tag",
              title: "激活时写入的 Home 环境变量",
            },
            h("span", { className: "dsh-env-runtime-tag-label" }, "环境变量"),
            h("code", { className: "dsh-env-runtime-tag-value" }, row.envKey || "—"),
            row.envKeyOverride && row.defaultEnvKey
              ? h(
                  "span",
                  { className: "dsh-env-runtime-tag-note" },
                  t("runtimes.defaultEnvKeyNote", { envKey: row.defaultEnvKey }),
                )
              : null,
          ),
          extraKeys.length
            ? h(
                "span",
                {
                  className: "dsh-env-runtime-tag",
                  title: "激活时同时写入的附加变量",
                },
                h("span", { className: "dsh-env-runtime-tag-label" }, "附加"),
                h("span", { className: "dsh-env-runtime-tag-value" }, extraKeys.join(" / ")),
              )
            : null,
          launcherNames.length
            ? h(
                "span",
                { className: "dsh-env-runtime-tag", title: "安装后生成的命令入口" },
                h("span", { className: "dsh-env-runtime-tag-label" }, "命令"),
                h("span", { className: "dsh-env-runtime-tag-value" }, launcherNames.join(" / ")),
              )
            : null,
          Number(row.pathPriority) > 0
            ? h(
                "span",
                { className: "dsh-env-runtime-tag", title: "受管 PATH 顺序权重" },
                h("span", { className: "dsh-env-runtime-tag-label" }, "PATH 优先"),
                h("span", { className: "dsh-env-runtime-tag-value" }, String(row.pathPriority)),
              )
            : null,
          h(
            "span",
            { className: "dsh-env-runtime-tag", title: "远端版本索引源数量" },
            h("span", { className: "dsh-env-runtime-tag-label" }, "版本源"),
            h(
              "span",
              { className: "dsh-env-runtime-tag-value" },
              sourceCount ? String(sourceCount) : "无远端",
            ),
          ),
        ),
      ),
    ),
    h(
      "div",
      { className: "dsh-env-runtime-version-panel" },
      h(
        "div",
        { className: "dsh-env-runtime-version-head" },
        h("span", { className: "dsh-env-runtime-version-label" }, "当前版本"),
        activeVersion
          ? h(
              "span",
              {
                className: "dsh-env-runtime-active",
                title: activeSourceTitle(),
              },
              h("span", { className: "dsh-env-runtime-active-version" }, activeVersion),
              h("span", { className: "dsh-env-runtime-active-source" }, activeSourceLabel()),
            )
          : h("span", { className: "dsh-env-runtime-inactive" }, "尚未激活"),
        h(
          "button",
          {
            className: "dsh-env-btn",
            type: "button",
            onClick: () => openUse(row),
            disabled: !installed.length,
            title: installed.length ? "选择并切换版本" : "请先安装版本",
          },
          "使用版本",
        ),
      ),
      installed.length
        ? h(
            "div",
            { className: "dsh-env-runtime-installed" },
            h(
              "div",
              { className: "dsh-env-runtime-installed-label" },
              "已安装",
              h("span", { className: "dsh-env-count" }, String(installed.length)),
              h("span", { className: "dsh-env-runtime-inline-note" }, "点击版本可直接切换"),
            ),
            h(
              "div",
              { className: "dsh-env-chips dsh-env-version-chips" },
              orderedInstalled.map((version: string) => {
                const isActive = activeVersion === version;
                const builtinFallback = adapter !== "native" && nativeInstalled.includes(version);
                return h(
                  "button",
                  {
                    className: "dsh-env-chip dsh-env-version-chip" + (isActive ? " active" : ""),
                    key: version,
                    type: "button",
                    "aria-pressed": isActive,
                    title: isActive
                      ? t("runtimes.activeChipTitle", { version })
                      : builtinFallback
                        ? "位于内置下载/回退根，点击使用此版本"
                        : row.locked === version
                          ? "已锁定版本，点击使用此版本"
                          : "点击使用此版本",
                    onClick: () => openUse(row, version),
                  },
                  version,
                  isActive ? h("span", { className: "dsh-env-chip-tag active" }, "当前") : null,
                  builtinFallback ? h("span", { className: "dsh-env-chip-tag" }, "内置") : null,
                );
              }),
            ),
          )
        : h(
            "div",
            { className: "dsh-env-runtime-installed-empty" },
            h("span", { className: "dsh-env-muted" }, "尚未安装任何版本"),
            h(
              "button",
              {
                className: "dsh-env-link",
                type: "button",
                onClick: () => openInstall(row.id),
              },
              "安装版本",
            ),
          ),
    ),
    h(
      "div",
      { className: "dsh-env-runtime-actionsbar" },
      h(
        "div",
        { className: "dsh-env-card-actions" },
        h(
          "button",
          {
            className: "dsh-env-btn ghost",
            type: "button",
            onClick: () => openVersions(row.id),
          },
          "版本",
        ),
        h(
          "button",
          {
            className: "dsh-env-btn ghost",
            type: "button",
            onClick: () => openInstall(row.id),
          },
          "安装",
        ),
        h(
          "button",
          {
            className: "dsh-env-btn ghost",
            type: "button",
            onClick: () => setModal({ kind: "version-sources", runtimeId: row.id }),
          },
          "源",
        ),
        !row.custom
          ? h(
              "button",
              {
                className: "dsh-env-btn ghost",
                type: "button",
                onClick: () => setModal({ kind: "runtime-root", row }),
                title: "配置安装根、安装方式与 Home 环境变量；外部管理器族也支持只读扫描根",
              },
              "安装根",
            )
          : null,
      ),
      h(
        "details",
        { className: "dsh-env-more" },
        h("summary", null, "更多"),
        h(
          "div",
          { className: "dsh-env-more-actions" },
          h(
            "button",
            {
              className: "dsh-env-btn ghost",
              type: "button",
              onClick: () => openLock(row),
              disabled: !installed.length,
              title: row.locked ? `已锁定 ${row.locked}` : "锁定版本",
            },
            icon("lock", 12),
            row.locked ? "解锁" : "锁定",
          ),
          h(
            "button",
            {
              className: "dsh-env-btn ghost",
              type: "button",
              onClick: async () => {
                if (probingRef.current) return;
                probingRef.current = row.id;
                setProbing(row.id);
                try {
                  const detected = await callTool("runtime_detect", {
                    runtimeId: row.id,
                  });
                  notify(detected.found ? `检测到 ${detected.found}` : "未检测到可执行文件");
                } catch (reason) {
                  notify(errorText(reason), "error");
                } finally {
                  probingRef.current = "";
                  setProbing("");
                }
              },
              disabled: Boolean(probing),
            },
            probing === row.id ? h("span", { className: "dsh-env-spin" }) : null,
            "探测",
          ),
          row.custom
            ? h(
                "button",
                {
                  className: "dsh-env-btn ghost",
                  type: "button",
                  onClick: () => setModal({ kind: "runtime-add", initial: row }),
                },
                "编辑",
              )
            : null,
          row.custom
            ? h(
                "button",
                {
                  className: "dsh-env-btn ghost danger",
                  type: "button",
                  onClick: () =>
                    setModal({
                      kind: "confirm",
                      title: `注销 ${row.id}`,
                      message: installed.length
                        ? t("runtimes.unregisterWithInstalled", {
                            count: installed.length,
                          })
                        : "注销后不再管理该族，已写入的 PATH 需要单独切换。",
                      confirmLabel: "注销",
                      danger: true,
                      onConfirm: async () => {
                        await callTool("runtime_unregister", {
                          runtimeId: row.id,
                          force: installed.length > 0,
                        });
                        planDone(`已注销 ${row.id}`);
                      },
                    }),
                },
                "注销",
              )
            : null,
        ),
      ),
    ),
  );
}
