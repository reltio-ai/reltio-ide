#!/usr/bin/env node
'use strict';
/**
 * Regression area: Workflows (bulk BPMN download, behaviour)
 *
 * Tier A/B: drives the real compiled `activate()` and runs the `reltio.refreshWorkflows` command
 * with the Workflow Adapter replaced by a fake, on an in-memory workspace. The pure parts
 * (`planBulkDownload`, `runBounded`) and the source wiring are asserted in
 * test-workflow-bulk-download.cjs; this script checks what a user actually gets.
 *   WF-008  #1 The refresh returns before the downloads finish, and the list is already loaded.
 *           #2 Every deployed definition that has no local file is saved together with its baseline.
 *           #3 A file that already exists, edited or not, is never replaced by the bulk download.
 *           #4 A draft created while the download runs is not overwritten, and gets no baseline.
 *           #5 One failing definition does not hide the others and gives one summary warning.
 *           #6 Repeated failures (an expired token) stop the run and give one warning.
 *           #7 A second refresh while one is running does not start a second download.
 *           #8 A hostile process id is never written, and nothing is written outside the folder.
 *           #9 A Git-sourced workspace (sentinel token) downloads nothing.
 *
 * The activation harness (`scripts/lib/activation-harness.cjs`) is byte-identical to the one in the
 * open RDM PR #26, so whichever merges second adds the same file without a conflict.
 */
const assert = require('assert');
// Must be first: it extends the vscode stub and installs the fake clock before any dist/ import.
const h = require('./lib/activation-harness.cjs');
const { rec, activateWith, flush, enc, TokenStore } = h;
const { importDist } = require('./lib/import-dist.cjs');
const vscode = require('./lib/vscode-stub.cjs');

const adapter = importDist('api/workflowAdapterClient');
const tokenStoreModule = importDist('api/tokenStore');
const { MultiTenantTreeProvider } = h;

const HOST = 'tst-01.reltio.com';
const TENANT = 't1';
const ENV_DIR = '/ws/tst-01';
const TENANT_DIR = `${ENV_DIR}/${TENANT}`;
const BPMN_DIR = `${TENANT_DIR}/Workflows/bpmn`;
const NODE = { environmentName: HOST, tenantId: TENANT };

const xmlFor = id => `<definitions><process id="${id}" name="${id}"/></definitions>`;
const def = type => ({ type, displayName: type, generic: false });
const fileOf = (mem, p) => (mem._files.has(p) ? mem._files.get(p).toString('utf-8') : undefined);

// --- scenario plumbing -------------------------------------------------------------------------

let definitions = [];
let calls = [];
let xmlImpl = async id => xmlFor(id);
let loadedWith = [];
let token = 'tok-ABC';

adapter.listProcessDefinitions = async () => { return definitions; };
adapter.listJarDeployments = async () => { return []; };
adapter.listAvailableJars = async () => ({ kind: 'notConfigured' });
adapter.getProcessDefinitionXml = async (_adapterUrl, _tenant, _envUrl, _token, id) => {
	calls.push(id);
	return xmlImpl(id);
};
TokenStore.prototype.getToken = function getToken(environmentName) {
	return environmentName === HOST ? token : undefined;
};
const realMarkLoaded = MultiTenantTreeProvider.prototype.markWorkflowsLoaded;
MultiTenantTreeProvider.prototype.markWorkflowsLoaded = function markWorkflowsLoaded(env, tenant, defs, ...rest) {
	loadedWith.push(defs.map(d => d.type));
	return realMarkLoaded.call(this, env, tenant, defs, ...rest);
};
const gitSourceToken = tokenStoreModule.GIT_SOURCE_TOKEN;

async function startWorkspace({ local = {}, definitionsList = [] } = {}) {
	definitions = definitionsList;
	calls = [];
	loadedWith = [];
	xmlImpl = async id => xmlFor(id);
	token = 'tok-ABC';
	const { mem } = await activateWith({
		setup: async m => {
			await m.writeFile(`${ENV_DIR}/.reltio-environment.json`, enc({ kind: 'environment', host: HOST }));
			await m.writeFile(`${TENANT_DIR}/WorkflowAdapter.reltio.json`, enc({ version: 1, workflowAdapterUrl: 'https://tst-01-workflow.reltio.com' }));
			for (const [name, text] of Object.entries(local)) await m.writeFile(`${BPMN_DIR}/${name}`, enc(text));
		},
	});
	rec.warnings.length = 0;
	rec.errors.length = 0;
	return mem;
}

/** The shared stub calls the task without a progress object; the real API passes one. */
vscode.window.withProgress = async (_options, task) => task({ report() {} });

/** The warning dialog before an overwrite: "Refresh anyway" so the run continues past it. */
vscode.window.showWarningMessage = async (message, ...items) => {
	rec.warnings.push({ message, items });
	return items.includes('Refresh anyway') ? 'Refresh anyway' : undefined;
};

const refresh = () => { return rec.commands.get('reltio.refreshWorkflows')(NODE); };
const summaryWarnings = () => rec.warnings.filter(w => /BPMNs for/.test(w.message));

function gate() {
	let release;
	const promise = new Promise(r => {
		release = r;
	});
	return { promise, release };
}

// --- WF-008 ------------------------------------------------------------------------------------

async function testDownloadsInBackground() {
	const mem = await startWorkspace({ definitionsList: [def('a'), def('b'), def('c')] });
	assert.ok(rec.commands.has('reltio.refreshWorkflows'), 'WF-008 #1: activate() registers reltio.refreshWorkflows');
	const g = gate();
	xmlImpl = async id => {
		await g.promise;
		return xmlFor(id);
	};

	await refresh();
	await flush();
	assert.deepStrictEqual(rec.errors, [], 'WF-008 #1: the refresh shows no error');
	assert.strictEqual(fileOf(mem, `${BPMN_DIR}/a.bpmn20.xml`), undefined, 'WF-008 #1: the refresh returned while downloads are still pending');
	assert.deepStrictEqual(calls.slice().sort(), ['a', 'b', 'c'], 'WF-008 #1: the downloads were started for every definition');

	g.release();
	await flush();
	for (const id of ['a', 'b', 'c']) {
		assert.strictEqual(fileOf(mem, `${BPMN_DIR}/${id}.bpmn20.xml`), xmlFor(id), `WF-008 #2: ${id} is saved`);
		assert.strictEqual(fileOf(mem, `${BPMN_DIR}/${id}.bpmn20.baseline.xml`), xmlFor(id), `WF-008 #2: ${id} gets a baseline identical to the file`);
	}
	assert.deepStrictEqual(calls.slice().sort(), ['a', 'b', 'c'], 'WF-008 #2: each definition is fetched exactly once');
	assert.deepStrictEqual(summaryWarnings(), [], 'WF-008 #2: no warning when everything downloads');
}

async function testExistingFilesAreKept() {
	const edited = '<definitions><process id="b" name="my edit"/></definitions>';
	const mem = await startWorkspace({
		definitionsList: [def('a'), def('b'), def('c')],
		local: { 'b.bpmn20.xml': edited, 'b.bpmn20.baseline.xml': xmlFor('b') },
	});
	await refresh();
	await flush();
	assert.strictEqual(fileOf(mem, `${BPMN_DIR}/b.bpmn20.xml`), edited, 'WF-008 #3: an edited file is left exactly as it is');
	assert.strictEqual(fileOf(mem, `${BPMN_DIR}/b.bpmn20.baseline.xml`), xmlFor('b'), 'WF-008 #3: its baseline is untouched');
	assert.ok(!calls.includes('b'), 'WF-008 #3: nothing is even fetched for a file that exists');
	assert.strictEqual(fileOf(mem, `${BPMN_DIR}/a.bpmn20.xml`), xmlFor('a'), 'WF-008 #3: the missing ones are still downloaded (a)');
	assert.strictEqual(fileOf(mem, `${BPMN_DIR}/c.bpmn20.xml`), xmlFor('c'), 'WF-008 #3: the missing ones are still downloaded (c)');
	assert.ok(rec.warnings.some(w => /local changes/.test(w.message)), 'WF-008 #3: the user is warned before a refresh that could overwrite edits');

	// A baseline on its own does not count as the file being there.
	const mem2 = await startWorkspace({ definitionsList: [def('d')], local: { 'd.bpmn20.baseline.xml': 'stale' } });
	await refresh();
	await flush();
	assert.strictEqual(fileOf(mem2, `${BPMN_DIR}/d.bpmn20.xml`), xmlFor('d'), 'WF-008 #3: a lone baseline does not stop the file from being downloaded');
}

async function testDraftCreatedMidRun() {
	const mem = await startWorkspace({ definitionsList: [def('a'), def('b')] });
	const draft = '<definitions><process id="a" name="typed meanwhile"/></definitions>';
	xmlImpl = async id => {
		if (id === 'a') await mem.writeFile(`${BPMN_DIR}/a.bpmn20.xml`, enc(draft));
		return xmlFor(id);
	};
	await refresh();
	await flush();
	assert.strictEqual(fileOf(mem, `${BPMN_DIR}/a.bpmn20.xml`), draft, 'WF-008 #4: a file created while downloading is not replaced');
	assert.strictEqual(fileOf(mem, `${BPMN_DIR}/a.bpmn20.baseline.xml`), undefined, 'WF-008 #4: and no baseline is written next to it');
	assert.strictEqual(fileOf(mem, `${BPMN_DIR}/b.bpmn20.xml`), xmlFor('b'), 'WF-008 #4: the other definitions are unaffected');
}

async function testFailures() {
	// 1. One failure: the rest are saved, one summary.
	let mem = await startWorkspace({ definitionsList: [def('a'), def('b'), def('c')] });
	xmlImpl = async id => {
		if (id === 'b') throw new Error('500');
		return xmlFor(id);
	};
	await refresh();
	await flush();
	assert.strictEqual(fileOf(mem, `${BPMN_DIR}/a.bpmn20.xml`), xmlFor('a'), 'WF-008 #5: a is saved despite b failing');
	assert.strictEqual(fileOf(mem, `${BPMN_DIR}/c.bpmn20.xml`), xmlFor('c'), 'WF-008 #5: c is saved despite b failing');
	assert.strictEqual(fileOf(mem, `${BPMN_DIR}/b.bpmn20.xml`), undefined, 'WF-008 #5: the failed one is not written half-way');
	assert.strictEqual(fileOf(mem, `${BPMN_DIR}/b.bpmn20.baseline.xml`), undefined, 'WF-008 #5: and has no baseline');
	assert.deepStrictEqual(summaryWarnings().map(w => w.message), ['1 of 3 BPMNs for "t1" could not be downloaded. Open one from the tree to retry it.'], 'WF-008 #5: exactly one summary warning');
	assert.deepStrictEqual(rec.errors, [], 'WF-008 #5: no error popup per workflow');

	// 2. Everything fails (dead token): stop early, one warning.
	const many = Array.from({ length: 30 }, (_, i) => def(`p${String(i).padStart(2, '0')}`));
	mem = await startWorkspace({ definitionsList: many });
	xmlImpl = async () => {
		throw new Error('401');
	};
	await refresh();
	await flush();
	assert.ok(calls.length >= 5 && calls.length < 30, `WF-008 #6: the run stops after repeated failures (${calls.length} of 30 fetched)`);
	assert.ok(calls.length <= 5 + 3, `WF-008 #6: no more than the in-flight requests run on after the fifth failure (${calls.length})`);
	assert.deepStrictEqual(summaryWarnings().map(w => w.message), ['Stopped downloading BPMNs for "t1" after repeated failures. Check your token and refresh, or open a workflow from the tree.'], 'WF-008 #6: one warning that says why it stopped');
	assert.ok(![...mem._files.keys()].some(k => k.startsWith(BPMN_DIR)), 'WF-008 #6: nothing is written when everything failed');
}

async function testOverlappingRefresh() {
	const mem = await startWorkspace({ definitionsList: [def('a'), def('b')] });
	const g = gate();
	xmlImpl = async id => {
		await g.promise;
		return xmlFor(id);
	};
	await refresh();
	await flush();
	assert.deepStrictEqual(calls.slice().sort(), ['a', 'b'], 'WF-008 #7: the first refresh starts one download per definition');
	await refresh();
	await flush();
	assert.deepStrictEqual(calls.slice().sort(), ['a', 'b'], 'WF-008 #7: a refresh during a running download starts no second one');
	g.release();
	await flush();
	assert.strictEqual(fileOf(mem, `${BPMN_DIR}/a.bpmn20.xml`), xmlFor('a'), 'WF-008 #7: the first download still completes');

	// Once it has finished, a later refresh is a fresh run for whatever is still missing.
	definitions = [def('a'), def('b'), def('late')];
	calls = [];
	xmlImpl = async id => xmlFor(id);
	await refresh();
	await flush();
	assert.ok(calls.includes('late'), 'WF-008 #7: after the first run ends, the next refresh downloads the new definition');
	assert.strictEqual(fileOf(mem, `${BPMN_DIR}/late.bpmn20.xml`), xmlFor('late'), 'WF-008 #7: the new definition is saved');
}

async function testHostileIds() {
	const mem = await startWorkspace({ definitionsList: [def('../evil'), def('a/b'), def('con'), def('ok_1')] });
	await refresh();
	await flush();
	assert.deepStrictEqual(calls, ['ok_1'], 'WF-008 #8: only the valid id is fetched');
	assert.strictEqual(fileOf(mem, `${BPMN_DIR}/ok_1.bpmn20.xml`), xmlFor('ok_1'), 'WF-008 #8: the valid one is saved');
	const written = [...mem._files.keys()].filter(k => k.startsWith('/ws/') && /bpmn20/.test(k));
	assert.ok(written.every(k => k.startsWith(`${BPMN_DIR}/`)), 'WF-008 #8: every BPMN file is inside the tenant bpmn folder');
	assert.ok(![...mem._files.keys()].some(k => /evil/.test(k)), 'WF-008 #8: nothing named after the hostile id exists anywhere');
}

async function testGitSourcedWorkspace() {
	assert.ok(gitSourceToken, 'WF-008 #9: the Git-source sentinel token is exported');
	const mem = await startWorkspace({ definitionsList: [def('a')] });
	token = gitSourceToken;
	await refresh();
	await flush();
	assert.deepStrictEqual(calls, [], 'WF-008 #9: a Git-sourced workspace calls the adapter for nothing');
	assert.strictEqual(fileOf(mem, `${BPMN_DIR}/a.bpmn20.xml`), undefined, 'WF-008 #9: and writes no BPMN');
}

let finished = false;
process.on('exit', code => {
	if (!finished && code === 0) {
		console.error('test-workflow-bulk-download-run: exited before every test finished (a promise never settled)');
		process.exitCode = 1;
	}
});

(async () => {
	await  testDownloadsInBackground();
	await  testExistingFilesAreKept();
	await  testDraftCreatedMidRun();
	await  testFailures();
	await  testOverlappingRefresh();
	await  testHostileIds();
	await  testGitSourcedWorkspace();
	assert.deepStrictEqual(h.unhandled, [], 'WF-008: no unhandled promise rejection during any scenario');
	finished = true;
	console.log('test-workflow-bulk-download-run: OK');
})().catch(e => {
	console.error(e);
	process.exit(1);
});
