export const PANEL_ID = "dsh-env-general";
export const ACCENT = "var(--dsh-env-accent, #4f7cff)";

export const CSS = `
.dsh-env-root{--dsh-env-accent:#4f7cff;--dsh-env-accent-strong:#2f6bff;--dsh-env-accent-soft:#7c5cff;--dsh-env-danger:#d33a3a;--dsh-env-success:#128047;--dsh-env-warning:#8a5b00;--dsh-env-ink:#1f2329;--dsh-env-muted:#5b626b;--dsh-env-faint:#8a9099;--dsh-env-line:#e5e7eb;--dsh-env-line-strong:#d0d5dd;--dsh-env-accent-ink:#245be0;--dsh-env-danger-ink:#b23636;--dsh-env-warning-ink:#8a5b00;--dsh-env-success-ink:#128047;--dsh-env-radius:12px;--dsh-env-gap:10px;height:100%;min-height:0;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2329);font-family:var(--dsw-font-family,system-ui,-apple-system,"Segoe UI",sans-serif);overflow:hidden}
@media (prefers-color-scheme:dark){.dsh-env-root{--dsh-env-accent:#8aa4ff;--dsh-env-accent-strong:#6f8fff;--dsh-env-accent-soft:#a78bfa;--dsh-env-danger:#ff7b7b;--dsh-env-success:#5dd39e;--dsh-env-warning:#f0c36a;--dsh-env-ink:#e6e9ef;--dsh-env-muted:#aab2bd;--dsh-env-faint:#8b94a3;--dsh-env-line:#303844;--dsh-env-line-strong:#3b4451;--dsh-env-accent-ink:#8aa4ff;--dsh-env-danger-ink:#ff7b7b;--dsh-env-warning-ink:#f0c36a;--dsh-env-success-ink:#5dd39e}}
.dsh-env-scroll{min-height:0;flex:1;overflow:auto;padding:0 20px 24px}
.dsh-env-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:18px 20px 12px;border-bottom:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line))}
.dsh-env-title{display:flex;align-items:center;gap:10px;font-size:16px;font-weight:650;letter-spacing:.01em}
.dsh-env-mark{width:28px;height:28px;border-radius:8px;display:flex;align-items:center;justify-content:center;color:#fff;background:linear-gradient(135deg,var(--dsh-env-accent),var(--dsh-env-accent-soft));box-shadow:0 4px 10px rgba(79,124,255,.24)}
.dsh-env-sub{font-size:12px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));margin-top:5px;line-height:1.55}
.dsh-env-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end}
.dsh-env-btn{border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2329);border-radius:8px;padding:6px 11px;font-size:12px;line-height:18px;cursor:pointer;display:inline-flex;align-items:center;gap:5px;white-space:nowrap;transition:background .15s,border-color .15s,opacity .15s}
.dsh-env-btn{text-decoration:none}
.dsh-env-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(31,35,41,.05));border-color:var(--dsw-alias-border-l2,var(--dsh-env-line-strong))}
.dsh-env-btn:disabled{opacity:.45;cursor:not-allowed}
.dsh-env-btn.primary{background:var(--dsh-env-accent-strong);border-color:var(--dsh-env-accent-strong);color:#fff}
.dsh-env-btn.primary:hover{background:var(--dsh-env-accent-strong);filter:brightness(.92)}
.dsh-env-btn.danger{color:#d33a3a;border-color:rgba(211,58,58,.3)}
.dsh-env-btn.danger:hover{background:rgba(211,58,58,.07)}
.dsh-env-btn.ghost{border-color:transparent;background:transparent;padding:4px 6px;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted))}
.dsh-env-btn.ghost:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(31,35,41,.06))}
.dsh-env-tabs{display:flex;gap:2px;padding:10px 20px 0;border-bottom:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));flex:0 0 auto;overflow-x:auto;scrollbar-width:thin}
.dsh-env-tab{flex:0 0 auto;border:0;background:transparent;padding:7px 10px 9px;font-size:13px;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted));cursor:pointer;border-bottom:2px solid transparent;margin-bottom:-1px}
.dsh-env-tab.active{color:var(--dsh-env-accent-strong);border-bottom-color:var(--dsh-env-accent-strong);font-weight:600}
.dsh-env-scopebar{display:flex;gap:6px;flex-wrap:wrap;padding:12px 0 14px;align-items:center}
.dsh-env-scope{border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));background:transparent;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted));border-radius:999px;padding:4px 10px;font-size:12px;cursor:pointer;display:inline-flex;align-items:center;gap:6px}
.dsh-env-scope:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(31,35,41,.05))}
.dsh-env-scope.active{border-color:rgba(47,107,255,.45);background:rgba(47,107,255,.08);color:var(--dsh-env-accent-ink);font-weight:600}
.dsh-env-count{font-size:10px;min-width:16px;height:16px;padding:0 4px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;background:rgba(31,35,41,.07);color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint))}
.dsh-env-scope.active .dsh-env-count{background:rgba(47,107,255,.14);color:var(--dsh-env-accent-ink)}
.dsh-env-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:14px}
.dsh-env-card{border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:12px;padding:13px 14px;background:var(--dsw-alias-bg-base,#fff);box-shadow:0 1px 1px rgba(16,24,40,.02)}
.dsh-env-card-link{cursor:pointer;transition:border-color .15s,box-shadow .15s}
.dsh-env-card-link:hover{border-color:var(--dsh-env-line-strong);box-shadow:0 3px 12px rgba(16,24,40,.08)}
.dsh-env-card-link:focus-visible{outline:2px solid var(--dsh-env-accent);outline-offset:2px}
.dsh-env-metric-head{display:flex;align-items:center;gap:6px}
.dsh-env-metric-jump{margin-left:auto;border:0;background:none;padding:2px 4px;cursor:pointer;font:inherit;font-size:12px;line-height:1;border-radius:4px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));opacity:.55;transition:opacity .15s,transform .15s,background .15s}
.dsh-env-metric-jump:hover{background:rgba(31,35,41,.06)}
.dsh-env-metric-jump:focus-visible{outline:2px solid var(--dsh-env-accent);outline-offset:1px}
.dsh-env-card-link:hover .dsh-env-metric-jump,.dsh-env-card-link:focus-within .dsh-env-metric-jump{opacity:1}
.dsh-env-card-link:hover .dsh-env-metric-jump{transform:translateX(2px)}
.dsh-env-metric-label{font-size:12px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));display:flex;align-items:center;gap:6px}
.dsh-env-metric-value{font-size:24px;font-weight:680;line-height:1.25;margin-top:7px;letter-spacing:-.02em}
.dsh-env-metric-hint{font-size:11px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));margin-top:2px}
.dsh-env-section{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin:16px 0 8px}
.dsh-env-section-title{font-size:13px;font-weight:650;display:flex;align-items:center;gap:7px}
.dsh-env-muted{color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));font-size:12px}
.dsh-env-banner{border:1px solid rgba(214,158,46,.35);background:rgba(214,158,46,.07);color:var(--dsh-env-warning-ink);border-radius:9px;padding:8px 10px;font-size:12px;margin:0 0 10px;line-height:1.5}
.dsh-env-banner.info{border-color:rgba(47,107,255,.25);background:rgba(47,107,255,.055);color:var(--dsh-env-accent-ink)}
.dsh-env-banner-row{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}
.dsh-env-banner-actions{display:flex;align-items:center;gap:10px;flex:0 0 auto}
.dsh-env-conflict{border:1px solid rgba(214,158,46,.42);background:rgba(214,158,46,.06);border-radius:10px;padding:11px 12px;margin:0 0 12px}
.dsh-env-conflict-title{font-size:13px;font-weight:650;margin-bottom:3px}
.dsh-env-conflict-hint{font-size:11px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));margin-bottom:9px;line-height:1.55}
.dsh-env-conflict-row{padding:8px 0;border-top:1px solid rgba(214,158,46,.18)}
.dsh-env-conflict-path{display:block;font-size:11px;margin-bottom:6px;word-break:break-all}
.dsh-env-conflict-base{display:flex;gap:6px;align-items:flex-start;margin-bottom:6px;font-size:10px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint))}
.dsh-env-conflict-base code{font-size:10px;line-height:1.45;max-height:48px;overflow:auto;white-space:pre-wrap;word-break:break-all;color:inherit}
.dsh-env-conflict-choices{display:grid;grid-template-columns:1fr 1fr;gap:7px}
.dsh-env-conflict-choice{display:flex;flex-direction:column;align-items:flex-start;gap:4px;text-align:left;border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:8px;background:var(--dsw-alias-bg-base,#fff);color:inherit;padding:7px 8px;cursor:pointer;min-width:0}
.dsh-env-conflict-choice.active{border-color:var(--dsh-env-accent);background:rgba(79,124,255,.09)}
.dsh-env-conflict-choice code{font-size:10px;line-height:1.45;max-height:70px;overflow:auto;white-space:pre-wrap;word-break:break-all}
.dsh-env-conflict-label{font-size:11px;font-weight:650}
.dsh-env-conflict-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.dsh-env-feedback-intro{line-height:1.65;margin-bottom:10px}
.dsh-env-repo-card{border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:10px;padding:10px 12px;margin-bottom:14px;background:var(--dsw-alias-bg-base,#fff)}
.dsh-env-repo-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:5px}
.dsh-env-repo-head strong{font-size:13px}
.dsh-env-feedback-links{display:flex;gap:12px;flex-wrap:wrap;font-size:12px;margin-top:7px}
.dsh-env-feedback-links a{display:inline-flex;align-items:center;gap:3px;color:var(--dsh-env-accent-ink);text-decoration:none}
.dsh-env-feedback-links a:hover{text-decoration:underline}
.dsh-env-feedback-actions{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0 14px}
.dsh-env-codeblock.dsh-env-feedback-diagnostics{white-space:pre-wrap;word-break:break-word;margin:0;max-height:240px;overflow:auto}
.dsh-env-machine{display:flex;align-items:flex-start;gap:8px}
.dsh-env-machine-icon{display:flex;align-items:center;padding-top:1px;color:var(--dsh-env-accent-ink)}
.dsh-env-machine-copy{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.dsh-env-machine-title{display:flex;align-items:center;gap:5px;flex-wrap:wrap;font-weight:600;color:var(--dsh-env-ink)}
.dsh-env-machine-note{font-size:11.5px;line-height:1.5;color:var(--dsh-env-muted)}
.dsh-env-machine-error{font-size:11.5px;line-height:1.5;color:var(--dsh-env-danger-ink)}
.dsh-env-machine-actions{display:flex;align-items:center;gap:6px;flex-shrink:0;padding-top:1px}
.dsh-env-table{width:100%;border-collapse:separate;border-spacing:0;font-size:12px;border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:11px;overflow:hidden}
.dsh-env-table th{text-align:left;padding:8px 10px;background:rgba(31,35,41,.025);color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));font-weight:560;border-bottom:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));white-space:nowrap}
.dsh-env-table td{padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l1,#eef0f3);vertical-align:middle}
.dsh-env-table tr:last-child td{border-bottom:0}
.dsh-env-table tbody tr:hover{background:rgba(47,107,255,.035)}
.dsh-env-key{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:12px;font-weight:600;white-space:nowrap}
.dsh-env-value{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:11.5px;max-width:360px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted))}
.dsh-env-badge{display:inline-flex;align-items:center;border-radius:5px;padding:1px 6px;font-size:10.5px;line-height:17px;background:rgba(31,35,41,.06);color:var(--dsw-alias-label-secondary,var(--dsh-env-muted));white-space:nowrap}
.dsh-env-badge.secret{background:rgba(211,58,58,.08);color:var(--dsh-env-danger-ink)}
.dsh-env-badge.path{background:rgba(47,107,255,.08);color:var(--dsh-env-accent-ink)}
.dsh-env-badge.success{background:rgba(24,160,88,.1);color:var(--dsh-env-success-ink)}
.dsh-env-badge.info{background:rgba(47,107,255,.1);color:var(--dsh-env-accent-ink)}
.dsh-env-badge.warn{background:rgba(214,158,46,.13);color:var(--dsh-env-warning-ink)}
.dsh-env-badge.error{background:rgba(211,58,58,.1);color:var(--dsh-env-danger-ink)}
.dsh-env-badge.mask{background:rgba(124,92,255,.12);color:#5b3fc4}
.dsh-env-badge.lock{background:rgba(214,158,46,.15);color:#7a5200}
.dsh-env-toolview{border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:10px;padding:9px 11px;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2329);font-size:12px;line-height:1.5;margin:4px 0}
.dsh-env-toolview-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dsh-env-toolview-title{display:inline-flex;align-items:center;gap:6px;font-weight:650}
.dsh-env-toolview-domains{display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:7px}
.dsh-env-toolview-meta{display:flex;flex-direction:column;align-items:flex-start;gap:2px;margin-top:6px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));font-size:11.5px}
.dsh-env-toolview-error{margin-top:6px;color:var(--dsh-env-danger-ink);font-size:11.5px}
.dsh-env-toolview-raw{margin-top:7px}
.dsh-env-toolview-raw .dsh-env-codeblock{margin:5px 0 0;max-height:180px}
.dsh-env-codeblock{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:11.5px;line-height:1.6;white-space:pre;overflow:auto;max-height:260px;border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:9px;padding:9px 10px;background:rgba(31,35,41,.025);color:var(--dsw-alias-label-secondary,var(--dsh-env-muted))}
.dsh-env-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:9px}
.dsh-env-segment{display:inline-flex;border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:8px;padding:2px;background:rgba(31,35,41,.025)}
.dsh-env-segment button{border:0;background:transparent;border-radius:6px;padding:3px 8px;font-size:11.5px;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted));cursor:pointer;display:inline-flex;align-items:center;gap:5px}
.dsh-env-segment button.active{background:var(--dsw-alias-bg-base,#fff);color:var(--dsh-env-accent-ink);box-shadow:0 1px 3px rgba(16,24,40,.12);font-weight:600}
.dsh-env-count{font-size:10px;line-height:15px;padding:0 4px;border-radius:8px;background:rgba(31,35,41,.06);color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));font-variant-numeric:tabular-nums}
.dsh-env-segment button.active .dsh-env-count{background:rgba(47,107,255,.1);color:var(--dsh-env-accent-ink)}
.dsh-env-segment button:disabled{opacity:.45;cursor:not-allowed}
.dsh-env-sourcechain{display:flex;gap:4px;flex-wrap:wrap}
.dsh-env-sourcechain .dsh-env-badge{font-size:10px;line-height:16px}
.dsh-env-row-actions{display:flex;gap:1px;flex-wrap:wrap;align-items:center}
.dsh-env-input{border:1px solid var(--dsw-alias-border-l1,#dfe3e8);border-radius:8px;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2329);padding:6px 9px;font-size:12px;line-height:18px;outline:none;min-width:0}
.dsh-env-input:focus{border-color:var(--dsh-env-accent-strong);box-shadow:0 0 0 2px rgba(47,107,255,.12)}
.dsh-env-input.grow{flex:1}
.dsh-env-check{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted));cursor:pointer}
.dsh-env-empty{border:1px dashed var(--dsw-alias-border-l2,var(--dsh-env-line-strong));border-radius:12px;padding:30px 16px;text-align:center;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));font-size:12px;line-height:1.6}
.dsh-env-runtime-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(360px,1fr));gap:10px;align-items:start}
.dsh-env-runtime{border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:12px;padding:12px 13px;display:flex;flex-direction:column;gap:8px;min-width:0}
.dsh-env-runtime.has-active{border-color:rgba(24,160,88,.24)}
.dsh-env-runtime-top{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;min-width:0}
.dsh-env-runtime-top>div:first-child{min-width:0;flex:1}
.dsh-env-runtime-head{display:flex;flex-direction:column;gap:6px;min-width:0}
.dsh-env-runtime-title{display:flex;flex-direction:column;gap:5px;min-width:0}
.dsh-env-runtime-name{font-size:13px;font-weight:650;display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;line-height:1.45}
.dsh-env-runtime-title-text{min-width:0;overflow-wrap:anywhere}
.dsh-env-runtime-id{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:10px;font-weight:500;line-height:15px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:4px;padding:0 4px}
.dsh-env-runtime-root-line{display:flex;align-items:baseline;gap:6px;min-width:0}
.dsh-env-runtime-field-label{flex:0 0 auto;font-size:10px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint))}
.dsh-env-runtime-inline-note{font-size:10.5px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));flex:0 0 auto}
.dsh-env-runtime-tags{display:flex;flex-wrap:wrap;gap:4px 5px;min-width:0}
.dsh-env-runtime-tag{display:inline-flex;align-items:center;gap:4px;max-width:100%;min-width:0;border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:6px;padding:1px 6px;font-size:10.5px;line-height:17px;background:rgba(31,35,41,.02)}
.dsh-env-runtime-tag-label{color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));flex:0 0 auto}
.dsh-env-runtime-tag-value{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:10.5px;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted));overflow-wrap:anywhere;min-width:0}
.dsh-env-runtime-tag-note{color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));font-size:10px;white-space:nowrap}
.dsh-env-runtime-version-panel{display:flex;flex-direction:column;gap:6px;min-width:0;border:1px solid rgba(47,107,255,.14);background:rgba(47,107,255,.03);border-radius:10px;padding:8px 9px}
.dsh-env-runtime-version-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.dsh-env-runtime-version-label{font-size:10.5px;font-weight:600;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint))}
.dsh-env-runtime-version-head .dsh-env-btn{margin-left:auto;padding:2px 8px;font-size:11px}
.dsh-env-runtime-active{display:inline-flex;align-items:center;gap:5px;max-width:100%;border:1px solid rgba(24,160,88,.35);background:rgba(24,160,88,.09);color:var(--dsh-env-success-ink);border-radius:6px;padding:1px 6px;line-height:18px}
.dsh-env-runtime-active-version{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:11.5px;font-weight:650;overflow-wrap:anywhere}
.dsh-env-runtime-active-source{font-size:9.5px;font-weight:500;opacity:.78;white-space:nowrap}
.dsh-env-runtime-inactive{font-size:11px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint))}
.dsh-env-runtime-installed{display:flex;flex-direction:column;gap:5px;min-width:0}
.dsh-env-runtime-installed-label{display:flex;align-items:center;gap:5px;flex-wrap:wrap;font-size:10.5px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint))}
.dsh-env-runtime-installed-label .dsh-env-count{font-size:9.5px}
.dsh-env-version-chips{max-height:92px;overflow:auto;padding-right:2px}
.dsh-env-version-chip{display:inline-flex;align-items:center;gap:3px;font-size:11px;line-height:18px;padding:1px 7px;border-radius:6px}
.dsh-env-version-chip.active{border-color:rgba(24,160,88,.45);background:rgba(24,160,88,.1);color:var(--dsh-env-success-ink);font-weight:650}
.dsh-env-version-chip.active:hover{background:rgba(24,160,88,.14)}
.dsh-env-runtime-installed-empty{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:11px}
.dsh-env-runtime-actionsbar{display:flex;align-items:center;gap:4px;flex-wrap:wrap;padding-top:7px;border-top:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));margin-top:auto;min-width:0}
.dsh-env-runtime-actionsbar .dsh-env-card-actions{justify-content:flex-start}
.dsh-env-runtime-permission-note{font-size:10.5px}
.dsh-env-runtime-scope-hint{justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px}
.dsh-env-chip-tag.active{background:rgba(24,160,88,.14);color:var(--dsh-env-success-ink)}
span.dsh-env-chip{cursor:default}
button.dsh-env-chip:focus-visible,.dsh-env-use-option:focus-visible,.dsh-env-more summary:focus-visible{outline:2px solid var(--dsh-env-accent);outline-offset:2px}
.dsh-env-use-summary{display:flex;flex-direction:column;gap:4px;border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:10px;padding:8px 10px;background:rgba(47,107,255,.03);font-size:11.5px}
.dsh-env-use-summary-row{display:flex;align-items:baseline;gap:8px;min-width:0;line-height:1.55}
.dsh-env-use-summary-label{flex:0 0 68px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));font-size:10.5px}
.dsh-env-use-summary-value{flex:1;min-width:0;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted));overflow-wrap:anywhere}
.dsh-env-use-summary-path{font-size:11px;word-break:break-all}
.dsh-env-use-options{display:flex;flex-direction:column;gap:4px;max-height:260px;overflow:auto;padding:4px;border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:10px;background:var(--dsw-alias-bg-base,#fff)}
.dsh-env-use-option{display:flex;align-items:center;gap:7px;width:100%;border:1px solid transparent;border-radius:8px;background:transparent;padding:6px 8px;font-size:12px;color:var(--dsw-alias-label-primary,#1f2329);cursor:pointer;text-align:left;box-sizing:border-box}
.dsh-env-use-option:hover{background:rgba(31,35,41,.04)}
.dsh-env-use-option.selected{border-color:rgba(47,107,255,.3);background:rgba(47,107,255,.07)}
.dsh-env-radio-dot{width:12px;height:12px;border-radius:50%;border:1.5px solid var(--dsw-alias-border-l2,var(--dsh-env-line-strong));flex:0 0 auto;display:inline-block;box-sizing:border-box}
.dsh-env-use-option.selected .dsh-env-radio-dot{border:3px solid var(--dsh-env-accent-strong);background:var(--dsw-alias-bg-base,#fff)}
.dsh-env-use-option-version{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:12px;font-weight:600;flex:1;min-width:0;overflow-wrap:anywhere}
.dsh-env-use-option .dsh-env-chip-tag{margin-left:0;flex:0 0 auto}
.dsh-env-install-candidates{margin-top:6px}
.dsh-env-runtime-meta{font-size:11px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));line-height:1.55;overflow-wrap:anywhere;word-break:break-word}
.dsh-env-chips{display:flex;gap:5px;flex-wrap:wrap}
.dsh-env-chip{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:10.5px;border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:5px;padding:1px 5px;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted));background:transparent;cursor:pointer}
.dsh-env-chip:hover{background:rgba(31,35,41,.04)}
.dsh-env-chip.active{border-color:rgba(24,160,88,.4);background:rgba(24,160,88,.08);color:var(--dsh-env-success-ink)}
.dsh-env-chip.active:hover{background:rgba(24,160,88,.12)}
.dsh-env-chip-tag{margin-left:4px;font-family:var(--dsw-font-family,system-ui,sans-serif);font-size:9px;line-height:13px;padding:0 3px;border-radius:3px;background:rgba(47,107,255,.1);color:var(--dsh-env-accent-ink)}
.dsh-env-diag{display:flex;align-items:flex-start;gap:9px;border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:10px;padding:9px 11px;margin-bottom:7px}
.dsh-env-diag-dot{width:7px;height:7px;border-radius:50%;margin-top:6px;flex:0 0 auto;background:var(--dsh-env-faint)}
.dsh-env-diag-dot.error{background:#d33a3a}.dsh-env-diag-dot.warning{background:#d69e2e}.dsh-env-diag-dot.info{background:#2f6bff}
.dsh-env-diag-body{min-width:0;flex:1}
.dsh-env-diag-msg{font-size:12px;line-height:1.55}
.dsh-env-diag-meta{font-size:11px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));margin-top:3px;line-height:1.5;word-break:break-word}
.dsh-env-overlay{position:fixed;inset:0;z-index:12000;background:rgba(16,24,40,.38);display:flex;align-items:center;justify-content:center;padding:20px}
.dsh-env-modal{width:620px;max-width:94vw;max-height:86vh;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2329);border-radius:14px;box-shadow:0 24px 70px rgba(16,24,40,.26);overflow:hidden}
.dsh-env-modal-head{display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line))}
.dsh-env-modal-title{font-size:14px;font-weight:650}
.dsh-env-modal-body{padding:14px 16px;overflow:auto;min-height:0;font-size:12.5px;line-height:1.6}
.dsh-env-modal-foot{display:flex;justify-content:flex-end;flex-wrap:wrap;gap:8px;padding:11px 16px;border-top:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line))}
.dsh-env-field{display:flex;flex-direction:column;gap:5px;margin-bottom:10px}
.dsh-env-field label{font-size:11.5px;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted))}
.dsh-env-field .dsh-env-input{width:100%;box-sizing:border-box}
.dsh-env-diff{width:100%;border-collapse:collapse;font-size:12px}
.dsh-env-diff td{padding:5px 6px;border-bottom:1px solid rgba(31,35,41,.07);vertical-align:top}
.dsh-env-diff td:first-child{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);white-space:nowrap;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted))}
.dsh-env-diff .add{color:var(--dsh-env-success-ink)}.dsh-env-diff .remove{color:var(--dsh-env-danger-ink)}
.dsh-env-toast{position:fixed;right:22px;bottom:22px;z-index:13000;max-width:360px;padding:9px 13px;border-radius:9px;background:#1f2329;color:#fff;font-size:12px;line-height:1.5;box-shadow:0 10px 30px rgba(16,24,40,.25)}
.dsh-env-toast.error{background:var(--dsh-env-danger-ink)}
.dsh-env-spin{width:13px;height:13px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;display:inline-block;animation:dsh-env-spin .7s linear infinite}
@keyframes dsh-env-spin{to{transform:rotate(360deg)}}
.dsh-env-link{border:0;background:transparent;padding:0;color:var(--dsh-env-accent-strong);font-size:12px;cursor:pointer}
.dsh-env-kbd{font-family:var(--ds-font-family-code,monospace);font-size:10.5px;background:rgba(31,35,41,.06);padding:1px 4px;border-radius:4px}
.dsh-env-code{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:12px;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted))}
.dsh-env-install-target{border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:9px;padding:8px 10px;margin-top:10px;background:rgba(47,107,255,.035);line-height:1.65;word-break:break-all}
.dsh-env-install-target .dsh-env-code{font-size:11.5px}
.dsh-env-install-target .dsh-env-muted{margin-top:2px}
.dsh-env-icon{display:block}
.dsh-env-btn:focus-visible,.dsh-env-link:focus-visible,.dsh-env-tab:focus-visible,.dsh-env-scope:focus-visible{outline:2px solid var(--dsh-env-accent);outline-offset:2px}
@media (prefers-reduced-motion:reduce){.dsh-env-spin{animation:none}.dsh-env-btn{transition:none}}
@media (max-width:900px){.dsh-env-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.dsh-env-runtime-grid{grid-template-columns:1fr}}
@media (max-width:560px){.dsh-env-grid{grid-template-columns:1fr 1fr}.dsh-env-value{max-width:160px}.dsh-env-head{padding:14px 14px 10px}.dsh-env-scroll{padding:0 14px 20px}.dsh-env-tabs{padding-left:14px}.dsh-env-feedback-label,.dsh-env-github-label{display:none}}
.dsh-env-toolbar-between{justify-content:space-between;align-items:flex-start}
.dsh-env-runtime-toolbar{align-items:center;justify-content:flex-start}
.dsh-env-runtime-actions{margin-top:-3px}
.dsh-env-runtime-native-root{display:flex;align-items:baseline;gap:4px;min-width:0}
.dsh-env-runtime-native-root .dsh-env-runtime-root{flex:1;min-width:0}
.dsh-env-customize{border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:12px;padding:12px;margin:4px 0 12px;background:rgba(31,35,41,.018)}
.dsh-env-customize-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px}
.dsh-env-customize-group{margin-top:8px}
.dsh-env-customize-label{font-size:11px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));margin-bottom:5px}
.dsh-env-customize-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 7px;border-radius:8px;background:var(--dsw-alias-bg-base,#fff);border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));margin-bottom:4px}
.dsh-env-customize-actions{display:inline-flex;align-items:center;gap:3px}
.dsh-env-collapse-btn{border:0;background:transparent;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));cursor:pointer;border-radius:6px;width:22px;height:22px;display:inline-flex;align-items:center;justify-content:center;font-size:11px;padding:0}
.dsh-env-collapse-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(31,35,41,.06));color:var(--dsw-alias-label-primary,#1f2329)}
.dsh-env-collapse-btn:focus-visible{outline:2px solid var(--dsh-env-accent);outline-offset:2px}
.dsh-env-card-actions{display:inline-flex;align-items:center;gap:2px;flex-wrap:wrap;justify-content:flex-end}
.dsh-env-runtime-root{font-family:var(--ds-font-family-code,"SFMono-Regular",Consolas,monospace);font-size:11px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-env-more{position:relative;margin-left:auto}
.dsh-env-more summary{list-style:none;cursor:pointer;font-size:11.5px;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));padding:3px 7px;border-radius:6px;user-select:none}
.dsh-env-more summary::-webkit-details-marker{display:none}
.dsh-env-more summary:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(31,35,41,.06))}
.dsh-env-more-actions{display:none}
.dsh-env-more[open] .dsh-env-more-actions{position:absolute;right:0;top:calc(100% + 4px);z-index:30;display:flex;flex-direction:column;align-items:stretch;gap:2px;min-width:118px;padding:5px;border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:10px;background:var(--dsw-alias-bg-base,#fff);box-shadow:0 10px 30px rgba(16,24,40,.16)}
.dsh-env-more-actions .dsh-env-btn{justify-content:flex-start;white-space:nowrap}
.dsh-env-runtime-list{display:flex;flex-direction:column;gap:8px}
.dsh-env-runtime-list .dsh-env-runtime{padding:10px 12px}
.dsh-env-compact .dsh-env-runtime{padding:9px 11px;gap:6px}
.dsh-env-compact .dsh-env-card-actions{gap:0}
.dsh-env-compact .dsh-env-chip{padding:0 4px}
.dsh-env-compact .dsh-env-runtime-version-panel{padding:6px 7px;gap:4px}
.dsh-env-compact .dsh-env-version-chips{max-height:64px}
.dsh-env-compact .dsh-env-runtime-tags{gap:3px 4px}
.dsh-env-select-list{max-height:280px;overflow:auto;margin-top:8px;border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:10px;padding:4px}
.dsh-env-select-row{margin-bottom:2px;padding:5px 7px;border-radius:7px;align-items:center;cursor:pointer}
.dsh-env-select-row:hover{background:rgba(31,35,41,.035)}
@media (max-width:560px){.dsh-env-customize-row{flex-wrap:wrap}.dsh-env-card-actions{justify-content:flex-start}}
.dsh-env-terminal-boundary{border:1px solid rgba(47,107,255,.22);background:rgba(47,107,255,.045);border-radius:12px;padding:11px 13px;margin:0 0 12px}
.dsh-env-terminal-boundary-head{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.dsh-env-terminal-boundary-head strong{font-size:13px;font-weight:650}
.dsh-env-terminal-copy{font-size:12px;line-height:1.62;margin:6px 0 4px;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted))}
.dsh-env-terminal-sub{font-size:11.5px;font-weight:600;color:var(--dsh-env-ink);margin-top:6px}
.dsh-env-terminal-list{margin:3px 0 0;padding-left:18px;font-size:11.5px;line-height:1.65;color:var(--dsw-alias-label-secondary,var(--dsh-env-muted))}
.dsh-env-terminal-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-bottom:12px}
.dsh-env-terminal-card{border:1px solid var(--dsw-alias-border-l1,var(--dsh-env-line));border-radius:12px;padding:12px 13px;background:var(--dsw-alias-bg-base,#fff);display:flex;flex-direction:column;gap:8px;min-width:0;margin-bottom:10px}
.dsh-env-terminal-grid .dsh-env-terminal-card{margin-bottom:0}
.dsh-env-terminal-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.dsh-env-terminal-card-head h3{margin:0;font-size:13px;font-weight:650}
.dsh-env-terminal-meta{display:flex;flex-direction:column;gap:3px;font-size:11.5px;line-height:1.55;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint));word-break:break-word}
.dsh-env-terminal-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dsh-env-terminal-note{font-size:11.5px;line-height:1.58;color:var(--dsw-alias-label-tertiary,var(--dsh-env-faint))}
.dsh-env-terminal-note.warn{color:var(--dsh-env-warning-ink)}
.dsh-env-terminal-table-wrap{overflow-x:auto;max-width:100%;border-radius:11px}
.dsh-env-terminal-table{min-width:430px;font-size:11.5px}
.dsh-env-terminal-table td{padding:7px 9px}
.dsh-env-terminal-path{max-width:360px;word-break:break-all;line-height:1.5}
.dsh-env-terminal-path code{white-space:normal;word-break:break-all}
.dsh-env-terminal-key{border:0;background:transparent;padding:0;cursor:pointer;color:var(--dsh-env-accent-ink);text-align:left}
.dsh-env-terminal-key:hover{text-decoration:underline}
.dsh-env-terminal-key:focus-visible{outline:2px solid var(--dsh-env-accent);outline-offset:2px;border-radius:3px}
.dsh-env-terminal-shell-name{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dsh-env-terminal-managed{display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap}
.dsh-env-terminal-result{border:1px dashed var(--dsh-env-line-strong);border-radius:8px;padding:6px 9px;font-size:11.5px;line-height:1.5;color:var(--dsh-env-accent-ink);background:rgba(47,107,255,.045);word-break:break-word}
.dsh-env-segment button:focus-visible,.dsh-env-terminal-card button:focus-visible{outline:2px solid var(--dsh-env-accent);outline-offset:2px}
@media (max-width:900px){.dsh-env-terminal-grid{grid-template-columns:1fr}}
@media (max-width:560px){.dsh-env-terminal-card{padding:10px 11px}.dsh-env-terminal-table{min-width:380px}}
`;
