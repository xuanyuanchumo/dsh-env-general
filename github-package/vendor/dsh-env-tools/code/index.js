import Schema from "@deepseek-ai/schemastery";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { EnvError, ErrorCode, createEntry, defaultDataDir, formatEnvExport, keyId } from "dsh-env-core";
import { syncSystemScope } from "dsh-env-system";
// src/helpers.ts
/** Open object output schema shared by every tool. */
const OUT = {
	type: "object",
	additionalProperties: true
};
/** Render any canonical value as pretty JSON text. */
function renderJson(_args, value) {
	return [{
		type: "text",
		text: JSON.stringify(value, null, 2)
	}];
}
/** Cast a typed result into the canonical output type declared by {@link OUT}. */
function asJson(value) {
	return value;
}
/** Engine service or a loud failure. */
function coreOf(ctx) {
	const core = ctx.envCore;
	if (!core) throw new EnvError(ErrorCode.stateInconsistent, "envCore service is not available");
	return core;
}
/** Runtime service or a loud failure. */
function runtimeOf(ctx) {
	const runtime = ctx.envRuntime;
	if (!runtime) throw new EnvError(ErrorCode.stateInconsistent, "envRuntime service is not available");
	return runtime;
}
// src/vault.ts
/** Credential provider, when the host composes one. */
function credentialsOf(ctx) {
	return ctx.get?.("credentials", false);
}
/** Approval service, when the host composes one. */
function approvalOf(ctx) {
	return ctx.get?.("approval", false);
}
/** Deterministic vault address for one scoped variable. */
function vaultRef(scope, key) {
	return `DSH_ENV_${scope.replace(/[^A-Za-z0-9]+/gu, "_").toUpperCase()}_${key.replace(/[^A-Za-z0-9]+/gu, "_").toUpperCase()}`;
}
/** Resolve one vault reference; `undefined` when unconfigured or no provider exists. */
async function resolveVaultRef(ctx, ref) {
	const credentials = credentialsOf(ctx);
	if (!credentials) return void 0;
	try {
		return await credentials.resolve(ref);
	} catch {
		return;
	}
}
/** Store one secret under a vault reference. */
async function storeVaultRef(ctx, ref, value) {
	const credentials = credentialsOf(ctx);
	if (!credentials) throw new EnvError(ErrorCode.secretUnavailable, "the host does not expose ctx.credentials; cannot store this secret");
	if (value.length === 0) throw new EnvError(ErrorCode.valueInvalid, "a stored secret must not be empty");
	await credentials.set(ref, value);
}
/** Remove one vault reference; a missing record is a no-op. */
async function removeVaultRef(ctx, ref) {
	const credentials = credentialsOf(ctx);
	if (!credentials) throw new EnvError(ErrorCode.secretUnavailable, "the host does not expose ctx.credentials; cannot remove this secret");
	await credentials.unset(ref);
}
/**
* Replace `ref` entries with their vault values before an OS write.
* Missing references are omitted and reported; plaintext never enters state.
*/
async function materializeEntries(ctx, entries, keys) {
	const values = /* @__PURE__ */ new Map();
	const warnings = [];
	const byKey = new Map(Object.values(entries).map((entry) => [keyId(entry.key), entry]));
	for (const key of keys) {
		const entry = byKey.get(keyId(key));
		if (!entry) continue;
		if (entry.kind !== "ref") {
			values.set(entry.key, entry.value);
			continue;
		}
		const resolved = await resolveVaultRef(ctx, entry.value);
		if (!resolved) {
			warnings.push(`${entry.key}: vault reference ${entry.value} is not configured`);
			continue;
		}
		values.set(entry.key, resolved.value);
	}
	return {
		values,
		warnings
	};
}
/** Reveal approval gate shared by `env_get` and vault tools. */
async function approveReveal(ctx, exec, options, toolName, reason) {
	if (!options.revealRequiresApproval) return true;
	const approval = approvalOf(ctx);
	const agent = exec?.agent;
	if (approval && agent) return await approval.request({
		agent,
		toolName,
		callId: exec?.callId,
		reason
	}) === "allowed-once";
	return options.confirmReveal === true;
}
// src/env-tools.ts
function systemOf(ctx) {
	return ctx.get?.("envSystem");
}
function syncEnabled(scope, options) {
	const kind = scope.split(":", 1)[0];
	if (kind === "sys") return options.allowSystemWrite === true;
	return kind === "user" && options.syncUserScope;
}
async function syncScope(ctx, core, scope, keys, options) {
	if (!syncEnabled(scope, options)) return void 0;
	const system = systemOf(ctx);
	if (!system) return void 0;
	const { values, warnings } = await materializeEntries(ctx, await core.rawEntries(scope), keys);
	const changes = keys.flatMap((key) => {
		const value = values.get(key);
		return value === void 0 ? [] : [{
			key,
			value
		}];
	});
	const result = await syncSystemScope(system, scope, changes);
	return result && warnings.length > 0 ? {
		...result,
		warnings
	} : result;
}
async function applyPlan(ctx, core, planId, actor, options) {
	const plan = await core.getPlan(planId);
	const result = await core.apply(planId, actor);
	const mirror = await syncScope(ctx, core, plan.scope, plan.diff.map((row) => row.key), options);
	return mirror ? {
		...result,
		system: mirror
	} : { ...result };
}
const scopeParam = {
	type: "string",
	description: "Scope id: sys, user, dshGlobal, profile, session or project.",
	required: true
};
function csvCell(value) {
	const text = value === void 0 || value === null ? "" : String(value);
	return /[",\n\r]/u.test(text) ? `"${text.replaceAll("\"", "\"\"")}"` : text;
}
function journalCsv(records) {
	const columns = [
		"seq",
		"ts",
		"op",
		"scope",
		"actor",
		"result",
		"before",
		"after",
		"keys",
		"warnings"
	];
	const lines = [columns.join(",")];
	for (const record of records) lines.push(columns.map((column) => {
		const value = record[column];
		if (Array.isArray(value)) return csvCell(value.join(" "));
		return csvCell(value);
	}).join(","));
	return `${lines.join("\n")}\n`;
}
const dryRunParam = {
	type: "boolean",
	description: "Stage a plan without writing (default depends on plugin config)."
};
/** Build the seventeen env_* tools. */
function envTools(ctx, options) {
	return [
		defineTool({
			name: "env_list",
			description: "List entries owned by one environment scope, with secrets masked by default.",
			parameters: {
				scope: scopeParam,
				prefix: {
					type: "string",
					description: "Only keys that start with this prefix."
				},
				limit: {
					type: "integer",
					description: "Maximum rows to return, default 200."
				},
				reveal: {
					type: "boolean",
					description: "Show secret values in clear text."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args, exec) {
				const core = coreOf(ctx);
				const approved = args.reveal !== true || await approveReveal(ctx, exec, { revealRequiresApproval: options.revealRequiresApproval }, "env_list", `reveal secrets in ${args.scope}`);
				return asJson(await core.list(args.scope, {
					prefix: args.prefix,
					limit: args.limit,
					reveal: args.reveal === true && approved
				}));
			}
		}),
		defineTool({
			name: "env_get",
			description: "Read one resolved environment value with its provenance chain.",
			parameters: {
				key: {
					type: "string",
					description: "Variable name.",
					required: true
				},
				scope: scopeParam,
				reveal: {
					type: "boolean",
					description: "Show a secret value in clear text."
				},
				confirmReveal: {
					type: "boolean",
					description: "Second confirmation required when the plugin protects secret reveal."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args, exec) {
				const core = coreOf(ctx);
				const wantsReveal = args.reveal === true;
				const approved = wantsReveal && await approveReveal(ctx, exec, {
					revealRequiresApproval: options.revealRequiresApproval,
					confirmReveal: args.confirmReveal
				}, "env_get", `reveal ${args.key}`);
				if (wantsReveal && !approved) return asJson({
					key: args.key,
					scope: args.scope,
					masked: true,
					hint: "Secret reveal was not approved. Use the approval prompt or confirmReveal."
				});
				const value = await core.get(args.key, args.scope, { reveal: wantsReveal });
				if (value.kind === "ref" && wantsReveal) {
					const ref = value.value;
					if (!ref) return asJson({
						...value,
						secret: true,
						masked: true
					});
					const resolved = await resolveVaultRef(ctx, ref);
					if (!resolved) return asJson({
						...value,
						value: void 0,
						secret: true,
						masked: true,
						ref,
						warning: `vault reference ${ref} is not configured`
					});
					return asJson({
						...value,
						value: resolved.value,
						secret: true,
						masked: false,
						ref,
						source: resolved.source
					});
				}
				return asJson(value);
			}
		}),
		defineTool({
			name: "env_set",
			description: "Set one environment variable. Returns a plan by default; apply it with env_apply. strategy=mask hides every weaker definition of the key.",
			parameters: {
				scope: scopeParam,
				key: {
					type: "string",
					description: "Variable name.",
					required: true
				},
				value: {
					type: "string",
					description: "Variable value. Leave empty when strategy is mask.",
					required: true
				},
				strategy: {
					type: "string",
					description: "replace, prepend, append or mask. prepend/append apply to PATH; mask hides lower layers."
				},
				priority: {
					type: "integer",
					description: "Higher priority wins inside one scope."
				},
				secret: {
					type: "boolean",
					description: "Mark the value as a secret."
				},
				dryRun: dryRunParam
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				const setOptions = {
					strategy: args.strategy,
					priority: args.priority,
					kind: args.secret === true ? "secret" : void 0,
					actor: "tool:env_set"
				};
				const plan = await core.planSet(args.scope, args.key, args.value, setOptions);
				if (args.dryRun ?? options.dryRunByDefault) return asJson({
					planId: plan.id,
					scope: plan.scope,
					baseRevision: plan.baseRevision,
					diff: plan.diff,
					expiresAt: plan.expiresAt
				});
				return asJson(await applyPlan(ctx, core, plan.id, "tool:env_set", options));
			}
		}),
		defineTool({
			name: "env_import",
			description: "Parse a .env document and stage every KEY=VALUE record as one plan. Supports comments, export prefixes and quoted values; values are never executed.",
			parameters: {
				scope: scopeParam,
				content: {
					type: "string",
					description: "Raw .env document text.",
					required: true
				},
				secret: {
					type: "boolean",
					description: "Mark every imported value as a secret (masked in output)."
				},
				dryRun: dryRunParam
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				const imported = await core.importEnv(args.scope, args.content, {
					kind: args.secret === true ? "secret" : void 0,
					actor: "tool:env_import"
				});
				const dryRun = args.dryRun ?? options.dryRunByDefault;
				const planRow = {
					planId: imported.plan.id,
					scope: imported.plan.scope,
					baseRevision: imported.plan.baseRevision,
					diff: imported.plan.diff,
					expiresAt: imported.plan.expiresAt,
					count: imported.count,
					keys: imported.keys
				};
				if (dryRun) return asJson(planRow);
				return asJson(await applyPlan(ctx, core, imported.plan.id, "tool:env_import", options));
			}
		}),
		defineTool({
			name: "env_unset",
			description: "Remove environment variables. Returns a plan by default.",
			parameters: {
				scope: scopeParam,
				keys: {
					type: "array",
					items: { type: "string" },
					description: "Variable names to remove.",
					required: true
				},
				dryRun: dryRunParam
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				const plan = await core.planUnset(args.scope, args.keys, "tool:env_unset");
				if (args.dryRun ?? options.dryRunByDefault) return asJson({
					planId: plan.id,
					scope: plan.scope,
					baseRevision: plan.baseRevision,
					diff: plan.diff,
					expiresAt: plan.expiresAt
				});
				return asJson(await applyPlan(ctx, core, plan.id, "tool:env_unset", options));
			}
		}),
		defineTool({
			name: "env_diff",
			description: "Preview the diff of a patch without writing anything. Use null to remove a key.",
			parameters: {
				scope: scopeParam,
				patch: {
					type: "object",
					additionalProperties: true,
					description: "Map of variable name to new value, or null to remove it.",
					required: true
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				const patch = Object.fromEntries(Object.entries(args.patch).map(([key, value]) => [key, value === null ? null : String(value)]));
				const diff = await core.preview(args.scope, patch);
				return asJson({
					scope: args.scope,
					diff,
					changed: diff.length
				});
			}
		}),
		defineTool({
			name: "env_apply",
			description: "Apply a staged plan by id.",
			parameters: { planId: {
				type: "string",
				description: "Plan id returned by env_set or env_unset.",
				required: true
			} },
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				return asJson(await applyPlan(ctx, coreOf(ctx), args.planId, "tool:env_apply", options));
			}
		}),
		defineTool({
			name: "env_rollback",
			description: "Restore a scope snapshot, or list available snapshots when no ref is given.",
			parameters: {
				snapshotRef: {
					type: "string",
					description: "Snapshot reference. Omit to list snapshots."
				},
				scope: {
					type: "string",
					description: "Filter snapshots by scope when listing."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				if (!args.snapshotRef) return asJson({ snapshots: (await core.snapshots(args.scope)).map((snapshot) => ({
					ref: snapshot.ref,
					scope: snapshot.scope,
					revision: snapshot.revision,
					createdAt: snapshot.createdAt,
					keys: Object.keys(snapshot.entries).length
				})) });
				const result = await core.rollback(args.snapshotRef);
				const mirror = syncEnabled(result.scope, options) ? await syncScope(ctx, core, result.scope, result.diff.filter((row) => row.action !== "unchanged").map((row) => row.key), options) : void 0;
				return asJson(mirror ? {
					...result,
					system: mirror
				} : result);
			}
		}),
		defineTool({
			name: "env_diagnose",
			description: "Report shadowed keys, case collisions, PATH duplicates and missing paths. With fix=true, stage a plan that removes case duplicates and dangling PATH segments.",
			parameters: {
				scope: {
					type: "string",
					description: "Scope to inspect. Omit to check every scope."
				},
				fix: {
					type: "boolean",
					description: "Stage a reversible repair plan for the given scope."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				const diagnostics = await core.diagnose(args.scope);
				const repair = args.fix && args.scope ? await core.fixIssues(args.scope) : void 0;
				return asJson({
					diagnostics,
					plan: repair?.plan ? {
						planId: repair.plan.id,
						diff: repair.plan.diff,
						actions: repair.actions
					} : repair ? { actions: repair.actions } : void 0
				});
			}
		}),
		defineTool({
			name: "env_journal",
			description: "List recent audit records with the keys and masked diff of each committed change.",
			parameters: {
				scope: {
					type: "string",
					description: "Only records of this scope."
				},
				op: {
					type: "string",
					description: "Filter by operation: apply, rollback."
				},
				limit: {
					type: "integer",
					description: "Maximum rows, default 50."
				},
				format: {
					type: "string",
					description: "json (default) or csv."
				},
				export: {
					type: "boolean",
					description: "Write the filtered audit trail to a JSON or CSV file in the data directory."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				const journal = await core.journal({
					scope: args.scope,
					op: args.op,
					limit: args.limit
				});
				const format = args.format === "csv" ? "csv" : "json";
				if (args.export !== true) return asJson(format === "csv" ? {
					...journal,
					format,
					csv: journalCsv(journal.records)
				} : {
					...journal,
					format
				});
				const dir = join(core.config.dataDir ?? defaultDataDir(), "audit");
				await mkdir(dir, { recursive: true });
				const extension = format === "csv" ? "csv" : "json";
				const file = join(dir, `audit-${(args.scope ?? "all").replace(/[^a-z0-9_-]/gi, "_")}-${Date.now()}.${extension}`);
				const content = format === "csv" ? journalCsv(journal.records) : JSON.stringify({
					exportedAt: (/* @__PURE__ */ new Date()).toISOString(),
					scope: args.scope ?? "all",
					summary: journal.summary,
					records: journal.records
				}, null, 2);
				await writeFile(file, content, { mode: 384 });
				return asJson({
					...journal,
					format,
					path: file
				});
			}
		}),
		defineTool({
			name: "env_export",
			description: "Export a resolved scope as json, dotenv or yaml. Secrets are masked unless explicitly included.",
			parameters: {
				scope: scopeParam,
				format: {
					type: "string",
					description: "json (default), dotenv or yaml."
				},
				includeSecrets: {
					type: "boolean",
					description: "Write secret values in clear text."
				},
				inline: {
					type: "boolean",
					description: "Return the document text instead of writing only to disk."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				const format = args.format ?? "json";
				if (![
					"json",
					"dotenv",
					"yaml"
				].includes(format)) throw new EnvError(ErrorCode.valueInvalid, `unsupported export format: ${args.format}`);
				const data = await core.export(args.scope, args.includeSecrets === true);
				const warnings = [];
				if (args.includeSecrets === true) for (const [key, ref] of Object.entries(data.refs)) {
					const resolved = await resolveVaultRef(ctx, ref);
					if (resolved) data.values[key] = resolved.value;
					else {
						data.values[key] = `@${ref}`;
						warnings.push(`${key}: vault reference ${ref} is not configured`);
					}
				}
				const text = formatEnvExport(data.values, format);
				const inline = args.inline === true;
				let file;
				if (!inline) {
					const dir = join(core.config.dataDir ?? defaultDataDir(), "exports");
					await mkdir(dir, { recursive: true });
					const extension = format === "json" ? "json" : format === "yaml" ? "yaml" : "env";
					file = join(dir, `${args.scope.replace(/[^a-z0-9_-]/gi, "_")}-${Date.now()}.${extension}`);
					await writeFile(file, text, { mode: 384 });
				}
				return asJson({
					...file ? { path: file } : {},
					format,
					scopes: data.scopes,
					redacted: data.redacted,
					keys: Object.keys(data.values).length,
					...warnings.length > 0 ? { warnings } : {},
					content: text
				});
			}
		}),
		defineTool({
			name: "env_bundle",
			description: "Apply one atomic change bundle: every key lands in a single plan/revision. Use strategy=mask for tombstones; returns a plan when dryRun is true.",
			parameters: {
				scope: scopeParam,
				changes: {
					type: "array",
					description: "Bundle rows: {key,value?,kind?,strategy?,priority?}.",
					required: true,
					items: {
						type: "object",
						additionalProperties: true,
						properties: {
							key: {
								type: "string",
								required: true
							},
							value: { type: "string" },
							kind: {
								type: "string",
								description: "string, path, secret or ref."
							},
							strategy: {
								type: "string",
								description: "replace, prepend, append or mask."
							},
							priority: { type: "integer" }
						}
					}
				},
				dryRun: dryRunParam
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				const ops = args.changes.map((row) => {
					const key = String(row.key ?? "");
					if (row.strategy === "mask") return {
						op: "set",
						entry: createEntry(key, "", {
							kind: row.kind,
							strategy: "mask"
						})
					};
					return {
						op: "set",
						entry: createEntry(key, String(row.value ?? ""), {
							kind: row.kind,
							strategy: row.strategy,
							priority: row.priority,
							actor: "tool:env_bundle"
						})
					};
				});
				const plan = await core.planOps(args.scope, ops, "tool:env_bundle");
				if (args.dryRun ?? options.dryRunByDefault) return asJson({
					planId: plan.id,
					scope: plan.scope,
					baseRevision: plan.baseRevision,
					diff: plan.diff,
					expiresAt: plan.expiresAt
				});
				return asJson(await applyPlan(ctx, core, plan.id, "tool:env_bundle", options));
			}
		}),
		defineTool({
			name: "env_project",
			description: "Bind, list or resolve project scopes by directory. A working directory matches the deepest project root; globs (`**`, `*`, `?`) are relative to that root.",
			parameters: {
				action: {
					type: "string",
					description: "bind, list or match.",
					required: true
				},
				name: {
					type: "string",
					description: "Project scope name (without the project: prefix)."
				},
				origin: {
					type: "string",
					description: "Absolute project directory."
				},
				globs: {
					type: "array",
					items: { type: "string" },
					description: "Relative directory globs, e.g. packages/**."
				},
				cwd: {
					type: "string",
					description: "Working directory to resolve for action=match."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				if (args.action === "bind") {
					if (!args.name || !args.origin) throw new EnvError(ErrorCode.valueInvalid, "name and origin are required for bind");
					return asJson({ project: await core.bindProject(args.name, args.origin, args.globs ?? []) });
				}
				if (args.action === "list") return asJson({ projects: await core.projects() });
				if (args.action === "match") {
					if (!args.cwd) throw new EnvError(ErrorCode.valueInvalid, "cwd is required for match");
					const node = await core.projectFor(args.cwd);
					return asJson({
						cwd: args.cwd,
						project: node ?? null,
						scope: node?.id ?? null
					});
				}
				throw new EnvError(ErrorCode.valueInvalid, `unknown project action: ${args.action}`);
			}
		}),
		defineTool({
			name: "env_vault_set",
			description: "Store a secret in the host credential vault and reference it by a stable refId. The vault value never enters plugin state; only the refId is planned.",
			parameters: {
				scope: scopeParam,
				key: {
					type: "string",
					description: "Variable name.",
					required: true
				},
				value: {
					type: "string",
					description: "Secret value to store.",
					required: true
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				const ref = vaultRef(args.scope, args.key);
				const plan = await core.planSet(args.scope, args.key, ref, {
					actor: "tool:env_vault_set",
					kind: "ref"
				});
				await storeVaultRef(ctx, ref, args.value);
				return asJson({
					ref,
					...await applyPlan(ctx, core, plan.id, "tool:env_vault_set", options)
				});
			}
		}),
		defineTool({
			name: "env_vault_import",
			description: "Move a plaintext secret variable into the host credential vault and replace it in place with a ref entry. Already referenced entries are left untouched.",
			parameters: {
				scope: scopeParam,
				key: {
					type: "string",
					description: "Variable name.",
					required: true
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				const raw = await core.rawEntries(args.scope);
				const entry = Object.values(raw).find((row) => keyId(row.key) === keyId(args.key));
				if (!entry) throw new EnvError(ErrorCode.valueInvalid, `not found: ${args.key}`);
				if (entry.kind === "ref") return asJson({
					key: entry.key,
					ref: entry.value,
					changed: false
				});
				const ref = vaultRef(args.scope, entry.key);
				const plan = await core.planSet(args.scope, entry.key, ref, {
					actor: "tool:env_vault_import",
					kind: "ref"
				});
				await storeVaultRef(ctx, ref, entry.value);
				return asJson({
					ref,
					changed: true,
					...await applyPlan(ctx, core, plan.id, "tool:env_vault_import", options)
				});
			}
		}),
		defineTool({
			name: "env_vault_remove",
			description: "Delete a referenced variable and its stored vault secret.",
			parameters: {
				scope: scopeParam,
				key: {
					type: "string",
					description: "Variable name.",
					required: true
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const core = coreOf(ctx);
				const raw = await core.rawEntries(args.scope);
				const entry = Object.values(raw).find((row) => keyId(row.key) === keyId(args.key));
				if (!entry) throw new EnvError(ErrorCode.valueInvalid, `not found: ${args.key}`);
				if (entry.kind !== "ref") throw new EnvError(ErrorCode.valueInvalid, `${entry.key} is not a vault reference`);
				const plan = await core.planUnset(args.scope, [entry.key], "tool:env_vault_remove");
				await removeVaultRef(ctx, entry.value);
				return asJson({
					removed: entry.value,
					...await applyPlan(ctx, core, plan.id, "tool:env_vault_remove", options)
				});
			}
		}),
		defineTool({
			name: "env_vault_list",
			description: "List referenced variables and whether each vault record is configured.",
			parameters: {
				scope: scopeParam,
				reveal: {
					type: "boolean",
					description: "Ask the host for a masked preview."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const refs = (await coreOf(ctx).list(args.scope, { limit: 500 })).entries.filter((entry) => entry.kind === "ref");
				const credentials = credentialsOf(ctx);
				const rows = await Promise.all(refs.map(async (entry) => {
					const info = credentials?.describe ? await credentials.describe(entry.value).catch(() => void 0) : void 0;
					return {
						key: entry.key,
						ref: entry.value,
						configured: info?.configured === true,
						source: info?.source,
						masked: args.reveal === true ? info?.masked : void 0
					};
				}));
				return asJson({
					scope: args.scope,
					refs: rows,
					count: rows.length
				});
			}
		})
	];
}
// src/runtime-tools.ts
const runtimeIdParam = {
	type: "string",
	description: "Runtime id, for example node, python, go or rust.",
	required: true
};
/** Build the ten runtime_* tools. */
function runtimeTools(ctx) {
	return [
		defineTool({
			name: "runtime_list",
			description: "List runtime families with the resolved adapter, installed versions and the active version.",
			parameters: { scope: {
				type: "string",
				description: "Also report the active version of this scope."
			} },
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const runtime = runtimeOf(ctx);
				const rows = await runtime.list();
				return asJson({ runtimes: args.scope ? await Promise.all(rows.map(async (row) => ({
					...row,
					scopeVersion: await runtime.current(row.id, args.scope)
				}))) : rows });
			}
		}),
		defineTool({
			name: "runtime_select",
			description: "Choose which runtime families belong to the user-configured environment. Selection never installs missing versions; an empty list clears the selection.",
			parameters: { runtimeIds: {
				type: "array",
				items: { type: "string" },
				description: "Runtime ids to keep, for example node, python or java.",
				required: true
			} },
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const runtimes = await runtimeOf(ctx).select(args.runtimeIds);
				return asJson({
					selected: runtimes.filter((row) => row.selected).map((row) => row.id),
					runtimes
				});
			}
		}),
		defineTool({
			name: "runtime_versions",
			description: "List installed and remote versions of one runtime.",
			parameters: {
				runtimeId: runtimeIdParam,
				prerelease: {
					type: "boolean",
					description: "Include rc, beta and nightly versions in the remote rows."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const result = await runtimeOf(ctx).versions(args.runtimeId, { prerelease: args.prerelease === true });
				return asJson({
					runtimeId: args.runtimeId,
					...result
				});
			}
		}),
		defineTool({
			name: "runtime_install",
			description: "Install one runtime version through its adapter: native download, nvm, sdkman, pyenv, gvm or rustup.",
			parameters: {
				runtimeId: runtimeIdParam,
				version: {
					type: "string",
					description: "Exact version, for example 24.11.0.",
					required: true
				},
				sourceId: {
					type: "string",
					description: "Source id; defaults to the first configured source."
				},
				background: {
					type: "boolean",
					description: "Start a pollable background job instead of waiting for the install."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const runtime = runtimeOf(ctx);
				if (args.background === true) {
					const jobId = runtime.installBackground(args.runtimeId, args.version, args.sourceId);
					return asJson({
						runtimeId: args.runtimeId,
						version: args.version,
						jobId,
						status: "running"
					});
				}
				return asJson(await runtime.install(args.runtimeId, args.version, args.sourceId));
			}
		}),
		defineTool({
			name: "runtime_remove",
			description: "Delete one installed runtime version through its adapter. The active version is protected.",
			parameters: {
				runtimeId: runtimeIdParam,
				version: {
					type: "string",
					description: "Exact installed version.",
					required: true
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				await runtimeOf(ctx).remove(args.runtimeId, args.version);
				return asJson({
					runtimeId: args.runtimeId,
					version: args.version,
					removed: true
				});
			}
		}),
		defineTool({
			name: "runtime_use",
			description: "Point a scope at an installed version by rewriting PATH and the runtime home variable.",
			parameters: {
				runtimeId: runtimeIdParam,
				version: {
					type: "string",
					description: "Exact installed version.",
					required: true
				},
				scope: {
					type: "string",
					description: "Scope to change: project, session, profile, dshGlobal or user.",
					required: true
				},
				force: {
					type: "boolean",
					description: "Switch even when the runtime is pinned to another version."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				return asJson(await runtimeOf(ctx).use(args.runtimeId, args.version, args.scope, { force: args.force === true }));
			}
		}),
		defineTool({
			name: "runtime_lock",
			description: "Pin a runtime to one installed version. Omit version to unlock; locked runtimes reject removal and silent switching.",
			parameters: {
				runtimeId: runtimeIdParam,
				version: {
					type: "string",
					description: "Installed version to pin. Omit to unlock."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				return asJson(await runtimeOf(ctx).lockVersion(args.runtimeId, args.version?.trim() || null));
			}
		}),
		defineTool({
			name: "runtime_job",
			description: "Inspect or cancel background runtime jobs: list, get or cancel. Install jobs report a live progress line and keep the terminal result.",
			parameters: {
				action: {
					type: "string",
					description: "list, get or cancel.",
					required: true
				},
				jobId: {
					type: "string",
					description: "Job id returned by runtime_install."
				},
				reason: {
					type: "string",
					description: "Cancellation reason."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const runtime = runtimeOf(ctx);
				if (args.action === "list") return asJson({ jobs: runtime.jobList() });
				if (!args.jobId) throw new Error("jobId is required");
				if (args.action === "cancel") {
					const cancelled = runtime.jobCancel(args.jobId, args.reason);
					return asJson({
						jobId: args.jobId,
						cancelled,
						job: runtime.jobGet(args.jobId) ?? null
					});
				}
				if (args.action === "get") return asJson({ job: runtime.jobGet(args.jobId) ?? null });
				throw new Error(`unknown job action: ${args.action}`);
			}
		}),
		defineTool({
			name: "runtime_add",
			description: "Register a custom runtime family (envKey, root, executable, version args, sources) without changing plugin code. Re-registering the same id replaces it.",
			parameters: {
				runtimeId: runtimeIdParam,
				displayName: {
					type: "string",
					description: "Label shown in the panel.",
					required: true
				},
				envKey: {
					type: "string",
					description: "Home variable, e.g. MY_SDK_HOME.",
					required: true
				},
				root: {
					type: "string",
					description: "Directory holding <version> folders.",
					required: true
				},
				exe: {
					type: "string",
					description: "Executable path relative to the version root.",
					required: true
				},
				binSubdir: {
					type: "string",
					description: "Executable subdirectory, e.g. bin."
				},
				versionArgs: {
					type: "array",
					items: { type: "string" },
					description: "Arguments that print a version; defaults to --version."
				},
				adapter: {
					type: "string",
					description: "native, auto, nvm, pyenv or rustup."
				},
				sources: {
					type: "array",
					description: "Version indexes: {id,url,format,kind}.",
					items: {
						type: "object",
						additionalProperties: true
					}
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const runtime = runtimeOf(ctx);
				const spec = {
					id: args.runtimeId,
					displayName: args.displayName,
					adapter: args.adapter ?? "auto",
					envKey: args.envKey,
					root: args.root,
					binSubdir: args.binSubdir ?? "",
					exe: args.exe,
					versionArgs: args.versionArgs?.length ? args.versionArgs : ["--version"],
					sources: (args.sources ?? []).map((source) => ({
						id: String(source.id ?? ""),
						kind: String(source.kind ?? "custom"),
						url: String(source.url ?? ""),
						format: String(source.format ?? "json")
					}))
				};
				return asJson({ runtime: await runtime.addRuntime(spec) });
			}
		}),
		defineTool({
			name: "runtime_detect",
			description: "Run the installed binary to detect the version it reports.",
			parameters: { runtimeId: runtimeIdParam },
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const found = await runtimeOf(ctx).detect(args.runtimeId);
				return asJson({
					runtimeId: args.runtimeId,
					found: found ?? null
				});
			}
		}),
		defineTool({
			name: "source_list",
			description: "List version sources of one runtime.",
			parameters: { runtimeId: runtimeIdParam },
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const runtime = runtimeOf(ctx);
				return asJson({
					runtimeId: args.runtimeId,
					sources: await runtime.sources(args.runtimeId)
				});
			}
		}),
		defineTool({
			name: "source_add",
			description: "Add a custom version index to one runtime.",
			parameters: {
				runtimeId: runtimeIdParam,
				id: {
					type: "string",
					description: "Source id, unique per runtime.",
					required: true
				},
				url: {
					type: "string",
					description: "HTTP(S) URL of the index.",
					required: true
				},
				format: {
					type: "string",
					description: "Index format: node, go, json or text.",
					required: true
				},
				kind: {
					type: "string",
					description: "official, custom or mirror. Defaults to custom."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				return asJson({ added: await runtimeOf(ctx).addSource(args.runtimeId, {
					id: args.id,
					url: args.url,
					format: args.format,
					kind: args.kind ?? "custom"
				}) });
			}
		}),
		defineTool({
			name: "source_test",
			description: "Probe one or every source of a runtime and report entry counts.",
			parameters: {
				runtimeId: runtimeIdParam,
				sourceId: {
					type: "string",
					description: "Probe only this source."
				}
			},
			output: {
				schema: OUT,
				render: renderJson
			},
			async execute(args) {
				const runtime = runtimeOf(ctx);
				return asJson({
					runtimeId: args.runtimeId,
					probes: await runtime.testSources(args.runtimeId, args.sourceId)
				});
			}
		})
	];
}
// src/index.ts
/** Schemastery schema of {@link Config}. */
const Config = Schema.object({
	dryRunByDefault: Schema.boolean().default(true),
	revealRequiresApproval: Schema.boolean().default(true),
	defaultScope: Schema.string().default("project"),
	syncUserScope: Schema.boolean().default(true),
	allowSystemWrite: Schema.boolean().default(false)
});
/** Plugin name used in logs. */
const name = "dsh-env-tools";
/** Wait for the tool registry and the services the tools call. */
const inject = [
	"tools",
	"envCore",
	"envRuntime"
];
/** Register the 30 model-facing tools. */
function apply(ctx, config) {
	const definitions = [...envTools(ctx, {
		dryRunByDefault: config.dryRunByDefault,
		revealRequiresApproval: config.revealRequiresApproval,
		defaultScope: config.defaultScope,
		syncUserScope: config.syncUserScope,
		allowSystemWrite: config.allowSystemWrite
	}), ...runtimeTools(ctx)];
	ctx.effect(() => {
		const disposers = definitions.map((definition) => ctx.tools.register(definition));
		return () => {
			for (const dispose of disposers) dispose();
		};
	});
}
export { Config, apply, inject, name };
