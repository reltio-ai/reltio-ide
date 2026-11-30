#!/usr/bin/env node
'use strict';
/**
 * Regression area: Workflows (BPMN diagram preview, safety and behaviour)
 *
 * Tier A: `BpmnPanelManager` driven through a fake `createWebviewPanel`. The browser script in
 * `src/webview/bpmnView.ts` is not compiled by tsc, so what it draws is Tier C (manual); the
 * extension side, which decides what the webview may receive and ask for, is asserted here.
 *   WF-010  #1 The HTML shell has a nonce-only CSP, loads only from `dist`, and carries no text
 *              from the BPMN document.
 *          #2 Hostile labels reach the webview as data in the `setDiagram` payload, never as markup
 *             in the HTML.
 *          #3 A malformed file is reported as invalid XML instead of drawing a blank canvas.
 *          #4 The webview can only ask to reveal an offset (clamped into the document) or say it is
 *             ready; anything else is ignored.
 *          #5 Editing refreshes the diagram once after a quiet period, a half-typed edit shows the
 *             message state, and a refresh pending at disposal posts nothing.
 *          #6 The browser script writes document text with `textContent` only: no HTML sinks and
 *             no dynamic code in `src/webview/bpmnView.ts`.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vscode = require('./lib/vscode-stub.cjs');

// --- vscode stub extensions (must exist before dist modules are imported) -------------------------

class Selection extends vscode.Range {}
vscode.Selection = Selection;
vscode.TextEditorRevealType = { Default: 0, InCenter: 2 };

const { importDist } = require('./lib/import-dist.cjs');
const { runAsyncTests } = require('./lib/run-async-tests.cjs');
const { BpmnPanelManager } = importDist('workflow/bpmnPanel');

const HOSTILE_PROCESS = '<script>alert(1)</script>';
const HOSTILE_START = '<img src=x onerror=alert(2)>';
const HOSTILE_TASK = 'Review "><svg onload=alert(3)>';
const HOSTILE_FLOW = '<b>yes</b>';

const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const bpmn = (processName, startName, taskName, flowName) => `<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" targetNamespace="http://reltio.com/bpmn">
  <process id="review" name="${esc(processName)}" isExecutable="true">
    <startEvent id="start" name="${esc(startName)}"/>
    <userTask id="task1" name="${esc(taskName)}"/>
    <endEvent id="end"/>
    <sequenceFlow id="f1" sourceRef="start" targetRef="task1" name="${esc(flowName)}"/>
    <sequenceFlow id="f2" sourceRef="task1" targetRef="end"/>
  </process>
</definitions>
`;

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

const created = [];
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
				for (const h of record.disposeHandlers) h();
			},
		};
		created.push(record);
		return record.panel;
	};
}

async function testPanel() {
	installFakePanels();
	const shown = [];
	vscode.window.showTextDocument = async (doc, column) => {
		const editor = { doc, column, selection: undefined, revealed: [], revealRange(range, type) { this.revealed.push({ range, type }); } };
		shown.push(editor);
		return editor;
	};
	const errors = [];
	vscode.window.showErrorMessage = async m => {
		errors.push(m);
		return undefined;
	};
	const textListeners = [];
	vscode.workspace.onDidChangeTextDocument = listener => {
		textListeners.push(listener);
		return { dispose() {} };
	};

	let text = bpmn(HOSTILE_PROCESS, HOSTILE_START, HOSTILE_TASK, HOSTILE_FLOW);
	const document = {
		uri: vscode.Uri.file('/ws/wf/Workflows/bpmn/review.bpmn20.xml'),
		fileName: '/ws/wf/Workflows/bpmn/review.bpmn20.xml',
		getText: () => text,
		positionAt: o => positionAt(text, o),
	};
	const manager = new BpmnPanelManager();
	const extensionUri = vscode.Uri.file('/ext');

	await manager.showPreview(document, extensionUri);

	// 1. HTML shell.
	assert.strictEqual(created.length, 1, 'WF-010 #1: one panel is created');
	const rec = created[0];
	assert.strictEqual(rec.viewType, 'reltioBpmnDiagram', 'WF-010 #1: view type');
	assert.strictEqual(rec.title, 'Diagram: review.bpmn20.xml', 'WF-010 #1: the title is the file name');
	assert.strictEqual(rec.options.enableScripts, true, 'WF-010 #1: scripts are enabled for the bundled viewer');
	assert.deepStrictEqual(rec.options.localResourceRoots.map(u => u.fsPath), ['/ext/dist'], 'WF-010 #1: only the extension dist folder can be loaded');
	const html = rec.panel.webview.html;
	const nonce = (html.match(/<script nonce="([0-9a-f]+)"/) ?? [])[1];
	assert.match(nonce, /^[0-9a-f]{32}$/, 'WF-010 #1: the script nonce is 16 random bytes in hex');
	assert.match(html, new RegExp(`content="default-src 'none'; style-src vscode-resource: 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src vscode-resource:;"`), 'WF-010 #1: the CSP allows only the webview source and the nonce');
	assert.ok(html.includes('src="file:///ext/dist/bpmnView.js"') && html.includes('href="file:///ext/dist/bpmnView.css"'), 'WF-010 #1: script and stylesheet come from dist');
	assert.strictEqual((html.match(/<script\b/g) ?? []).length, 1, 'WF-010 #1: exactly one script tag');
	for (const needle of ['review', 'task1', 'alert', 'onerror', 'svg', 'targetNamespace']) {
		assert.ok(!html.includes(needle), `WF-010 #1: nothing from the document (${needle}) is in the HTML shell`);
	}

	// 2. Hostile labels travel as data.
	assert.strictEqual(rec.posted.length, 1, 'WF-010 #2: one diagram is posted on open');
	const message = rec.posted[0];
	assert.strictEqual(message.type, 'setDiagram', 'WF-010 #2: message type');
	assert.strictEqual(message.message, undefined, 'WF-010 #2: a valid file has no status message');
	assert.ok(message.diagram, 'WF-010 #2: a diagram is sent');
	assert.strictEqual(message.diagram.processId, 'review', 'WF-010 #2: process id');
	assert.strictEqual(message.diagram.processName, HOSTILE_PROCESS, 'WF-010 #2: the process name arrives as the exact text, not decoded into markup');
	assert.deepStrictEqual(message.diagram.nodes.map(n => n.id).sort(), ['end', 'start', 'task1'], 'WF-010 #2: every shape is sent');
	const payloadText = JSON.stringify(message);
	for (const hostile of [HOSTILE_START, HOSTILE_TASK, HOSTILE_FLOW]) {
		assert.ok(payloadText.includes(JSON.stringify(hostile).slice(1, -1)), `WF-010 #2: ${JSON.stringify(hostile)} is carried in the payload as text`);
	}
	assert.ok(message.diagram.nodes.every(n => Number.isFinite(n.x) && Number.isFinite(n.y) && Number.isFinite(n.width) && Number.isFinite(n.height)), 'WF-010 #2: every shape has a position and size');
	assert.ok(message.diagram.edges.every(e => e.points.length >= 2), 'WF-010 #2: every connector has a route');
	assert.ok(!rec.panel.webview.html.includes('<img') && !rec.panel.webview.html.includes('<svg'), 'WF-010 #2: no label became markup in the page');
	assert.strictEqual(message.diagram.fromDiagramSection, false, 'WF-010 #2: a file without a diagram section is laid out by the extension');

	// 2b. The same document again reveals the panel.
	await manager.showPreview(document, extensionUri);
	assert.strictEqual(created.length, 1, 'WF-010 #2: the same document keeps one panel');
	assert.strictEqual(rec.revealed, 1, 'WF-010 #2: the existing panel is revealed');

	// 4. Messages from the webview.
	assert.strictEqual(rec.handlers.length, 1, 'WF-010 #4: one message handler');
	const handler = rec.handlers[0];
	const length = text.length;
	const taskOffset = text.indexOf('<userTask');
	await handler({ type: 'revealOffset', offset: taskOffset });
	assert.strictEqual(shown.length, 1, 'WF-010 #4: revealOffset opens the document');
	assert.strictEqual(shown[0].column, vscode.ViewColumn.One, 'WF-010 #4: in the first column');
	assert.deepStrictEqual(shown[0].selection.start, positionAt(text, taskOffset), 'WF-010 #4: the cursor lands on the element');
	assert.strictEqual(shown[0].revealed[0].type, vscode.TextEditorRevealType.InCenter, 'WF-010 #4: the element is centred');
	await handler({ type: 'revealOffset', offset: 10 ** 9 });
	assert.deepStrictEqual(shown[1].selection.start, positionAt(text, length), 'WF-010 #4: an offset past the end is clamped to the end');
	await handler({ type: 'revealOffset', offset: -50 });
	assert.deepStrictEqual(shown[2].selection.start, positionAt(text, 0), 'WF-010 #4: a negative offset is clamped to the start');
	await handler({ type: 'revealOffset', offset: 12.9 });
	assert.deepStrictEqual(shown[3].selection.start, positionAt(text, 12), 'WF-010 #4: a fractional offset is truncated');
	const before = shown.length;
	await handler({ type: 'revealOffset', offset: '5' });
	await handler({ type: 'revealOffset' });
	await handler({ type: 'openExternal', url: 'https://example.com' });
	await handler({ type: 'runCommand', command: 'workbench.action.quit' });
	assert.strictEqual(shown.length, before, 'WF-010 #4: non-numeric offsets and unknown message types do nothing');
	const postedBefore = rec.posted.length;
	await handler({ type: 'ready' });
	assert.strictEqual(rec.posted.length, postedBefore + 1, 'WF-010 #4: ready re-sends the diagram');
	assert.deepStrictEqual(rec.posted[rec.posted.length - 1], message, 'WF-010 #4: with the same content');

	// 5. Editing.
	const timers = [];
	const cleared = [];
	let nextId = 1;
	const realSetTimeout = global.setTimeout;
	const realClearTimeout = global.clearTimeout;
	const fire = async () => {
		const pending = timers.splice(0).filter(t => !cleared.includes(t.id));
		global.setTimeout = realSetTimeout; // layout runs the real engine
		try {
			for (const t of pending) await t.fn();
		} finally {
			global.setTimeout = fake;
		}
	};
	const fake = (fn, ms) => {
		const id = nextId++;
		timers.push({ id, fn, ms });
		return id;
	};
	global.setTimeout = fake;
	global.clearTimeout = id => {
		cleared.push(id);
	};
	try {
		const other = { uri: vscode.Uri.file('/ws/other.bpmn20.xml'), getText: () => '<x/>', positionAt: () => new vscode.Position(0, 0) };
		textListeners[0]({ document: other });
		assert.strictEqual(timers.length, 0, 'WF-010 #5: edits to other documents are ignored');

		text = bpmn('Renamed', 'Begin', 'Do it', 'ok');
		let count = rec.posted.length;
		textListeners[0]({ document });
		textListeners[0]({ document });
		assert.strictEqual(timers.length, 2, 'WF-010 #5: each edit schedules a refresh');
		assert.strictEqual(timers[0].ms, 500, 'WF-010 #5: the refresh waits 500 ms');
		assert.deepStrictEqual(cleared, [timers[0].id], 'WF-010 #5: a newer edit cancels the pending one');
		await fire();
		assert.strictEqual(rec.posted.length, count + 1, 'WF-010 #5: one refresh for a burst of edits');
		assert.strictEqual(rec.posted[rec.posted.length - 1].diagram.processName, 'Renamed', 'WF-010 #5: the refresh shows the new text');

		// A half-typed edit: the diagram is replaced by the reason, not left stale.
		text = text.replace('</process>', '');
		count = rec.posted.length;
		textListeners[0]({ document });
		await fire();
		const broken = rec.posted[rec.posted.length - 1];
		assert.strictEqual(rec.posted.length, count + 1, 'WF-010 #3: a broken edit is posted');
		assert.strictEqual(broken.diagram, null, 'WF-010 #3: no diagram is drawn for malformed XML');
		assert.match(broken.message, /^This BPMN is not valid XML, so it cannot be drawn\. Line \d+: /, 'WF-010 #3: the message says the XML is invalid and where');

		// A refresh pending when the panel closes posts nothing.
		text = bpmn('Late', 'a', 'b', 'c');
		textListeners[0]({ document });
		count = rec.posted.length;
		rec.panel.dispose();
		assert.ok(cleared.length >= 3, 'WF-010 #5: disposing cancels the pending refresh');
		await fire();
		assert.strictEqual(rec.posted.length, count, 'WF-010 #5: nothing is posted after disposal');
		assert.ok(rec.subDisposed >= 1, 'WF-010 #5: disposal releases the message subscription');
	} finally {
		global.setTimeout = realSetTimeout;
		global.clearTimeout = realClearTimeout;
	}

	// 3b. A file that is not valid XML from the start: panel opens with the reason.
	text = '<definitions><process id="x"';
	global.setTimeout = realSetTimeout;
	await manager.showPreview(document, extensionUri);
	assert.strictEqual(created.length, 2, 'WF-010 #3: after disposal a new panel is created');
	const invalid = created[1].posted[0];
	assert.strictEqual(invalid.diagram, null, 'WF-010 #3: an invalid file draws nothing');
	assert.match(invalid.message, /not valid XML/, 'WF-010 #3: and says why');
	manager.dispose();
	assert.strictEqual(created[1].disposed, 1, 'WF-010 #3: dispose closes the remaining panel');

	// A valid but empty process: nothing to draw, no message, no crash.
	installFakePanels();
	text = '<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"><process id="empty"/></definitions>';
	const manager2 = new BpmnPanelManager();
	await manager2.showPreview(document, extensionUri);
	assert.strictEqual(created[0].posted[0].diagram, null, 'WF-010 #3: a process without shapes has no diagram');
	assert.strictEqual(created[0].posted[0].message, undefined, 'WF-010 #3: and no invalid-XML message');
	assert.deepStrictEqual(errors, [], 'WF-010 #3: no error popup for any of these files');
	manager2.dispose();
}

function testViewScriptSafety() {
	const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'webview', 'bpmnView.ts'), 'utf8');
	// The TypeScript syntax tree is checked, so comments and string contents are never mistaken for code.
	const ts = require('typescript');
	const tree = ts.createSourceFile('bpmnView.ts', source, ts.ScriptTarget.Latest, true);
	const HTML_SINKS = new Set(['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'createContextualFragment', 'srcdoc']);
	const found = [];
	const isLiteral = n => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);
	let usesTextContent = false;
	const visit = node => {
		const text = n => n.getText(tree);
		if (ts.isPropertyAccessExpression(node)) {
			const name = node.name.text;
			if (name === 'textContent') usesTextContent = true;
			if (HTML_SINKS.has(name)) found.push(`.${name}`);
			if (name === 'write' && text(node.expression) === 'document') found.push('document.write');
		}
		if (ts.isIdentifier(node) && node.text === 'DOMParser') found.push('DOMParser');
		if (ts.isCallExpression(node)) {
			const callee = text(node.expression);
			if (callee === 'eval') found.push('eval()');
			const stringTimer = (callee === 'setTimeout' || callee === 'setInterval') && node.arguments[0] && isLiteral(node.arguments[0]);
			if (stringTimer) found.push(`${callee} with a string`);
			if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'setAttribute') {
				const attr = node.arguments[0];
				if (!attr || !isLiteral(attr) || /^on/i.test(attr.text) || attr.text === 'srcdoc') found.push(`setAttribute(${attr ? text(attr) : ''})`);
			}
		}
		if (ts.isNewExpression(node) && text(node.expression) === 'Function') found.push('new Function');
		if (ts.isStringLiteralLike(node) && /^\s*javascript:/i.test(node.text)) found.push('a javascript: URL');
		if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left)) {
			const name = node.left.name.text;
			if (/^on[a-z]+$/.test(name)) found.push(`.${name} = ...`);
			// A fixed string is safe; anything built at run time (for example from the document) is not.
			if ((name === 'href' || name === 'src') && !isLiteral(node.right)) found.push(`.${name} set from a value`);
		}
		ts.forEachChild(node, visit);
	};
	visit(tree);
	assert.ok(usesTextContent, 'WF-010 #6: the viewer writes text through textContent');
	assert.deepStrictEqual(found, [], 'WF-010 #6: bpmnView.ts uses no HTML sink, string timer, inline handler or run-time link');
}

runAsyncTests('test-workflow-bpmn-panel', [testPanel, testViewScriptSafety]);
