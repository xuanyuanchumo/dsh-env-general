import type { AnyProps, Ui } from "../types.js";
import { errorText } from "../types.js";

export function createProjectModal(ui: Ui) {
  const { React, h, useState, callTool, Modal } = ui;

  function ProjectModal(props: AnyProps) {
    const { onClose, onDone, onPreview } = props;
    const [name, setName] = useState("");
    const [origin, setOrigin] = useState("");
    const [globs, setGlobs] = useState("");
    const [busy, setBusy] = useState<"" | "save" | "activate">("");
    const busyRef = React.useRef(false);
    const [error, setError] = useState("");
    const submit = async () => {
      if (busyRef.current) return;
      if (!name.trim() || !origin.trim()) {
        setError("项目名与根目录都不能为空");
        return;
      }
      busyRef.current = true;
      setBusy("save");
      setError("");
      try {
        await callTool("env_project", {
          action: "bind",
          name: name.trim(),
          origin: origin.trim(),
          globs: globs
            .split(/[\n,]+/u)
            .map((row: string) => row.trim())
            .filter(Boolean),
        });
        onDone(`已绑定项目 ${name.trim()}`);
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        busyRef.current = false;
        setBusy("");
      }
    };
    const activate = async () => {
      if (busyRef.current) return;
      if (!origin.trim()) {
        setError("请先填写根目录，再读取 .dshenv.toml");
        return;
      }
      busyRef.current = true;
      setBusy("activate");
      setError("");
      try {
        const preview = await callTool("env_project", {
          action: "preview",
          cwd: origin.trim(),
        });
        if (!preview?.found) {
          setError(`未在 ${origin.trim()} 找到 .dshenv.toml`);
          return;
        }
        if (typeof onPreview === "function") {
          onPreview(preview);
          return;
        }
        const result = await callTool("env_project", {
          action: "activate",
          cwd: origin.trim(),
          apply: true,
        });
        onDone(
          `已激活 ${result?.project?.id || "项目"}（${result?.file?.file || ".dshenv.toml"}）`,
        );
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        busyRef.current = false;
        setBusy("");
      }
    };
    return h(
      Modal,
      {
        title: "绑定项目作用域",
        onClose,
        dismissible: !busy,
        footer: h(
          React.Fragment,
          null,
          h(
            "button",
            { className: "dsh-env-btn", onClick: onClose, disabled: Boolean(busy) },
            "取消",
          ),
          h(
            "button",
            { className: "dsh-env-btn ghost", onClick: activate, disabled: Boolean(busy) },
            busy === "activate" ? h("span", { className: "dsh-env-spin" }) : null,
            "预览并激活",
          ),
          h(
            "button",
            { className: "dsh-env-btn primary", onClick: submit, disabled: Boolean(busy) },
            busy === "save" ? h("span", { className: "dsh-env-spin" }) : null,
            "保存",
          ),
        ),
      },
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "项目名"),
        h("input", {
          className: "dsh-env-input",
          value: name,
          placeholder: "例如 dsh-env-general",
          onChange: (event: any) => setName(event.target.value),
          autoFocus: true,
          disabled: Boolean(busy),
        }),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "根目录"),
        h("input", {
          className: "dsh-env-input",
          value: origin,
          placeholder: "D:\\Projects\\demo",
          onChange: (event: any) => setOrigin(event.target.value),
          disabled: Boolean(busy),
        }),
      ),
      h(
        "div",
        { className: "dsh-env-field" },
        h("label", null, "子目录 glob（可选）"),
        h("textarea", {
          className: "dsh-env-input",
          value: globs,
          rows: 3,
          placeholder: "每行一个，例如 packages/**",
          onChange: (event: any) => setGlobs(event.target.value),
          disabled: Boolean(busy),
        }),
        h(
          "div",
          { className: "dsh-env-muted" },
          "不填时根目录及所有子目录都命中；填写后只匹配这些相对路径。",
        ),
      ),
      error ? h("div", { className: "dsh-env-banner" }, error) : null,
    );
  }

  return { ProjectModal };
}
