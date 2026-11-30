#!/usr/bin/env node
'use strict';
/**
 * Regression area: Workflows (authoring commands, behaviour)
 *
 * Tier A/B: drives the real compiled `activate()` and runs the authoring commands that
 * `extension.ts` registers, with the Workflow Adapter replaced by a fake, an in-memory workspace,
 * and the dialogs answered by the script. The pure planning code (`planDeploy`, `planDiscardBpmnChanges`,
 * `rewriteProcessIdentity`) is asserted elsewhere; this script checks what the user is asked, in
 * what order, and what is sent or written. Assertions are on which dialog appears, whether it is
 * modal and which buttons it offers, not on the full sentence.
 *   WF-014  Deploy: #1 a click that replaces a live workflow asks first, and a refusal sends nothing;
 *           #2 a definition that was never downloaded is refused; #3 a new id deploys without a
 *           second modal and its baseline is taken from the server; #4 an agent call always asks;
 *           #5 a tenant change since the last fetch asks again (review / deploy anyway / cancel);
 *           #6 a file whose id changes after the confirmation is not uploaded; #7 a failed deploy
 *           reports an error and no success; #8 signed out, or a Git-sourced workspace, sends nothing.
 *   WF-015  New draft: #1 writes the skeleton under the confirmed id; #2 the id prompt rejects
 *           empty, invalid and (case-insensitively) taken ids; #3 a deployed id needs a modal and
 *           a refusal writes nothing; #4 cancelling writes nothing; #5 an existing draft is never overwritten.
 *   WF-016  Duplicate: #1 copies a deployed definition under a new id without touching the
 *           original; #2 a failed fetch or a source without a <process> writes nothing.
 *   WF-017  Delete draft and Discard changes: #1 nothing happens unless the modal is confirmed;
 *           #2 delete removes only that file and tells the tree; #3 discard restores the baseline
 *           text, and refuses when there is no baseline.
 *
 * Not covered here (manual QA, Tier C): the look of the dialogs, the editor opening, the tree reveal.
 */
const assert = require('assert');
const vscode = require('./lib/vscode-stub.cjs');
// The shared stub has no `FileSystemError`, which `writeWorkflowDraft` checks for with `instanceof`.
// Added to the stub object here, before any dist/ import (scripts/lib is unchanged).
if (!vscode.FileSystemError) {
	vscode.FileSystemError = class FileSystemError extends Error {
		constructor(message, code) {
			super(message);
			this.code = code;
		}
	};
}
// Must come before any dist/ import: it extends the vscode stub and installs the fake clock.
const h = require('./lib/activation-harness.cjs');
const { rec, activateWith, flush, enc, TokenStore, MultiTenantTreeProvider } = h;
const { importDist } = require('./lib/import-dist.cjs');

const adapter = importDist('api/workflowAdapterClient');
const tokenStoreModule = importDist('api/tokenStore');
const nodes = importDist('tree/workflowNodes');
const drafts = importDist('workspace/workflowDrafts');

const HOST = 'tst-01.reltio.com';
const TENANT = 't1';
const ENV_DIR = '/ws/tst-01';
const TENANT_DIR = `${ENV_DIR}/${TENANT}`;
const BPMN_DIR = `${TENANT_DIR}/Workflows/bpmn`;
const ARGS = { environmentName: HOST, tenantId: TENANT };

const xmlFor = (id, extra = '') => `<definitions><process id="${id}" name="${id}"/>${extra}</definitions>`;
const def = (type, generic = false) => ({ type, displayName: type, generic });
const pathOf = id => `${BPMN_DIR}/${id}.bpmn20.xml`;
const baselineOf = id => `${BPMN_DIR}/${id}.bpmn20.baseline.xml`;
const fileOf = (mem, p) => (mem._files.has(p) ? mem._files.get(p).toString('utf-8') : undefined);
const idInside = text => (/<process\b[^>]*\bid="([^"]*)"/.exec(text ?? '') || [])[1];

// --- scenario plumbing -------------------------------------------------------------------------

let definitions = [];
let serverXml = {};
let serverXmlFails = false;
let deploys = [];
let deployImpl = async () => ({});
let token = 'tok-ABC';
let mem;

adapter.listProcessDefinitions = async () => definitions;
adapter.listJarDeployments = async () => [];
adapter.listAvailableJars = async () => ({ kind: 'notConfigured' });
adapter.getProcessDefinitionXml = async (_a, _t, _e, _tok, id) => {
	if (serverXmlFails) throw new Error('adapter unreachable');
	return serverXml[id] ?? xmlFor(id);
};
adapter.deployProcessDefinition = async (_a, tenant, _e, _tok, name, fileName, xml) => {
	deploys.push({ tenant, name, fileName, xml });
	return deployImpl();
};
TokenStore.prototype.getToken = function getToken(environmentName) {
	return environmentName === HOST ? token : undefined;
};

// Dialog doubles. `answers` is consumed one per warning dialog; `inputs` one per input box.
let answers = [];
let inputs = [];
let warnings = [];
let inputBoxes = [];
let onWarn;
let shown = [];
let deleted = [];
let treeNotified = 0;

vscode.window.withProgress = async (_options, task) => task({ report() {} });
vscode.window.showWarningMessage = async (message, ...rest) => {
	const modal = rest[0] && typeof rest[0] === 'object' ? rest[0].modal === true : false;
	const buttons = rest.filter(x => typeof x === 'string');
	warnings.push({ message, modal, buttons });
	if (onWarn) await onWarn(warnings.length);
	return answers.shift();
};
vscode.window.showInputBox = async options => {
	inputBoxes.push(options);
	return inputs.shift();
};
vscode.window.showTextDocument = async doc => {
	shown.push(String(doc.uri.fsPath));
	return {};
};
vscode.workspace.openTextDocument = async uri => {
	const p = uri.fsPath.replace(/\\/g, '/');
	const text = fileOf(mem, p);
	if (text === undefined) throw new Error(`no such file ${p}`);
	return { uri, getText: () => text, isDirty: false };
};
const realNotify = MultiTenantTreeProvider.prototype.notifyWorkflowDraftsChanged;
MultiTenantTreeProvider.prototype.notifyWorkflowDraftsChanged = function notify(...a) {
	treeNotified++;
	return realNotify.apply(this, a);
};
const gitSourceToken = tokenStoreModule.GIT_SOURCE_TOKEN;

async function start({ deployed = [], local = {}, baselines = {}, server = {} } = {}) {
	definitions = deployed;
	serverXml = server;
	serverXmlFails = false;
	deploys = [];
	deployImpl = async () => ({});
	token = 'tok-ABC';
	answers = [];
	inputs = [];
	warnings = [];
	inputBoxes = [];
	onWarn = undefined;
	shown = [];
	deleted = [];
	treeNotified = 0;
	({ mem } = await activateWith({
		setup: async m => {
			await m.writeFile(`${ENV_DIR}/.reltio-environment.json`, enc({ kind: 'environment', host: HOST }));
			await m.writeFile(`${TENANT_DIR}/WorkflowAdapter.reltio.json`, enc({ version: 1, workflowAdapterUrl: 'https://tst-01-workflow.reltio.com' }));
			for (const [id, text] of Object.entries(local)) await m.writeFile(pathOf(id), enc(text));
			for (const [id, text] of Object.entries(baselines)) await m.writeFile(baselineOf(id), enc(text));
		},
	}));
	// The real lookup needs a completed environment scan; the tenant folder is fixed here.
	rec.locFromPath = p => (p.replace(/\\/g, '/').startsWith(TENANT_DIR + '/') ? { environmentName: HOST, tenantId: TENANT } : undefined);
	const realStat = mem.stat.bind(mem);
	vscode.workspace.fs.stat = async uri => {
		try {
			return await realStat(uri);
		} catch (e) {
			throw new vscode.FileSystemError(e.message, 'FileNotFound');
		}
	};
	const realDelete = mem.delete.bind(mem);
	mem.delete = async (uri, options) => {
		deleted.push({ path: uri.fsPath.replace(/\\/g, '/'), useTrash: options?.useTrash });
		return realDelete(uri, options);
	};
	vscode.workspace.fs.delete = mem.delete;
	rec.warnings.length = 0;
	rec.errors.length = 0;
	rec.infos.length = 0;
	return mem;
}

/** The duplicate picker works from the list the tree has already fetched. */
const listDeployed = async () => {
	await rec.commands.get('reltio.refreshProcessDefinitions')(ARGS);
	await flush();
};
const run = (id, ...args) => rec.commands.get(`reltio.${id}`)(...args);
const clickDefinition = (id, state = 'clean') => new nodes.ProcessDefinitionNode(HOST, TENANT, def(id), state);
const draftNode = id => new nodes.WorkflowDraftNode(HOST, TENANT, { processId: id, processName: id, fileUri: vscode.Uri.file(pathOf(id)) });
const noError = label => assert.deepStrictEqual(rec.errors.map(e => e.message), [], label);

// --- WF-014 deploy -----------------------------------------------------------------------------

async function testDeployReplacingLiveAsksFirst() {
	const text = xmlFor('wfA', '<!-- local edit -->');
	await start({ deployed: [def('wfA')], local: { wfA: text }, baselines: { wfA: xmlFor('wfA') }, server: { wfA: xmlFor('wfA') } });
	assert.ok(rec.commands.has('reltio.deployWorkflow'), 'WF-014 #1: activate() registers reltio.deployWorkflow');

	await run('deployWorkflow', clickDefinition('wfA'));
	await flush();
	assert.strictEqual(warnings.length, 1, 'WF-014 #1: replacing a live workflow asks once, even for the owner\'s own click');
	assert.strictEqual(warnings[0].modal, true, 'WF-014 #1: the question is modal');
	assert.strictEqual(warnings[0].buttons.length, 1, 'WF-014 #1: it offers one action; closing the dialog is the refusal');
	assert.deepStrictEqual(deploys, [], 'WF-014 #1: refusing sends nothing to the tenant');
	assert.strictEqual(fileOf(mem, pathOf('wfA')), text, 'WF-014 #1: refusing leaves the local file as it was');

	answers = [warnings[0].buttons[0]];
	await run('deployWorkflow', clickDefinition('wfA'));
	await flush();
	assert.strictEqual(deploys.length, 1, 'WF-014 #1: confirming deploys exactly once');
	assert.strictEqual(deploys[0].xml, text, 'WF-014 #1: the uploaded XML is the saved file, byte for byte');
	assert.strictEqual(deploys[0].fileName, 'wfA.bpmn20.xml', 'WF-014 #1: the upload uses the id-derived file name');
	assert.strictEqual(deploys[0].tenant, TENANT, 'WF-014 #1: it targets the tenant of the clicked row');
	assert.ok(rec.infos.some(i => /Deployed/.test(i.message)), 'WF-014 #1: success is reported');
	noError('WF-014 #1: no error on the happy path');
}

async function testDeployRefusesUndownloaded() {
	await start({ deployed: [def('wfA')] });
	await run('deployWorkflow', clickDefinition('wfA', 'none'));
	await flush();
	assert.strictEqual(rec.errors.length, 1, 'WF-014 #2: a definition that was never downloaded is refused with one error');
	assert.deepStrictEqual([warnings.length, deploys.length], [0, 0], 'WF-014 #2: no dialog and no upload');
}

async function testDeployNewIdNeedsNoSecondModal() {
	const text = xmlFor('fresh');
	await start({ deployed: [def('wfA')], local: { fresh: text }, server: { fresh: xmlFor('fresh', '<!-- re-serialised -->') } });
	await run('deployWorkflow', draftNode('fresh'));
	await flush();
	assert.strictEqual(warnings.length, 0, 'WF-014 #3: a click that deploys a new id adds no second modal');
	assert.strictEqual(deploys.length, 1, 'WF-014 #3: the draft is uploaded');
	assert.strictEqual(deploys[0].xml, text, 'WF-014 #3: the uploaded XML is the file');
	assert.strictEqual(fileOf(mem, baselineOf('fresh')), xmlFor('fresh', '<!-- re-serialised -->'), 'WF-014 #3: the baseline is the server\'s copy, not what was uploaded');
	noError('WF-014 #3: no error');
}

async function testDeployFromAgentAlwaysAsks() {
	await start({ deployed: [], local: { fresh: xmlFor('fresh') } });
	await run('deployWorkflow', { ...ARGS, processId: 'fresh' });
	await flush();
	assert.strictEqual(warnings.length, 1, 'WF-014 #4: an agent call asks even for a new id');
	assert.strictEqual(warnings[0].modal, true, 'WF-014 #4: the question is modal');
	assert.deepStrictEqual(deploys, [], 'WF-014 #4: declining sends nothing');

	await run('deployWorkflow', { ...ARGS, processId: 'missing' });
	await flush();
	assert.strictEqual(rec.errors.length, 1, 'WF-014 #4: an agent naming a BPMN that does not exist gets one error');
	assert.deepStrictEqual(deploys, [], 'WF-014 #4: and nothing is sent');
}

async function testDeployAsksAgainWhenTenantMoved() {
	const text = xmlFor('wfA', '<!-- mine -->');
	await start({ deployed: [def('wfA')], local: { wfA: text }, baselines: { wfA: xmlFor('wfA') }, server: { wfA: '<definitions><process id="wfA" name="changed by a colleague"/></definitions>' } });
	// First modal: replaces a live workflow. Second: the tenant changed since the last fetch.
	answers = ['x', undefined];
	await run('deployWorkflow', clickDefinition('wfA'));
	await flush();
	assert.strictEqual(warnings.length, 2, 'WF-014 #5: a changed tenant asks a second question');
	assert.deepStrictEqual(warnings[1].buttons.slice().sort(), ['Deploy anyway', 'Review changes'], 'WF-014 #5: it offers review or deploy anyway');
	assert.deepStrictEqual(deploys, [], 'WF-014 #5: cancelling it sends nothing');

	await start({ deployed: [def('wfA')], local: { wfA: text }, baselines: { wfA: xmlFor('wfA') }, server: { wfA: '<definitions><process id="wfA" name="changed by a colleague"/></definitions>' } });
	answers = ['x', 'Deploy anyway'];
	await run('deployWorkflow', clickDefinition('wfA'));
	await flush();
	assert.strictEqual(deploys.length, 1, 'WF-014 #5: "Deploy anyway" deploys');

	await start({ deployed: [def('wfA')], local: { wfA: text }, baselines: { wfA: xmlFor('wfA') }, server: { wfA: '<definitions><process id="wfA" name="changed by a colleague"/></definitions>' } });
	answers = ['x', 'Review changes', undefined];
	await run('deployWorkflow', clickDefinition('wfA'));
	await flush();
	assert.ok(rec.executed.some(c => c[0] === 'vscode.diff'), 'WF-014 #5: "Review changes" opens the diff');
	assert.strictEqual(warnings.length, 3, 'WF-014 #5: and then asks for a final confirmation');
	assert.deepStrictEqual(deploys, [], 'WF-014 #5: declining the final confirmation sends nothing');
}

async function testDeployRefusesIdChangedAfterConfirmation() {
	await start({ deployed: [def('wfA')], local: { wfA: xmlFor('wfA') } });
	answers = ['x'];
	onWarn = async () => {
		await mem.writeFile(pathOf('wfA'), enc(xmlFor('other')));
	};
	await run('deployWorkflow', clickDefinition('wfA'));
	await flush();
	assert.deepStrictEqual(deploys, [], 'WF-014 #6: a file whose id changed after the confirmation is not uploaded');
	assert.strictEqual(rec.errors.length, 1, 'WF-014 #6: the user is told why');
}

async function testDeployFailureIsNotSuccess() {
	await start({ deployed: [], local: { fresh: xmlFor('fresh') } });
	deployImpl = async () => {
		throw new Error('adapter said no');
	};
	await run('deployWorkflow', draftNode('fresh'));
	await flush();
	assert.strictEqual(deploys.length, 1, 'WF-014 #7: the upload was attempted once');
	assert.ok(rec.errors.length >= 1, 'WF-014 #7: a failed deploy reports an error');
	assert.ok(!rec.infos.some(i => /Deployed/.test(i.message)), 'WF-014 #7: and never says "Deployed"');
	assert.strictEqual(fileOf(mem, baselineOf('fresh')), undefined, 'WF-014 #7: no baseline is written for a deploy that failed');
}

async function testDeployNeedsAConnectedTenant() {
	await start({ deployed: [], local: { fresh: xmlFor('fresh') } });
	token = undefined;
	await run('deployWorkflow', draftNode('fresh'));
	await flush();
	assert.deepStrictEqual([deploys.length, rec.errors.length], [0, 1], 'WF-014 #8: signed out sends nothing and says so once');

	await start({ deployed: [], local: { fresh: xmlFor('fresh') } });
	token = gitSourceToken;
	await run('deployWorkflow', draftNode('fresh'));
	await flush();
	assert.deepStrictEqual([deploys.length, rec.errors.length], [0, 1], 'WF-014 #8: a Git-sourced workspace sends nothing and says so once');
}

// --- WF-015 new draft --------------------------------------------------------------------------

async function testNewDraftWritesSkeleton() {
	await start({ deployed: [def('wfA')], local: { taken: xmlFor('taken') } });
	inputs = ['myFlow'];
	await run('newWorkflowDraft', { ...ARGS, displayName: 'My flow' });
	await flush();
	const written = fileOf(mem, pathOf('myFlow'));
	assert.ok(written !== undefined, 'WF-015 #1: the draft is written under the confirmed id');
	assert.strictEqual(idInside(written), 'myFlow', 'WF-015 #1: the process id inside the file is the confirmed id');
	assert.ok(written.includes('My flow'), 'WF-015 #1: the display name is in the file');
	assert.deepStrictEqual(shown, [pathOf('myFlow')], 'WF-015 #1: the new file is opened');
	assert.ok(treeNotified >= 1, 'WF-015 #1: the tree is told');
	noError('WF-015 #1: no error');

	const validate = inputBoxes[0].validateInput;
	assert.ok(validate(''), 'WF-015 #2: an empty id is rejected');
	assert.ok(validate('1bad id!'), 'WF-015 #2: an invalid id is rejected');
	assert.ok(validate('taken'), 'WF-015 #2: the id of an existing draft is rejected');
	assert.ok(validate('TAKEN'), 'WF-015 #2: so is one that differs from it only by case (same file on Windows and macOS)');
	assert.strictEqual(validate('another_one'), undefined, 'WF-015 #2: a valid new id is accepted');
}

async function testNewDraftDeployedIdNeedsConfirmation() {
	await start({ deployed: [def('wfA'), def('builtin', true)] });
	inputs = ['wfA'];
	await run('newWorkflowDraft', { ...ARGS, displayName: 'x' });
	await flush();
	assert.strictEqual(warnings.length, 1, 'WF-015 #3: a deployed id asks first');
	assert.strictEqual(warnings[0].modal, true, 'WF-015 #3: the question is modal');
	// Opening the list downloaded the deployed copy (WF-008); a new draft must never replace it.
	assert.strictEqual(fileOf(mem, pathOf('wfA')), xmlFor('wfA'), 'WF-015 #3: refusing leaves the downloaded copy as it was');
	noError('WF-015 #3: refusing shows no error');

	inputs = ['builtin'];
	answers = ['Use this ID anyway'];
	await run('newWorkflowDraft', { ...ARGS, displayName: 'x' });
	await flush();
	assert.strictEqual(fileOf(mem, pathOf('builtin')), xmlFor('builtin'), 'WF-015 #3: even when confirmed, the downloaded copy is not overwritten by the new draft');
	assert.ok(rec.errors.length >= 1, 'WF-015 #3: and the user is told');

	// An id supplied by an agent goes through the same prompt and the same check.
	warnings.length = 0;
	inputs = ['wfA'];
	await run('newWorkflowDraft', { ...ARGS, processId: 'wfA', displayName: 'x' });
	await flush();
	assert.strictEqual(warnings.length, 1, 'WF-015 #3: a supplied id is checked too');
	assert.strictEqual(inputBoxes[inputBoxes.length - 1].value, 'wfA', 'WF-015 #3: it is pre-filled, not trusted');
}

async function testNewDraftCancelAndNoOverwrite() {
	await start({ deployed: [] });
	inputs = [undefined];
	await run('newWorkflowDraft', { ...ARGS, displayName: 'x' });
	await flush();
	assert.deepStrictEqual([...mem._files.keys()].filter(p => p.startsWith(BPMN_DIR)), [], 'WF-015 #4: cancelling the id prompt writes nothing');
	noError('WF-015 #4: and shows no error');

	const original = xmlFor('exist', '<!-- keep me -->');
	await start({ deployed: [], local: { exist: original } });
	inputs = ['exist'];
	await run('newWorkflowDraft', { ...ARGS, displayName: 'x' });
	await flush();
	assert.strictEqual(fileOf(mem, pathOf('exist')), original, 'WF-015 #5: an existing draft is never overwritten, even if the prompt let the id through');
	assert.ok(rec.errors.length >= 1, 'WF-015 #5: the user is told');
}

// --- WF-016 duplicate --------------------------------------------------------------------------

async function testDuplicateCopiesUnderNewId() {
	const source = drafts.buildBpmnSkeleton('wfA', 'Approval');
	await start({ deployed: [def('wfA')], server: { wfA: source }, local: { wfA: xmlFor('wfA', '<!-- my local edit -->') } });
	await listDeployed();
	inputs = ['wfACopy'];
	await run('duplicateWorkflowDraft', { ...ARGS, sourceProcessId: 'wfA', displayName: 'Approval (copy)' });
	await flush();
	assert.strictEqual(inputBoxes[0].value, 'wfACopy', 'WF-016 #1: the id defaults to "<type>Copy", never the original id');
	const copy = fileOf(mem, pathOf('wfACopy'));
	assert.strictEqual(idInside(copy), 'wfACopy', 'WF-016 #1: the copy carries the new id');
	assert.ok(!/\bid="wfA"/.test(copy), 'WF-016 #1: nothing in the copy still names the original id');
	assert.strictEqual(fileOf(mem, pathOf('wfA')), xmlFor('wfA', '<!-- my local edit -->'), 'WF-016 #1: the original local file is untouched');
	assert.deepStrictEqual(deploys, [], 'WF-016 #1: duplicating never deploys');
	noError('WF-016 #1: no error');
}

async function testDuplicateFailuresWriteNothing() {
	await start({ deployed: [def('wfA')], server: { wfA: drafts.buildBpmnSkeleton('wfA', 'A') } });
	await listDeployed();
	serverXmlFails = true;
	inputs = ['wfACopy'];
	await run('duplicateWorkflowDraft', { ...ARGS, sourceProcessId: 'wfA', displayName: 'x' });
	await flush();
	assert.ok(rec.errors.length >= 1, 'WF-016 #2: a failed fetch reports an error');
	assert.strictEqual(fileOf(mem, pathOf('wfACopy')), undefined, 'WF-016 #2: and writes nothing');

	await start({ deployed: [def('wfA')], server: { wfA: '<definitions></definitions>' } });
	await listDeployed();
	inputs = ['wfACopy'];
	await run('duplicateWorkflowDraft', { ...ARGS, sourceProcessId: 'wfA', displayName: 'x' });
	await flush();
	assert.ok(rec.errors.length >= 1, 'WF-016 #2: a source with no <process> reports an error');
	assert.strictEqual(fileOf(mem, pathOf('wfACopy')), undefined, 'WF-016 #2: and writes nothing, rather than copying the original unchanged');
}

// --- WF-017 delete draft / discard changes -----------------------------------------------------

async function testDeleteDraftNeedsConfirmation() {
	await start({ local: { one: xmlFor('one'), two: xmlFor('two') } });
	await run('deleteWorkflowDraft', draftNode('one'));
	await flush();
	assert.strictEqual(warnings[0].modal, true, 'WF-017 #1: delete asks with a modal');
	assert.deepStrictEqual(deleted, [], 'WF-017 #1: closing the dialog deletes nothing');

	answers = ['Delete'];
	await run('deleteWorkflowDraft', draftNode('one'));
	await flush();
	assert.deepStrictEqual(deleted, [{ path: pathOf('one'), useTrash: true }], 'WF-017 #2: confirming moves only that file to the trash');
	assert.notStrictEqual(fileOf(mem, pathOf('two')), undefined, 'WF-017 #2: other drafts are untouched');
	assert.ok(treeNotified >= 1, 'WF-017 #2: the tree is told');
	noError('WF-017 #2: no error');
}

async function testDiscardRestoresBaseline() {
	const base = xmlFor('wfA');
	await start({ deployed: [def('wfA')], local: { wfA: xmlFor('wfA', '<!-- edit -->') }, baselines: { wfA: base } });
	await run('discardWorkflowBpmnChanges', clickDefinition('wfA', 'changed'));
	await flush();
	assert.strictEqual(warnings[0].modal, true, 'WF-017 #1: discard asks with a modal');
	assert.strictEqual(fileOf(mem, pathOf('wfA')), xmlFor('wfA', '<!-- edit -->'), 'WF-017 #1: closing the dialog keeps the edit');

	answers = ['Discard changes'];
	await run('discardWorkflowBpmnChanges', clickDefinition('wfA', 'changed'));
	await flush();
	assert.strictEqual(fileOf(mem, pathOf('wfA')), base, 'WF-017 #3: confirming restores the baseline text');

	const edited = xmlFor('wfB', '<!-- edit -->');
	await start({ deployed: [def('wfB')], local: { wfB: edited } });
	answers = ['Discard changes'];
	await run('discardWorkflowBpmnChanges', clickDefinition('wfB', 'changed'));
	await flush();
	assert.strictEqual(fileOf(mem, pathOf('wfB')), edited, 'WF-017 #3: with no baseline the edit is kept');
	assert.strictEqual(rec.errors.length, 1, 'WF-017 #3: and the user is told why');
}

(async () => {
	let finished = false;
	process.on('exit', code => {
		if (!finished && code === 0) {
			console.error('test-workflow-commands: exited before finishing (a pending promise)');
			process.exitCode = 1;
		}
	});
	const tests = [
		testDeployReplacingLiveAsksFirst,
		testDeployRefusesUndownloaded,
		testDeployNewIdNeedsNoSecondModal,
		testDeployFromAgentAlwaysAsks,
		testDeployAsksAgainWhenTenantMoved,
		testDeployRefusesIdChangedAfterConfirmation,
		testDeployFailureIsNotSuccess,
		testDeployNeedsAConnectedTenant,
		testNewDraftWritesSkeleton,
		testNewDraftDeployedIdNeedsConfirmation,
		testNewDraftCancelAndNoOverwrite,
		testDuplicateCopiesUnderNewId,
		testDuplicateFailuresWriteNothing,
		testDeleteDraftNeedsConfirmation,
		testDiscardRestoresBaseline,
	];
	for (const t of tests) {
		try {
			await t();
		} catch (e) {
			console.error(`FAILED in ${t.name}`);
			throw e;
		}
	}
	finished = true;
	assert.deepStrictEqual(h.unhandled, [], 'WF-014: no unhandled rejection from any command');
	console.log('test-workflow-commands: OK');
	process.exit(0);
})().catch(e => {
	console.error(e);
	process.exit(1);
});
