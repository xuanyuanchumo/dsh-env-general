import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = execFileSync("git", ["ls-files", "--eol"], { cwd: root, encoding: "utf8" });
const problems = [];

for (const line of output.split(/\r?\n/u)) {
  if (!line) continue;
  const tab = line.indexOf("\t");
  if (tab === -1) continue;
  const meta = line.slice(0, tab);
  const file = line.slice(tab + 1);
  const match = meta.match(/^i\/(\S+)\s+w\/(\S+)\s+attr\//u);
  if (!match) continue;
  const [, index, worktree] = match;
  if (index === "none" || index === "-text") continue;

  const batch = /\.(?:bat|cmd)$/iu.test(file);
  const expectedWorktree = batch ? "crlf" : "lf";
  if (index !== "lf") {
    problems.push(`${file}: index is ${index}, expected lf`);
  }
  if (worktree !== expectedWorktree) {
    problems.push(`${file}: working tree is ${worktree}, expected ${expectedWorktree}`);
  }
}

if (problems.length) {
  console.error("Line-ending check failed:\n" + problems.join("\n"));
  console.error("Run `git add --renormalize .` and re-checkout the affected files.");
  process.exit(1);
}

console.log(
  `line endings are consistent (${output.trim().split(/\r?\n/u).filter(Boolean).length} tracked files)`,
);
