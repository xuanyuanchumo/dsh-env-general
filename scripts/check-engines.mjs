import { readFileSync } from "node:fs";

const root = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const requirement = root?.engines?.node;
if (typeof requirement !== "string" || requirement.length === 0) {
  console.log("engine check: no node requirement");
  process.exit(0);
}

const match = /^>=\s*(\d+)\.(\d+)\.(\d+)/u.exec(requirement.trim());
if (!match) {
  console.error(`engine check: unsupported node range ${requirement}`);
  process.exit(1);
}

const required = match.slice(1, 4).map(Number);
const current = process.versions.node.split(".").map(Number);
const order = (left, right) => {
  for (let index = 0; index < 3; index += 1) {
    const delta = (left[index] ?? 0) - (right[index] ?? 0);
    if (delta !== 0) return delta;
  }
  return 0;
};

if (order(current, required) < 0) {
  console.error(
    `engine check failed: package requires node ${requirement}, current ${process.versions.node}`,
  );
  process.exit(1);
}

console.log(`engine check: node ${process.versions.node} satisfies ${requirement}`);
