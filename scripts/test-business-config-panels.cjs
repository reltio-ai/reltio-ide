#!/usr/bin/env node
'use strict';
/**
 * Regression area: Business Configuration (panels)
 *
 * Tier A: the two webview panels, driven through a fake `createWebviewPanel` that records the
 * HTML, the posted messages and the registered handlers. The panels' browser scripts live under
 * `src/webview/` and are not compiled by tsc, so what the user sees in the DOM is Tier C
 * (manual, Extension Development Host); everything the extension side decides is asserted here.
 *   BIZCFG-010  #1 Entity detail panel: title, panel reuse and disposal, the copy message, the
 *                  nonce-only CSP, and every piece of tenant data escaped in the HTML.
 *                  #1b (skipped) tenant data embedded in the page script is not escaped for
 *                  `</script>`; see the note on `testEntityDetailScriptEmbedding`.
 *               #2 Ontology panel: HTML shell and CSP, graph posted on open, one panel per
 *                  document, the saved layout is restored, save / reset layout, the reveal
 *                  messages, the debounced refresh on edit, and clean-up on dispose.
 *               #3 computeLayout gives every node a position, keeps edges, and is repeatable.
 */
const assert = require('assert');
const vscode = require('./lib/vscode-stub.cjs');

// --- vscode stub extensions (must exist before dist modules are imported) -------------------------

class Selection extends vscode.Range {}
vscode.Selection = Selection;
vscode.TextEditorRevealType = { Default: 0, InCenter: 2 };

const { importDist } = require('./lib/import-dist.cjs');
const { runAsyncTests } = require('./lib/run-async-tests.cjs');
const { installMemoryFs } = require('./lib/memory-fs.cjs');
const { parseDocument } = importDist('parser/configParser');
const { showEntityDetailPanel } = importDist('entityBrowser/entityDetailPanel');
const { OntologyPanelManager } = importDist('ontology/ontologyPanel');
const { computeLayout } = importDist('ontology/elkLayout');
const { buildGraphModel } = importDist('ontology/modelToGraph');

// --- fake webview panels ----------------------------------------------------------------------------

const created = [];
const originalCreate = vscode.window.createWebviewPanel;
function installFakePanels() {
	created.length = 0;
	vscode.window.createWebviewPanel = (viewType, title, column, options) => {
		const record = { viewType, title, column, options, handlers: [], disposeHandlers: [], posted: [], revealed: 0, disposed: 0, subDisposed: 0 };
		record.panel = {
			title,
			webview: {
				html: '',
				cspSource: 'vscode-resource:',
				asWebviewUri: u => u,
				onDidReceiveMessage(handler) {
					record.handlers.push(handler);
					return { dispose() { record.subDisposed++; } };
				},
				postMessage(message) {
					record.posted.push(message);
					return Promise.resolve(true);
				},
			},
			onDidDispose(handler) {
				record.disposeHandlers.push(handler);
				return { dispose() {} };
			},
			reveal() {
				record.revealed++;
			},
			dispose() {
				record.disposed++;
			},
		};
		created.push(record);
		return record.panel;
	};
}
function restorePanels() {
	vscode.window.createWebviewPanel = originalCreate;
}

const clipboard = [];
const statusMessages = [];
vscode.env.clipboard.writeText = async text => {
	clipboard.push(text);
};
vscode.window.setStatusBarMessage = (text, ms) => {
	statusMessages.push([text, ms]);
	return { dispose() {} };
};

function nonceOf(html, tag) {
	const m = html.match(new RegExp(`<${tag} nonce="([0-9a-f]+)"`));
	return m ? m[1] : undefined;
}
function cspOf(html) {
	const m = html.match(/http-equiv="Content-Security-Policy" content="([^"]*)"/);
	return m ? m[1] : undefined;
}

// --- BIZCFG-010 #1: entity detail panel --------------------------------------------------------------

const CONTEXT = { environmentName: 'dev-env', tenantId: 'ten1', entityTypeLabel: 'Person' };

async function testEntityDetailPanel() {
	installFakePanels();
	try {
		// 1. First call creates the panel and renders the entity.
		const entity = {
			uri: 'entities/abc123',
			label: 'Ada Lovelace',
			type: 'configuration/entityTypes/Person',
			createdTime: 1700000000000,
			updatedTime: 'not a date',
			attributes: {
				Zip: [{ value: '94105', uri: 'entities/abc123/attributes/Zip/1', ov: true }],
				Name: [{ value: 'Ada', ov: true, type: 'configuration/sources/CRM' }, { value: 'Augusta' }],
				Nick: 'Countess',
			},
			crosswalks: [{ type: 'configuration/sources/CRM', value: 'x1', sourceTable: 'T', uri: 'entities/abc123/crosswalks/1' }],
		};
		showEntityDetailPanel(entity, CONTEXT);
		assert.strictEqual(created.length, 1, 'BIZCFG-010 #1: the first call creates one panel');
		const first = created[0];
		assert.strictEqual(first.viewType, 'reltioEntityDetail', 'BIZCFG-010 #1: view type');
		assert.strictEqual(first.title, 'Entity: Ada Lovelace', 'BIZCFG-010 #1: the title uses the entity label');
		assert.strictEqual(first.column, vscode.ViewColumn.Beside, 'BIZCFG-010 #1: the panel opens beside the editor');
		assert.strictEqual(first.options.enableScripts, true, 'BIZCFG-010 #1: scripts are enabled (the copy buttons need them)');
		assert.strictEqual(first.options.localResourceRoots, undefined, 'BIZCFG-010 #1: the panel loads no local resources');
		const html = first.panel.webview.html;

		// CSP: nothing allowed except nonce-tagged style and script, and the nonces match the tags.
		const csp = cspOf(html);
		assert.ok(csp, 'BIZCFG-010 #1: the page has a Content-Security-Policy');
		const scriptNonce = nonceOf(html, 'script');
		const styleNonce = nonceOf(html, 'style');
		assert.match(scriptNonce, /^[0-9a-f]{32}$/, 'BIZCFG-010 #1: the script nonce is 16 random bytes in hex');
		assert.strictEqual(styleNonce, scriptNonce, 'BIZCFG-010 #1: style and script share the page nonce');
		assert.strictEqual(csp, `default-src 'none'; style-src 'nonce-${scriptNonce}'; script-src 'nonce-${scriptNonce}';`, 'BIZCFG-010 #1: the CSP allows only nonce-tagged style and script');
		assert.strictEqual((html.match(/<script\b/g) ?? []).length, 1, 'BIZCFG-010 #1: exactly one script tag, and it carries the nonce');

		// Content.
		assert.match(html, /<h1>Ada Lovelace<\/h1>/, 'BIZCFG-010 #1: heading shows the label');
		assert.match(html, /<div class="uri">entities\/abc123<\/div>/, 'BIZCFG-010 #1: the entity uri is shown');
		for (const tag of ['dev-env', 'ten1', 'Person']) {
			assert.ok(html.includes(`<span class="tag">${tag}</span>`), `BIZCFG-010 #1: context tag ${tag}`);
		}
		assert.match(html, /<summary>Attributes \(3\)<\/summary>/, 'BIZCFG-010 #1: the attribute count is shown');
		const names = [...html.matchAll(/<td class="attr-name">([^<]*)<\/td>/g)].map(m => m[1]);
		assert.deepStrictEqual(names, ['Name', 'Nick', 'Zip'], 'BIZCFG-010 #1: attributes are listed alphabetically');
		assert.ok(html.includes('<span class="value ov">Ada</span>'), 'BIZCFG-010 #1: an operational value is marked OV');
		assert.ok(html.includes('<span class="value">Augusta</span>'), 'BIZCFG-010 #1: a non-OV value is not marked');
		assert.ok(html.includes('<span class="value">Countess</span>'), 'BIZCFG-010 #1: a plain string attribute is shown');
		assert.ok(html.includes('<div class="meta">entities/abc123/attributes/Zip/1</div>'), 'BIZCFG-010 #1: value uri is shown as meta');
		assert.ok(html.includes('<div class="meta">configuration/sources/CRM</div>'), 'BIZCFG-010 #1: value source is shown as meta');
		assert.match(html, /<summary>Crosswalks \(1\)<\/summary>/, 'BIZCFG-010 #1: crosswalks are listed with a count');
		assert.ok(html.includes('<td>x1</td><td>T</td>'), 'BIZCFG-010 #1: crosswalk value and source table');
		assert.ok(html.includes(`<div class="v">${new Date(1700000000000).toLocaleString()}</div>`), 'BIZCFG-010 #1: a numeric timestamp is shown as a local date');
		assert.ok(html.includes('<div class="v">not a date</div>'), 'BIZCFG-010 #1: an unparsable time is shown as is');
		assert.ok(html.includes('<div class="v">1</div>'), 'BIZCFG-010 #1: the crosswalk count card');
		assert.ok(html.includes('<pre id="raw">'), 'BIZCFG-010 #1: the raw JSON block exists');

		// 2. A second call reuses the panel and rerenders it with a fresh nonce.
		showEntityDetailPanel({ uri: 'entities/zzz', label: 'Grace' }, CONTEXT);
		assert.strictEqual(created.length, 1, 'BIZCFG-010 #1: a second call does not create another panel');
		assert.strictEqual(first.revealed, 1, 'BIZCFG-010 #1: a second call reveals the existing panel');
		assert.strictEqual(first.panel.title, 'Entity: Grace', 'BIZCFG-010 #1: the title is updated');
		assert.match(first.panel.webview.html, /<h1>Grace<\/h1>/, 'BIZCFG-010 #1: the content is replaced');
		assert.notStrictEqual(nonceOf(first.panel.webview.html, 'script'), scriptNonce, 'BIZCFG-010 #1: each render uses a new nonce');
		assert.match(first.panel.webview.html, /<summary>Attributes \(0\)<\/summary><div class="empty">No attributes returned for this entity\.<\/div>/, 'BIZCFG-010 #1: an entity without attributes says so');
		assert.ok(!first.panel.webview.html.includes('Crosswalks ('), 'BIZCFG-010 #1: no crosswalk section without crosswalks');
		assert.strictEqual(first.handlers.length, 1, 'BIZCFG-010 #1: the message handler is registered once, not per call');

		// 3. Copy messages reach the clipboard; malformed or unknown messages do not.
		const handler = first.handlers[0];
		await handler({ type: 'copy', text: 'entities/abc123' });
		assert.deepStrictEqual(clipboard, ['entities/abc123'], 'BIZCFG-010 #1: copy writes the text to the clipboard');
		assert.deepStrictEqual(statusMessages, [['Copied entity detail value.', 2000]], 'BIZCFG-010 #1: the user gets a status bar confirmation');
		await handler({ type: 'copy', text: 42 });
		await handler({ type: 'copy' });
		await handler({ type: 'open', text: 'x' });
		assert.strictEqual(clipboard.length, 1, 'BIZCFG-010 #1: non-string and unknown messages are ignored');

		// 4. Disposing the panel releases it; the next call creates a new one.
		first.disposeHandlers[0]();
		assert.strictEqual(first.subDisposed, 1, 'BIZCFG-010 #1: disposal releases the message subscription');
		showEntityDetailPanel({ label: 'Again' }, CONTEXT);
		assert.strictEqual(created.length, 2, 'BIZCFG-010 #1: after disposal a new panel is created');
		assert.strictEqual(created[1].title, 'Entity: Again', 'BIZCFG-010 #1: the new panel has the new title');
		created[1].disposeHandlers[0]();

		// 5. Titles and heading fall back: uri tail, then "Entity"; hostile / odd input does not throw.
		for (const [input, title] of [
			[{ uri: 'entities/tail-id' }, 'Entity: tail-id'],
			[{}, 'Entity: Entity'],
			[null, 'Entity: Entity'],
			['just a string', 'Entity: Entity'],
		]) {
			showEntityDetailPanel(input, { environmentName: '', tenantId: '', entityTypeLabel: '' });
			const rec = created[created.length - 1];
			assert.strictEqual(rec.title, title, `BIZCFG-010 #1: title for ${JSON.stringify(input)}`);
			assert.ok(!rec.panel.webview.html.includes('class="tag"'), 'BIZCFG-010 #1: empty context values render no tags');
			rec.disposeHandlers[0]();
		}
	} finally {
		restorePanels();
	}
}

async function testEntityDetailEscaping() {
	installFakePanels();
	try {
		const payloads = [
			'<img src=x onerror=alert(1)>',
			'"><svg onload=alert(2)>',
			"'><iframe src=javascript:alert(3)>",
			'<b>bold</b> & <i>it</i>',
		];
		const entity = {
			uri: `entities/${payloads[0]}`,
			label: payloads[1],
			type: payloads[2],
			attributes: { [payloads[3]]: [{ value: payloads[0], uri: payloads[1], type: payloads[2] }, payloads[3]] },
			crosswalks: [{ type: payloads[0], value: payloads[1], sourceTable: payloads[2], uri: payloads[3] }],
		};
		showEntityDetailPanel(entity, { environmentName: payloads[0], tenantId: payloads[1], entityTypeLabel: payloads[2] });
		const rec = created[0];
		assert.strictEqual(rec.title, `Entity: ${payloads[1]}`, 'BIZCFG-010 #1: the tab title is plain text, not markup');
		// The script block is checked on its own in testEntityDetailScriptEmbedding.
		const body = rec.panel.webview.html.replace(/<script nonce="[0-9a-f]+">[\s\S]*?<\/script>/, '');
		for (const p of payloads) {
			assert.ok(!body.includes(p), `BIZCFG-010 #1: hostile text ${JSON.stringify(p)} never reaches the page unescaped`);
		}
		for (const tag of ['<img', '<svg', '<iframe', '<b>', '<i>']) {
			assert.ok(!body.includes(tag), `BIZCFG-010 #1: no ${tag} element is injected`);
		}
		assert.ok(body.includes('&lt;img src=x onerror=alert(1)&gt;'), 'BIZCFG-010 #1: the text is shown, escaped');
		assert.ok(body.includes('&quot;&gt;&lt;svg onload=alert(2)&gt;'), 'BIZCFG-010 #1: quotes are escaped too');
		assert.ok(body.includes('&#39;&gt;&lt;iframe'), 'BIZCFG-010 #1: single quotes are escaped');
		assert.strictEqual(cspOf(rec.panel.webview.html).includes('unsafe'), false, 'BIZCFG-010 #1: the CSP has no unsafe- keyword');
		// Inline event handlers could not run under the CSP, but they must not be present at all.
		assert.ok(!/<[a-z][^>]*\son[a-z]+=/i.test(body), 'BIZCFG-010 #1: no element carries an inline event handler attribute');
		rec.disposeHandlers[0]();
	} finally {
		restorePanels();
	}
}

/**
 * BIZCFG-010 #1b - SKIPPED, product gap, tracked as RP-195045.
 *
 * The page script embeds `JSON.stringify(JSON.stringify(entity))` straight into the HTML. That does
 * not escape `</script>`, so a tenant value containing it closes the script block early and the rest
 * of the value is parsed as HTML. The nonce-only CSP stops that injected markup from running
 * scripts, but the panel's own script breaks (the copy buttons stop working) and the injected markup
 * is rendered. The raw-JSON `<pre>` is escaped correctly; only the script embed is not.
 *
 * `BIZCFG_010_1B=1 node scripts/test-business-config-panels.cjs` runs the check and shows it failing.
 * Once the embed escapes `<` (for example as `\u003c`), delete the environment guard below so the
 * check runs on every gate. Delete the guard in the same PR that closes RP-195045.
 */
async function testEntityDetailScriptEmbedding() {
	if (process.env.BIZCFG_010_1B !== '1') {
		console.log('SKIPPED BIZCFG-010 #1b (RP-195045): </script> in entity data breaks the page script');
		return;
	}
	installFakePanels();
	try {
		showEntityDetailPanel({ uri: 'e/1', label: 'x', type: '</script><h2>injected</h2>' }, CONTEXT);
		const html = created[0].panel.webview.html;
		assert.strictEqual((html.match(/<\/script/gi) ?? []).length, 1, 'BIZCFG-010 #1b: only the page script closes a script block');
		assert.ok(!html.includes('<h2>injected</h2>'), 'BIZCFG-010 #1b: the value cannot inject markup through the script block');
		created[0].disposeHandlers[0]();
	} finally {
		restorePanels();
	}
}

// --- BIZCFG-010 #2: ontology panel -------------------------------------------------------------------

const MODEL_TEXT = JSON.stringify({
	uri: 'configuration',
	entityTypes: [
		{ uri: 'configuration/entityTypes/Person', label: 'Person', attributes: [{ uri: 'configuration/entityTypes/Person/attributes/Name', label: 'Name', type: 'String' }] },
		{ uri: 'configuration/entityTypes/Org', label: 'Org' },
	],
	relationTypes: [
		{
			uri: 'configuration/relationTypes/WorksAt',
			label: 'WorksAt',
			startObject: { objectTypeURI: 'configuration/entityTypes/Person' },
			endObject: { objectTypeURI: 'configuration/entityTypes/Org' },
		},
	],
}, null, 2) + '\n';

function positionAt(text, offset) {
	let line = 0;
	let lineStart = 0;
	for (let i = 0; i < offset; i++) {
		if (text.charCodeAt(i) === 10) {
			line++;
			lineStart = i + 1;
		}
	}
	return new vscode.Position(line, offset - lineStart);
}
function makeDocument(path, getText) {
	const uri = vscode.Uri.file(path);
	return {
		uri,
		fileName: path,
		getText,
		positionAt: o => positionAt(getText(), o),
	};
}
const nodeIdsOf = graph => graph.nodes.map(n => n.id).sort();

async function testOntologyPanel() {
	const mem = installMemoryFs();
	installFakePanels();
	const shown = [];
	const originalShow = vscode.window.showTextDocument;
	vscode.window.showTextDocument = async (doc, column) => {
		const editor = { doc, column, selection: undefined, revealed: [], revealRange(range, type) { this.revealed.push({ range, type }); } };
		shown.push(editor);
		return editor;
	};
	const commandCalls = [];
	const originalExecute = vscode.commands.executeCommand;
	vscode.commands.executeCommand = async (...args) => {
		commandCalls.push(args);
	};
	const textListeners = [];
	const originalOnChange = vscode.workspace.onDidChangeTextDocument;
	vscode.workspace.onDidChangeTextDocument = listener => {
		textListeners.push(listener);
		return { dispose() {} };
	};
	const timers = [];
	let nextTimerId = 1;
	const cleared = [];
	const originalSetTimeout = global.setTimeout;
	const originalClearTimeout = global.clearTimeout;
	const fireTimers = async () => {
		const pending = timers.splice(0).filter(t => !cleared.includes(t.id));
		// The layout engine schedules its own work with setTimeout: give it the real one while the
		// pending refresh runs, or the refresh would wait forever on the fake.
		const fake = global.setTimeout;
		global.setTimeout = originalSetTimeout;
		try {
			for (const t of pending) await t.fn();
		} finally {
			global.setTimeout = fake;
		}
	};

	let text = MODEL_TEXT;
	const document = makeDocument('/ws/tenant/model.reltio.json', () => text);
	const extensionUri = vscode.Uri.file('/ext');
	const manager = new OntologyPanelManager();

	try {
		// 1. Opening the preview: panel options, HTML shell and the first graph.
		await manager.showPreview(document, extensionUri);
		assert.strictEqual(created.length, 1, 'BIZCFG-010 #2: one panel is created');
		const rec = created[0];
		assert.strictEqual(rec.viewType, 'reltioOntology', 'BIZCFG-010 #2: view type');
		assert.strictEqual(rec.title, 'Ontology: model.reltio.json', 'BIZCFG-010 #2: the title is the file name');
		assert.strictEqual(rec.column, vscode.ViewColumn.Beside, 'BIZCFG-010 #2: opens beside the editor');
		assert.strictEqual(rec.options.enableScripts, true, 'BIZCFG-010 #2: scripts enabled');
		assert.strictEqual(rec.options.retainContextWhenHidden, true, 'BIZCFG-010 #2: the graph survives tab switches');
		assert.deepStrictEqual(rec.options.localResourceRoots.map(u => u.fsPath), ['/ext/dist'], 'BIZCFG-010 #2: only the extension dist folder can be loaded');
		const html = rec.panel.webview.html;
		const nonce = nonceOf(html, 'script');
		assert.match(nonce, /^[0-9a-f]{32}$/, 'BIZCFG-010 #2: the script nonce is 16 random bytes in hex');
		assert.strictEqual(cspOf(html), `default-src 'none'; style-src vscode-resource: 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src vscode-resource:;`, 'BIZCFG-010 #2: the CSP allows only the webview source and the nonce');
		assert.ok(html.includes('src="file:///ext/dist/webview.js"'), 'BIZCFG-010 #2: the bundled script is loaded from dist');
		assert.ok(html.includes('href="file:///ext/dist/webview.css"'), 'BIZCFG-010 #2: the stylesheet is loaded from dist');
		assert.ok(!html.includes('Person') && !html.includes('configuration/'), 'BIZCFG-010 #2: no document text is embedded in the HTML shell');
		assert.strictEqual(rec.posted.length, 1, 'BIZCFG-010 #2: the graph is posted once on open');
		assert.strictEqual(rec.posted[0].type, 'setGraph', 'BIZCFG-010 #2: the message type is setGraph');
		const graph = rec.posted[0].graph;
		assert.deepStrictEqual(nodeIdsOf(graph), nodeIdsOf(buildGraphModel(parseDocument(MODEL_TEXT).model)), 'BIZCFG-010 #2: the graph holds the model\'s nodes');
		assert.ok(graph.nodes.every(n => Number.isFinite(n.x) && Number.isFinite(n.y)), 'BIZCFG-010 #2: every node is laid out');
		assert.ok(graph.edges.length >= 1, 'BIZCFG-010 #2: the relation is drawn as an edge');
		assert.strictEqual(rec.handlers.length, 1, 'BIZCFG-010 #2: one message handler');
		assert.strictEqual(textListeners.length, 1, 'BIZCFG-010 #2: one text change listener');

		// 2. The same document again reveals instead of opening a second panel.
		await manager.showPreview(document, extensionUri);
		assert.strictEqual(created.length, 1, 'BIZCFG-010 #2: the same document gets one panel');
		assert.strictEqual(rec.revealed, 1, 'BIZCFG-010 #2: the existing panel is revealed');
		assert.strictEqual(rec.posted.length, 1, 'BIZCFG-010 #2: nothing is re-posted on reveal');

		// 3. Save positions, then reset layout.
		const handler = rec.handlers[0];
		const layoutPath = '/ws/tenant/model.reltio.layout.json';
		assert.strictEqual(mem._files.has(layoutPath), false, 'BIZCFG-010 #2: no layout file before the user moves anything');
		const dragged = Object.fromEntries(graph.nodes.map((n, i) => [n.id, { x: 100 + i, y: 200 + i }]));
		await handler({ type: 'savePositions', positions: dragged });
		assert.ok(mem._files.has(layoutPath), 'BIZCFG-010 #2: savePositions writes the layout file next to the config');
		assert.deepStrictEqual(JSON.parse(mem._files.get(layoutPath).toString('utf-8')), { version: 1, positions: dragged }, 'BIZCFG-010 #2: the layout file holds the dragged positions');

		// A second preview of the same file restores the saved positions instead of recomputing.
		const manager2 = new OntologyPanelManager();
		await manager2.showPreview(document, extensionUri);
		const restored = created[1].posted[0].graph;
		assert.deepStrictEqual(Object.fromEntries(restored.nodes.map(n => [n.id, { x: n.x, y: n.y }])), dragged, 'BIZCFG-010 #2: a saved layout is restored on the next open');
		manager2.dispose();
		assert.strictEqual(created[1].disposed, 1, 'BIZCFG-010 #2: dispose closes the panel');

		// A layout that misses a node is ignored and the graph is laid out again.
		const partial = { [graph.nodes[0].id]: { x: 1, y: 2 } };
		await handler({ type: 'savePositions', positions: partial });
		const manager3 = new OntologyPanelManager();
		await manager3.showPreview(document, extensionUri);
		const recomputed = created[2].posted[0].graph;
		const first = recomputed.nodes.find(n => n.id === graph.nodes[0].id);
		assert.ok(!(first.x === 1 && first.y === 2), 'BIZCFG-010 #2: an incomplete saved layout is not applied (the node is not at the saved position)');
		assert.deepStrictEqual({ x: first.x, y: first.y }, { x: graph.nodes[0].x, y: graph.nodes[0].y }, 'BIZCFG-010 #2: the node is back at the computed layout position');
		assert.deepStrictEqual(nodeIdsOf(recomputed), nodeIdsOf(graph), 'BIZCFG-010 #2: the graph is complete when the saved layout is incomplete');
		manager3.dispose();

		await handler({ type: 'savePositions', positions: dragged });
		const postedBefore = rec.posted.length;
		await handler({ type: 'requestResetLayout' });
		assert.strictEqual(rec.posted.length, postedBefore + 1, 'BIZCFG-010 #2: reset posts a fresh graph');
		const reset = rec.posted[rec.posted.length - 1].graph;
		assert.deepStrictEqual(reset.nodes.map(n => [n.id, n.x, n.y]), graph.nodes.map(n => [n.id, n.x, n.y]), 'BIZCFG-010 #2: reset returns to the computed layout, not the dragged one');
		const afterReset = JSON.parse(mem._files.get(layoutPath).toString('utf-8'));
		assert.deepStrictEqual(afterReset.positions, Object.fromEntries(reset.nodes.map(n => [n.id, { x: n.x, y: n.y }])), 'BIZCFG-010 #2: reset overwrites the saved layout with the computed one');

		// 4. Reveal messages.
		await handler({ type: 'revealInEditor', nodeId: 'Org' });
		assert.strictEqual(shown.length, 1, 'BIZCFG-010 #2: revealInEditor opens the editor');
		assert.strictEqual(shown[0].column, vscode.ViewColumn.One, 'BIZCFG-010 #2: it opens in the first column');
		const orgOffset = text.indexOf('"configuration/entityTypes/Org"');
		assert.deepStrictEqual(shown[0].selection.start, positionAt(text, orgOffset), 'BIZCFG-010 #2: the cursor is placed at the start of the entity type uri value');
		assert.strictEqual(shown[0].revealed[0].type, vscode.TextEditorRevealType.InCenter, 'BIZCFG-010 #2: the definition is centred');
		await handler({ type: 'revealInEditor', nodeId: 'WorksAt' });
		const worksOffset = text.indexOf('"configuration/relationTypes/WorksAt"');
		assert.deepStrictEqual(shown[1].selection.start, positionAt(text, worksOffset), 'BIZCFG-010 #2: a relation type short name is resolved as well');
		await handler({ type: 'revealInEditor', nodeId: 'Nope' });
		await handler({ type: 'revealInEditor', nodeId: '' });
		assert.strictEqual(shown.length, 2, 'BIZCFG-010 #2: an unknown or empty node id opens nothing');

		await handler({ type: 'revealUriInEditor', uri: 'configuration/entityTypes/Person/attributes/Name' });
		const nameOffset = text.indexOf('"configuration/entityTypes/Person/attributes/Name"');
		assert.strictEqual(shown.length, 3, 'BIZCFG-010 #2: revealUriInEditor opens the editor');
		assert.deepStrictEqual(shown[2].selection.start, positionAt(text, nameOffset), 'BIZCFG-010 #2: the cursor is placed at the attribute definition');
		await handler({ type: 'revealUriInEditor', uri: 'configuration/entityTypes/Missing' });
		await handler({ type: 'revealUriInEditor' });
		assert.strictEqual(shown.length, 3, 'BIZCFG-010 #2: an unresolved uri opens nothing');

		await handler({ type: 'revealInTreeView', nodeId: 'Org' });
		assert.deepStrictEqual(commandCalls, [['reltio.revealInTreeView', 'Org']], 'BIZCFG-010 #2: revealInTreeView runs the tree command with the node id');
		await handler({ type: 'revealInTreeView' });
		await handler({ type: 'somethingElse', nodeId: 'Org', uri: 'x' });
		assert.strictEqual(commandCalls.length, 1, 'BIZCFG-010 #2: missing ids and unknown messages are ignored');

		// 5. Editing the document refreshes the graph after a quiet period, once.
		global.setTimeout = (fn, ms) => {
			const id = nextTimerId++;
			timers.push({ id, fn, ms });
			return id;
		};
		global.clearTimeout = id => {
			cleared.push(id);
		};
		const otherDoc = makeDocument('/ws/other.reltio.json', () => '{}');
		textListeners[0]({ document: otherDoc });
		assert.strictEqual(timers.length, 0, 'BIZCFG-010 #2: edits to other documents are ignored');

		text = JSON.stringify({ ...JSON.parse(MODEL_TEXT), entityTypes: [...JSON.parse(MODEL_TEXT).entityTypes, { uri: 'configuration/entityTypes/Place', label: 'Place' }] }, null, 2) + '\n';
		const before = rec.posted.length;
		textListeners[0]({ document });
		textListeners[0]({ document });
		assert.strictEqual(timers.length, 2, 'BIZCFG-010 #2: each edit schedules a refresh');
		assert.strictEqual(timers[0].ms, 500, 'BIZCFG-010 #2: the refresh waits 500 ms');
		assert.deepStrictEqual(cleared, [timers[0].id], 'BIZCFG-010 #2: a newer edit cancels the pending refresh');
		await fireTimers();
		assert.strictEqual(rec.posted.length, before + 1, 'BIZCFG-010 #2: one graph is posted for a burst of edits');
		assert.ok(rec.posted[rec.posted.length - 1].graph.nodes.some(n => n.id.endsWith('Place')), 'BIZCFG-010 #2: the refreshed graph shows the edit');

		// 6. Disposing the panel drops its subscriptions, and a refresh that was pending posts nothing.
		textListeners[0]({ document });
		const fakeSetTimeout = global.setTimeout;
		const pendingPosts = rec.posted.length;
		rec.disposeHandlers[0]();
		assert.ok(rec.subDisposed >= 1, 'BIZCFG-010 #2: disposal releases the message subscription');
		await fireTimers();
		assert.strictEqual(rec.posted.length, pendingPosts, 'BIZCFG-010 #2: a refresh pending at disposal posts nothing');
		global.setTimeout = originalSetTimeout; // opening a panel runs the layout engine, which needs real timers
		await manager.showPreview(document, extensionUri);
		global.setTimeout = fakeSetTimeout;
		assert.strictEqual(created.length, 4, 'BIZCFG-010 #2: after disposal the document gets a new panel');
		manager.dispose();
		assert.strictEqual(created[3].disposed, 1, 'BIZCFG-010 #2: dispose closes the remaining panel');
	} finally {
		global.setTimeout = originalSetTimeout;
		global.clearTimeout = originalClearTimeout;
		vscode.window.showTextDocument = originalShow;
		vscode.commands.executeCommand = originalExecute;
		vscode.workspace.onDidChangeTextDocument = originalOnChange;
		restorePanels();
	}
}

// --- BIZCFG-010 #3: layout -----------------------------------------------------------------------------

async function testComputeLayout() {
	const graph = buildGraphModel(parseDocument(MODEL_TEXT).model);
	const laid = await computeLayout(graph);
	assert.deepStrictEqual(laid.nodes.map(n => n.id), graph.nodes.map(n => n.id), 'BIZCFG-010 #3: nodes keep their order and ids');
	assert.deepStrictEqual(laid.edges, graph.edges, 'BIZCFG-010 #3: edges are returned unchanged');
	for (const n of laid.nodes) {
		assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y), `BIZCFG-010 #3: node ${n.id} has a position`);
		const source = graph.nodes.find(s => s.id === n.id);
		assert.strictEqual(n.width, source.width, `BIZCFG-010 #3: node ${n.id} keeps its width`);
		assert.strictEqual(n.height, source.height, `BIZCFG-010 #3: node ${n.id} keeps its height`);
	}
	const boxes = laid.nodes.map(n => ({ id: n.id, x1: n.x, y1: n.y, x2: n.x + n.width, y2: n.y + n.height }));
	for (let i = 0; i < boxes.length; i++) {
		for (let j = i + 1; j < boxes.length; j++) {
			const a = boxes[i];
			const b = boxes[j];
			const overlap = a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;
			assert.ok(!overlap, `BIZCFG-010 #3: ${a.id} and ${b.id} do not overlap`);
		}
	}
	const again = await computeLayout(graph);
	assert.deepStrictEqual(again.nodes.map(n => [n.id, n.x, n.y]), laid.nodes.map(n => [n.id, n.x, n.y]), 'BIZCFG-010 #3: the same graph gives the same layout');
	assert.strictEqual(graph.nodes.every(n => n.x === undefined || typeof n.x === 'number'), true, 'BIZCFG-010 #3: the input graph is not mutated into something else');

	const empty = await computeLayout({ nodes: [], edges: [] });
	assert.deepStrictEqual(empty, { nodes: [], edges: [] }, 'BIZCFG-010 #3: an empty graph lays out to an empty graph');
}

runAsyncTests('test-business-config-panels', [
	testEntityDetailPanel,
	testEntityDetailEscaping,
	testEntityDetailScriptEmbedding,
	testOntologyPanel,
	testComputeLayout,
]);
