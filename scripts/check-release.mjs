#!/usr/bin/env node
/**
 * Release closure check for dsh-env-general.
 *
 * Validates the immutable release chain:
 *   VERSION == every workspace/root manifest == tag == top CHANGELOG section
 * and enforces the git-dev-kb workflow baseline on the three GitHub workflows:
 * minimal permissions, pinned action SHAs, concurrency, timeouts, immutable
 * release assets (no --clobber), npm OIDC provenance, and tag/version checks.
 *
 * Usage:
 *   node scripts/check-release.mjs [--tag vX.Y.Z] [--notes <path>]
 *   pnpm check:release -- [--tag vX.Y.Z] [--notes <path>]
 *
 * When --notes is given, the top CHANGELOG section is written for the GitHub
 * Release workflow. No network access and no third-party dependencies.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const failures = [];

function fail(message) {
  failures.push(message);
}

function read(path) {
  return readFileSync(path, "utf8");
}

function parseArgs(argv) {
  const out = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    // pnpm forwards the `--` argument separator to the script, so accept it
    // both in direct (`node scripts/check-release.mjs --tag ...`) and
    // `pnpm check:release -- --tag ...` invocations.
    if (arg === "--") continue;
    if (arg === "--help" || arg === "-h") {
      out.help = true;
      continue;
    }
    if (arg === "--tag" || arg === "--notes") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) {
        throw new Error(`${arg} requires a value`);
      }
      out[arg.slice(2)] = value;
      index += 1;
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  return out;
}

let args;
try {
  args = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(`check-release: ${error.message}`);
  process.exit(2);
}

if (args.help) {
  console.log("Usage: node scripts/check-release.mjs [--tag vX.Y.Z] [--notes <path>]");
  process.exit(0);
}

const version = read(join(root, "VERSION")).trim();
const tag = args.tag ?? `v${version}`;
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;

if (!semver.test(version)) {
  fail(`VERSION "${version}" is not a SemVer version`);
}
if (tag !== `v${version}`) {
  fail(`tag "${tag}" does not equal v${version}`);
}

// Every manifest in the closed workspace must share VERSION.
const manifests = [join(root, "package.json")];
const packagesDir = join(root, "packages");
for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
  if (entry.isDirectory()) manifests.push(join(packagesDir, entry.name, "package.json"));
}
for (const manifestPath of manifests) {
  if (!existsSync(manifestPath)) continue;
  const manifest = JSON.parse(read(manifestPath));
  if (manifest.version !== version) {
    fail(
      `${manifestPath.slice(root.length + 1)} version ${String(manifest.version)} != VERSION ${version}`,
    );
  }
}

// Top CHANGELOG section must match VERSION and carry a valid Keep a Changelog body.
let releaseNotes;
try {
  const changelog = read(join(root, "CHANGELOG.md")).replaceAll("\r\n", "\n");
  const lines = changelog.split("\n");
  const headingIndex = lines.findIndex((line) => /^##\s+/.test(line));
  if (headingIndex === -1) {
    fail("CHANGELOG.md has no `## [version] - YYYY-MM-DD` section");
  } else {
    const heading = lines[headingIndex].trim();
    const match =
      /^##\s+\[?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)\]?(?:\s+-\s+(\d{4}-\d{2}-\d{2}))?$/.exec(
        heading,
      );
    if (!match) {
      fail(`CHANGELOG top heading must be "## [x.y.z] - YYYY-MM-DD", got "${heading}"`);
    } else {
      const [, changelogVersion, date] = match;
      if (changelogVersion !== version) {
        fail(`CHANGELOG top version ${changelogVersion} != VERSION ${version}`);
      }
      if (!date) {
        fail("CHANGELOG top section is missing a YYYY-MM-DD date");
      } else {
        const parsed = new Date(`${date}T00:00:00Z`);
        if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
          fail(`CHANGELOG top date "${date}" is not a valid calendar date`);
        }
      }
      const nextHeading = lines.findIndex((line, index) => index > headingIndex && /^##\s+/.test(line));
      const sectionLines = lines.slice(headingIndex, nextHeading === -1 ? lines.length : nextHeading);
      const allowedSections = new Set([
        "Added",
        "Changed",
        "Deprecated",
        "Removed",
        "Fixed",
        "Security",
        "Migration",
      ]);
      const headings = sectionLines
        .map((line) => /^###\s+(.+)$/.exec(line))
        .filter(Boolean)
        .map((match) => match[1].trim());
      if (headings.length === 0) {
        fail("CHANGELOG top section must contain at least one Keep a Changelog ### section");
      }
      for (const headingName of headings) {
        if (!allowedSections.has(headingName)) {
          fail(
            `CHANGELOG top section has unknown heading "### ${headingName}" (allowed: ${[...allowedSections].join("/")})`,
          );
        }
      }
      if (!sectionLines.some((line) => /^[-*]\s+\S/.test(line))) {
        fail("CHANGELOG top section must contain at least one bullet entry");
      }
      releaseNotes = `${sectionLines.join("\n").trim()}\n`;
    }
  }
} catch (error) {
  fail(`cannot read CHANGELOG.md: ${error.message}`);
}

// Workflow baseline checks (git-dev-kb ci/actions-permissions + release/tag-driven-pipeline).
const workflows = {
  ci: join(root, ".github", "workflows", "ci.yml"),
  release: join(root, ".github", "workflows", "release.yml"),
  publish: join(root, ".github", "workflows", "publish.yml"),
};
function withoutComments(text) {
  return text
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
}

const actionUse = /uses:\s*["']?([^\s"'#]+)["']?/g;
const workflowTexts = {};
for (const [name, path] of Object.entries(workflows)) {
  if (!existsSync(path)) {
    fail(`missing workflow: ${path.slice(root.length + 1)}`);
    continue;
  }
  const text = read(path).replaceAll("\r\n", "\n");
  workflowTexts[name] = text;

  if (/write-all/.test(withoutComments(text))) fail(`${name}: permissions must not use write-all`);
  if (/pull_request_target|workflow_run/.test(text)) {
    fail(`${name}: privileged pull_request_target/workflow_run triggers are not allowed`);
  }
  const topPermissions = /^permissions:\s*\n((?:[ \t]+[^\n]*\n)+)/m.exec(text);
  if (!topPermissions) {
    fail(`${name}: must declare top-level read-only permissions`);
  } else if (/\bwrite\b/.test(topPermissions[1])) {
    fail(`${name}: top-level permissions must stay read-only; grant writes per job`);
  }
  if (!/^concurrency:\s*$/m.test(text) || !/^\s+cancel-in-progress:\s*(true|false)\s*$/m.test(text)) {
    fail(`${name}: must declare concurrency with cancel-in-progress`);
  }
  if (!/^\s+timeout-minutes:\s*\d+\s*$/m.test(text)) {
    fail(`${name}: every job must declare timeout-minutes`);
  }
  let uses;
  while ((uses = actionUse.exec(text)) !== null) {
    const ref = uses[1];
    if (ref.startsWith("./")) continue;
    if (!/@[0-9a-f]{40}$/.test(ref)) {
      fail(`${name}: action "${ref}" must be pinned to a 40-character commit SHA`);
    }
  }
}

const ci = workflowTexts.ci ?? "";
if (ci) {
  if (!/\bpull_request:\s*\n/.test(ci)) fail("ci: must trigger on pull_request");
  if (!/\bmerge_group:\s*\n/.test(ci)) fail("ci: must trigger on merge_group for merge queue");
  if (!/\bpush:\s*\n/.test(ci)) fail("ci: must trigger on push");
  if (!ci.includes("pnpm gate")) fail("ci: must run pnpm gate");
  if (!ci.includes("check:release")) fail("ci: must run pnpm check:release");
  if (!/cache:\s*pnpm/.test(ci)) fail("ci: setup-node pnpm cache should bind to pnpm-lock.yaml");
}

const release = workflowTexts.release ?? "";
if (release) {
  if (!/tags:\s*\n\s+-\s*["']?v\*["']?/.test(release)) fail("release: must trigger on v* tags");
  if (!/contents:\s*write/.test(release)) fail("release: release job must request contents: write");
  if (!/id-token:\s*write/.test(release)) {
    fail("release: build provenance attestation requires id-token: write");
  }
  if (!/--verify-tag/.test(release)) fail("release: gh release create must use --verify-tag");
  if (!/--notes-file/.test(release)) fail("release: must publish notes extracted from CHANGELOG");
  if (!/--prerelease/.test(release)) fail("release: must mark SemVer prereleases as prerelease");
  if (/--clobber/.test(withoutComments(release))) fail("release: assets must be append-only; never use --clobber");
  if (!/cancel-in-progress:\s*false/.test(release)) {
    fail("release: must set concurrency cancel-in-progress: false");
  }
  if (!/check:release|check-release\.mjs/.test(release)) {
    fail("release: must run the release closure check before publishing");
  }
  if (!/package-manager-cache:\s*false/.test(release)) {
    fail("release: setup-node must set package-manager-cache: false");
  }
}

const publish = workflowTexts.publish ?? "";
if (publish) {
  if (!/tags:\s*\n\s+-\s*["']?v\*["']?/.test(publish)) fail("publish: must trigger on v* tags");
  if (!/id-token:\s*write/.test(publish)) fail("publish: must request id-token: write (OIDC)");
  if (!/contents:\s*read/.test(publish)) fail("publish: must keep contents: read");
  if (!/--provenance|NPM_CONFIG_PROVENANCE/.test(publish)) {
    fail("publish: must enable npm provenance");
  }
  if (!/package-manager-cache:\s*false/.test(publish)) {
    fail("publish: setup-node must set package-manager-cache: false");
  }
  if (!/cancel-in-progress:\s*false/.test(publish)) {
    fail("publish: must set concurrency cancel-in-progress: false");
  }
  if (/--clobber/.test(withoutComments(publish))) fail("publish: never overwrite existing releases");
  if (!/check:release|check-release\.mjs/.test(publish)) {
    fail("publish: must run the release closure check before publishing");
  }
  if (!/DIST_TAG|--tag\s+"?\$/.test(publish) || !/\bnext\b/.test(publish)) {
    fail("publish: must select latest/next dist-tag for stable/prerelease versions");
  }
  if (!/npm view[\s\S]*dsh-env-general|npm view\s+"?dsh-env-general/.test(publish)) {
    fail("publish: must verify registry visibility after publish");
  }
}

if (args.notes && releaseNotes) {
  const notesPath = resolve(args.notes);
  mkdirSync(dirname(notesPath), { recursive: true });
  writeFileSync(notesPath, releaseNotes, "utf8");
}

if (failures.length > 0) {
  console.error(`release closure check failed (${failures.length}):`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

const notesSummary = args.notes ? `; notes written to ${resolve(args.notes)}` : "";
console.log(`release closure ok: ${tag} == VERSION ${version}; CHANGELOG and 3 workflows verified${notesSummary}`);