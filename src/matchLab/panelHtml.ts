import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { MATCH_LAB_ENGINE_VERSION } from './defaults';
import { MATCH_LAB_DIRNAME, MATCHING_PIPELINE_GATE_FILENAME } from './matchingGate';
import { AGENT_SUGGESTIONS_SUFFIX, FILL_RATE_CACHE_SUFFIX, readAgentSuggestions } from './sidecar';
import { applyAgentSuggestions } from './workbook';
import type { EntityWorkbook } from './workbook';

const REMOVED_TABS = new Set(['How to use']);
const REMOVED_RULE_ACTIVITY_COLUMNS = new Set([
	'Type',
	'Status',
	'Sampled pairs',
	'Profiles with all rule keys populated',
]);

function currentDocsWording(docs: string): string {
	return docs.replace(/ out of every tab\.$/, ' out.').replace(/\bMatch Lab\b/g, 'Analyse Match Rules');
}

/** Workbooks saved before these were dropped or renamed still carry them on disk. */
function withoutRemovedParts(workbook: EntityWorkbook): EntityWorkbook {
	const tabs = { ...workbook.tabs };
	for (const name of REMOVED_TABS) delete tabs[name];
	for (const [name, tab] of Object.entries(tabs)) {
		if (tab.docs) tabs[name] = { ...tab, docs: currentDocsWording(tab.docs) };
	}
	const activity = tabs['Rule Activity'];
	if (activity) {
		tabs['Rule Activity'] = {
			...activity,
			columns: activity.columns.filter(c => !REMOVED_RULE_ACTIVITY_COLUMNS.has(c)),
		};
	}
	return {
		...workbook,
		tabOrder: workbook.tabOrder.filter(name => !REMOVED_TABS.has(name)),
		tabs,
	};
}

export async function loadEntityWorkbooks(tenantRoot: string): Promise<EntityWorkbook[]> {
	const dir = path.join(tenantRoot, MATCH_LAB_DIRNAME);
	let names: string[] = [];
	try {
		names = await fs.readdir(dir);
	} catch {
		return [];
	}
	const workbooks: EntityWorkbook[] = [];
	for (const name of names) {
		if (!name.endsWith('.json') || name === MATCHING_PIPELINE_GATE_FILENAME) continue;
		// Companion sidecars share the directory but are not workbooks.
		if (name.endsWith(FILL_RATE_CACHE_SUFFIX) || name.endsWith(AGENT_SUGGESTIONS_SUFFIX)) {
			continue;
		}
		try {
			const text = await fs.readFile(path.join(dir, name), 'utf8');
			const parsed = JSON.parse(text) as EntityWorkbook;
			// A sidecar from an older engine uses different tab and column names; showing it
			// beside a current one is what made a scoped run look tenant-wide.
			if (
				parsed
				&& typeof parsed.entityType === 'string'
				&& Array.isArray(parsed.tabOrder)
				&& parsed.engineVersion === MATCH_LAB_ENGINE_VERSION
			) {
				// The skill's proposals and an imported analyzer result both land here, so
				// reopening the panel is enough to see them — no re-run needed.
				workbooks.push(
					applyAgentSuggestions(
						withoutRemovedParts(parsed),
						await readAgentSuggestions(tenantRoot, parsed.entityType),
					),
				);
			}
		} catch {
			/* skip unreadable sidecar */
		}
	}
	workbooks.sort((a, b) => a.entityType.localeCompare(b.entityType));
	return workbooks;
}

function escapeHtml(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

function embedJson(data: unknown): string {
	return JSON.stringify(data).replace(/</g, '\\u003c');
}

export interface MatchLabShellParams {
	nonce: string;
	csp: string;
	scriptSrc?: string;
	cssText?: string;
	workbooks: EntityWorkbook[];
	selectedEntity?: string;
}

/**
 * Nonced HTML shell; the webview script renders the single rule table and its dialogs.
 * `default-src 'none'`; styles and scripts use the nonce.
 */
export function matchLabShellHtml(params: MatchLabShellParams): string {
	const selected =
		params.workbooks.find(w => w.entityType === params.selectedEntity) ?? params.workbooks[0];
	// A single entity type is already named in the panel's tab title, so there is no picker.
	const picker =
		params.workbooks.length > 1
			? `<div class="toolbar"><label class="picker">Entity
<select id="entity-picker">${params.workbooks
					.map(
						w =>
							`<option value="${escapeHtml(w.entityType)}"${w === selected ? ' selected' : ''}>${escapeHtml(w.entityType)}</option>`,
					)
					.join('')}</select></label></div>`
			: '';
	const style = params.cssText
		? `<style nonce="${params.nonce}">${params.cssText}</style>`
		: '';
	const script = params.scriptSrc
		? `<script nonce="${params.nonce}" src="${params.scriptSrc}"></script>`
		: '';
	return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="${params.csp}">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<title>Analyse Match Rules</title>
	${style}
</head>
<body>
	<div class="shell">
		${picker}
		<main id="sheet"></main>
	</div>
	<dialog id="detail-dialog">
		<div class="dialog-head">
			<div>
				<h2 id="detail-title"></h2>
				<p id="detail-subtitle"></p>
			</div>
			<button type="button" id="detail-close" aria-label="Close" title="Close (Esc)">&#x2715;</button>
		</div>
		<div class="dialog-body" id="detail-body"></div>
	</dialog>
	<script nonce="${params.nonce}" type="application/json" id="match-lab-data">${embedJson({
		workbooks: params.workbooks,
		selectedEntity: selected?.entityType ?? '',
	})}</script>
	${script}
</body>
</html>`;
}

export function matchLabCsp(nonce: string): string {
	return `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';`;
}

/** The logo is inlined as a data URI, so the CSP allows `img-src data:`. */
export function matchLabLoadingCsp(nonce: string): string {
	return `default-src 'none'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';`;
}

/** Shown while a run is in progress; the host posts `loadingDone` or `loadingFailed`. */
export function matchLabLoadingHtml(params: { nonce: string; csp: string; entity: string; logoSrc: string }): string {
	return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="${params.csp}">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<title>Analyse Match Rules</title>
	<style nonce="${params.nonce}">
		:root {
			color-scheme: light dark;
			--bg: var(--vscode-editor-background, #1e1e1e);
			--fg: var(--vscode-editor-foreground, #e0e0e0);
			--muted: var(--vscode-descriptionForeground, #9a9a9a);
			--bad: var(--vscode-errorForeground, #f14c4c);
		}
		* { box-sizing: border-box; }
		html, body { height: 100%; margin: 0; }
		body {
			display: flex; align-items: center; justify-content: center;
			background: var(--bg); color: var(--fg);
			font: 13px/1.5 var(--vscode-font-family, system-ui, sans-serif);
		}
		.wrap { width: min(520px, 92vw); display: flex; flex-direction: column; align-items: center; gap: 26px; }
		.stage { position: relative; width: 96px; height: 96px; }
		.logo {
			position: relative; z-index: 1; width: 96px; height: 96px; border-radius: 50%;
			animation: breathe 2.4s ease-in-out infinite;
		}
		.ring {
			position: absolute; inset: 0; border-radius: 50%;
			border: 2px solid #1fb6ff; opacity: 0;
			animation: ring 2.4s ease-out infinite;
		}
		.ring.second { animation-delay: 1.2s; }
		@keyframes breathe { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.06); } }
		@keyframes ring { 0% { transform: scale(1); opacity: .45; } 100% { transform: scale(1.7); opacity: 0; } }
		h1 { font-size: 17px; font-weight: 600; margin: 0; text-align: center; }
		.hint { color: var(--muted); font-size: 12px; text-align: center; margin-top: 6px; }
		.failed .hint, .failed .stage { display: none; }
		.error { display: none; color: var(--bad); text-align: center; white-space: pre-line; }
		.failed .error { display: block; }
	</style>
</head>
<body>
	<div class="wrap" id="wrap">
		<div class="stage" aria-hidden="true">
			<div class="ring"></div>
			<div class="ring second"></div>
			${params.logoSrc ? `<img class="logo" src="${params.logoSrc}" alt="">` : ''}
		</div>
		<div>
			<h1 id="heading">Analysing match rules for the entity: ${escapeHtml(params.entity)}</h1>
			<div class="hint">Large tenants can take some time.</div>
		</div>
		<div class="error" id="error"></div>
	</div>
	<script nonce="${params.nonce}">
	(() => {
		window.addEventListener('message', (event) => {
			const msg = event.data || {};
			if (msg.type === 'loadingDone') {
				document.getElementById('heading').textContent = 'Opening results\\u2026';
			} else if (msg.type === 'loadingFailed') {
				document.getElementById('wrap').classList.add('failed');
				document.getElementById('heading').textContent = 'Analyse Match Rules stopped';
				document.getElementById('error').textContent = msg.message || 'Something went wrong.';
			}
		});
	})();
	</script>
</body>
</html>`;
}
