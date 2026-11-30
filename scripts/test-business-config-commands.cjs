#!/usr/bin/env node
'use strict';
/**
 * Regression area: Business Configuration (Apply and Get Configuration, behaviour)
 *
 * Tier A/B: drives the real compiled `activate()` and runs `reltio.applyL3Configuration` and
 * `reltio.fetchL3` with the Reltio API replaced by fakes, an in-memory workspace, and the dialogs
 * answered by the script. These two commands move a whole tenant configuration in either
 * direction, so the checks are about what is asked first and what is overwritten. Assertions are
 * on which dialog appears, whether it is modal and which buttons it offers, not on the full text.
 *   BIZCFG-017  Apply: #1 a server that still matches the last fetch asks once, and anything but
 *               "Yes" sends nothing; #2 "Yes" sends the saved file byte for byte and refreshes the
 *               baseline from the server; #3 a server that changed since the last fetch must be
 *               reviewed, and skipping or closing sends nothing; #4 no token, no baseline, unsaved
 *               edits or a source missing required fields stop before anything is sent; #5 a
 *               failed PUT shows an error, never "applied", and keeps the old baseline.
 *   BIZCFG-018  Get Configuration: #1 local edits that were never applied ask first, name the file,
 *               and closing the dialog overwrites nothing; #2 "Fetch anyway" replaces the file and
 *               the baseline with the server copy; #3 an unedited file is refreshed without a
 *               dialog; #4 a failed fetch or a signed-out user leaves the file as it was.
 *
 * Not covered here (manual QA, Tier C): the diff editor, the look of the dialogs.
 * The Git history compare commands and the RDM chain that follows Get Configuration are asserted
 * in test-tenant-explorer-ux.cjs and test-rdm-*.cjs.
 */
const assert = require('assert');
// Must be first: it extends the vscode stub and installs the fake clock before any dist/ import.
const h = require('./lib/activation-harness.cjs');
const { rec, activateWith, flush, enc, TokenStore } = h;
const { importDist } = require('./lib/import-dist.cjs');
const vscode = require('./lib/vscode-stub.cjs');

const client = importDist('api/reltioClient');
const nodes = importDist('tree/multiTenantNodes');

const HOST = 'tst-01.reltio.com';
const TENANT = 't1';
const ENV_DIR = '/ws/tst-01';
const TENANT_DIR = `${ENV_DIR}/${TENANT}`;
const L3 = `${TENANT_DIR}/Business Config/BusinessConfig.json`;
const BASELINE = `${TENANT_DIR}/.reltio-ide/BusinessConfig.baseline.json`;

const source = (label = 'A') => ({ uri: 'configuration/sources/A', label, abbreviation: 'A' });
const config = (label, extra = {}) => JSON.stringify({ uri: 'configuration', sources: [source(label)], ...extra }, null, 2);
const fileOf = (mem, p) => (mem._files.has(p) ? mem._files.get(p).toString('utf-8') : undefined);
const tenantNode = (hasL3 = true) => new nodes.TenantNode(HOST, TENANT, hasL3, false, true);

// --- scenario plumbing -------------------------------------------------------------------------

let remote = config('A');
let remoteFails = false;
let puts = [];
let putFails = false;
let fetches = 0;
let token = 'tok-ABC';
let mem;
let answers = [];
let warnings = [];
let infos = [];

client.fetchL3Configuration = async () => {
	fetches++;
	if (remoteFails) throw new Error('server unreachable');
	return remote;
};
client.putL3Configuration = async (_env, tenant, _token, text) => {
	puts.push({ tenant, text });
	if (putFails) throw new Error('server rejected the configuration');
	remote = text; // what the server holds after a successful PUT
};
// Get Configuration continues into the RDM chain; a tenant without RDM ends it silently.
client.fetchTenantPhysicalConfiguration = async () => ({});
TokenStore.prototype.getToken = function getToken(environmentName) {
	return environmentName === HOST ? token : undefined;
};
vscode.window.withProgress = async (_options, task) => task({ report() {} });
vscode.window.showWarningMessage = async (message, ...rest) => {
	const modal = rest[0] && typeof rest[0] === 'object' ? rest[0].modal === true : false;
	warnings.push({ message, modal, buttons: rest.filter(x => typeof x === 'string') });
	return answers.shift();
};
vscode.window.showInformationMessage = async message => {
	infos.push(message);
	return undefined;
};

async function start({ local = config('A'), baseline = config('A'), server = config('A') } = {}) {
	remote = server;
	remoteFails = false;
	puts = [];
	putFails = false;
	fetches = 0;
	token = 'tok-ABC';
	answers = [];
	warnings = [];
	infos = [];
	vscode.workspace.textDocuments = [];
	({ mem } = await activateWith({
		setup: async m => {
			await m.writeFile(`${ENV_DIR}/.reltio-environment.json`, enc({ kind: 'environment', host: HOST }));
			await m.writeFile(L3, enc(local));
			if (baseline !== null) await m.writeFile(BASELINE, enc(baseline));
		},
	}));
	rec.warnings.length = 0;
	rec.errors.length = 0;
	return mem;
}

const run = (id, node = tenantNode()) => rec.commands.get(`reltio.${id}`)(node);
const noError = label => assert.deepStrictEqual(rec.errors.map(e => e.message), [], label);

// --- BIZCFG-017 apply --------------------------------------------------------------------------

async function testApplyAsksWhenServerMatchesBaseline() {
	const local = config('A renamed');
	await start({ local });
	assert.ok(rec.commands.has('reltio.applyL3Configuration'), 'BIZCFG-017 #1: activate() registers reltio.applyL3Configuration');

	await run('applyL3Configuration');
	await flush();
	assert.strictEqual(warnings.length, 1, 'BIZCFG-017 #1: apply asks once');
	assert.strictEqual(warnings[0].modal, true, 'BIZCFG-017 #1: the question is modal');
	assert.ok(warnings[0].buttons.includes('Yes') && warnings[0].buttons.length === 3, 'BIZCFG-017 #1: it offers Yes, view changes and do not apply');
	assert.deepStrictEqual(puts, [], 'BIZCFG-017 #1: closing the dialog sends nothing');

	answers = ["Don't apply"];
	await run('applyL3Configuration');
	await flush();
	assert.deepStrictEqual(puts, [], 'BIZCFG-017 #1: "Don\'t apply" sends nothing');

	answers = ['Yes'];
	await run('applyL3Configuration');
	await flush();
	assert.strictEqual(puts.length, 1, 'BIZCFG-017 #2: "Yes" sends exactly one PUT');
	assert.strictEqual(puts[0].text, local, 'BIZCFG-017 #2: the body is the saved file, byte for byte');
	assert.strictEqual(puts[0].tenant, TENANT, 'BIZCFG-017 #2: it targets the tenant of the clicked row');
	assert.ok(infos.some(i => /applied/i.test(i)), 'BIZCFG-017 #2: success is reported');
	assert.strictEqual(JSON.parse(fileOf(mem, BASELINE)).sources[0].label, 'A renamed', 'BIZCFG-017 #2: the baseline is refreshed from the server');
	noError('BIZCFG-017 #2: no error');
}

async function testApplyMustReviewWhenServerMoved() {
	await start({ local: config('mine'), server: config('theirs') });
	answers = ['Skip'];
	await run('applyL3Configuration');
	await flush();
	assert.strictEqual(warnings.length, 1, 'BIZCFG-017 #3: a changed server asks');
	assert.strictEqual(warnings[0].modal, true, 'BIZCFG-017 #3: the question is modal');
	assert.ok(!warnings[0].buttons.includes('Yes'), 'BIZCFG-017 #3: there is no one-click "Yes" when the server moved');
	assert.deepStrictEqual(puts, [], 'BIZCFG-017 #3: skipping sends nothing');
	assert.ok(!rec.executed.some(c => c[0] === 'vscode.diff'), 'BIZCFG-017 #3: skipping opens no diff');

	await run('applyL3Configuration');
	await flush();
	assert.deepStrictEqual(puts, [], 'BIZCFG-017 #3: closing the dialog sends nothing');
	assert.ok(!rec.executed.some(c => c[0] === 'vscode.diff'), 'BIZCFG-017 #3: closing the dialog opens no diff');

	answers = ['Review changes'];
	await run('applyL3Configuration');
	await flush();
	assert.ok(rec.executed.some(c => c[0] === 'vscode.diff'), 'BIZCFG-017 #3: reviewing opens the remote against local diff');
	assert.deepStrictEqual(puts, [], 'BIZCFG-017 #3: nothing is sent until the review is confirmed');
}

async function testApplyStopsBeforeSending() {
	await start({ local: config('mine') });
	token = undefined;
	await run('applyL3Configuration');
	await flush();
	assert.deepStrictEqual([puts.length, fetches, rec.errors.length], [0, 0, 1], 'BIZCFG-017 #4: signed out sends nothing and says so');

	await start({ local: config('mine'), baseline: null });
	await run('applyL3Configuration');
	await flush();
	assert.deepStrictEqual([puts.length, fetches, rec.errors.length], [0, 0, 1], 'BIZCFG-017 #4: without a baseline nothing is fetched or sent, and the user is told to fetch first');

	await start({ local: config('mine') });
	vscode.workspace.textDocuments = [{ uri: vscode.Uri.file(L3), isDirty: true, save: async () => false }];
	await run('applyL3Configuration');
	await flush();
	assert.deepStrictEqual([puts.length, fetches, rec.errors.length], [0, 0, 1], 'BIZCFG-017 #4: unsaved edits that cannot be saved stop the apply');

	const bad = JSON.stringify({ uri: 'configuration', sources: [{ uri: 'configuration/sources/B', label: '', abbreviation: 'B' }] }, null, 2);
	await start({ local: bad });
	answers = ['Yes'];
	await run('applyL3Configuration');
	await flush();
	assert.deepStrictEqual(puts, [], 'BIZCFG-017 #4: a source missing required fields is never sent');
	assert.strictEqual(rec.errors.length, 1, 'BIZCFG-017 #4: and the user is told which one');
	assert.ok(/configuration\/sources\/B/.test(rec.errors[0].message), 'BIZCFG-017 #4: the message names the source');

	await run('applyL3Configuration', tenantNode(false));
	await flush();
	assert.strictEqual(rec.errors.length, 1, 'BIZCFG-017 #4: a tenant with no local configuration is a no-op');
}

async function testApplyFailureIsNotSuccess() {
	const base = config('A');
	await start({ local: config('mine'), baseline: base, server: base });
	putFails = true;
	answers = ['Yes'];
	await run('applyL3Configuration');
	await flush();
	assert.strictEqual(puts.length, 1, 'BIZCFG-017 #5: the PUT was attempted once');
	assert.ok(rec.errors.length >= 1, 'BIZCFG-017 #5: a rejected apply shows an error');
	assert.ok(!infos.some(i => /applied/i.test(i)), 'BIZCFG-017 #5: and never says "applied"');
	assert.strictEqual(fileOf(mem, BASELINE), base, 'BIZCFG-017 #5: the baseline is not moved by a failed apply');
	assert.strictEqual(fileOf(mem, L3), config('mine'), 'BIZCFG-017 #5: the local file is untouched');
}

// --- BIZCFG-018 fetch --------------------------------------------------------------------------

async function testFetchProtectsUnappliedEdits() {
	const edited = config('my unapplied edit');
	await start({ local: edited, baseline: config('A'), server: config('server copy') });
	assert.ok(rec.commands.has('reltio.fetchL3'), 'BIZCFG-018 #1: activate() registers reltio.fetchL3');

	await run('fetchL3');
	await flush();
	assert.strictEqual(warnings.length, 1, 'BIZCFG-018 #1: unapplied local edits ask first');
	assert.strictEqual(warnings[0].modal, true, 'BIZCFG-018 #1: the question is modal');
	assert.ok(warnings[0].message.includes('BusinessConfig.json'), 'BIZCFG-018 #1: it names the file that would be overwritten');
	assert.ok(warnings[0].buttons.includes('Fetch anyway'), 'BIZCFG-018 #1: it offers to fetch anyway');
	assert.strictEqual(fileOf(mem, L3), edited, 'BIZCFG-018 #1: closing the dialog leaves the file as it was');
	assert.strictEqual(fetches, 0, 'BIZCFG-018 #1: and nothing was fetched');

	answers = ['Fetch anyway'];
	await run('fetchL3');
	await flush();
	assert.strictEqual(JSON.parse(fileOf(mem, L3)).sources[0].label, 'server copy', 'BIZCFG-018 #2: "Fetch anyway" replaces the file with the server copy');
	assert.strictEqual(JSON.parse(fileOf(mem, BASELINE)).sources[0].label, 'server copy', 'BIZCFG-018 #2: and the baseline with it');
	noError('BIZCFG-018 #2: no error');
}

async function testFetchRefreshesUneditedFileSilently() {
	await start({ local: config('A'), baseline: config('A'), server: config('server copy') });
	await run('fetchL3');
	await flush();
	assert.strictEqual(warnings.length, 0, 'BIZCFG-018 #3: an unedited file is refreshed with no dialog');
	assert.strictEqual(JSON.parse(fileOf(mem, L3)).sources[0].label, 'server copy', 'BIZCFG-018 #3: the file is the server copy');
}

async function testFetchFailuresKeepTheFile() {
	await start({ local: config('A'), baseline: config('A') });
	remoteFails = true;
	await run('fetchL3');
	await flush();
	assert.strictEqual(fileOf(mem, L3), config('A'), 'BIZCFG-018 #4: a failed fetch leaves the file as it was');
	assert.ok(rec.errors.length >= 1, 'BIZCFG-018 #4: and shows an error');

	await start({ local: config('A'), baseline: config('A') });
	token = undefined;
	await run('fetchL3');
	await flush();
	assert.deepStrictEqual([fetches, rec.errors.length], [0, 1], 'BIZCFG-018 #4: signed out fetches nothing and says so');
}

(async () => {
	let finished = false;
	process.on('exit', code => {
		if (!finished && code === 0) {
			console.error('test-business-config-commands: exited before finishing (a pending promise)');
			process.exitCode = 1;
		}
	});
	const tests = [
		testApplyAsksWhenServerMatchesBaseline,
		testApplyMustReviewWhenServerMoved,
		testApplyStopsBeforeSending,
		testApplyFailureIsNotSuccess,
		testFetchProtectsUnappliedEdits,
		testFetchRefreshesUneditedFileSilently,
		testFetchFailuresKeepTheFile,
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
	assert.deepStrictEqual(h.unhandled, [], 'BIZCFG-017: no unhandled rejection from any command');
	console.log('test-business-config-commands: OK');
	process.exit(0);
})().catch(e => {
	console.error(e);
	process.exit(1);
});
