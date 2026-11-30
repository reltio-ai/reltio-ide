#!/usr/bin/env node
'use strict';
/**
 * Regression area: Tenant Explorer & UX (Remove Tenant and Remove Environment, behaviour)
 *
 * Tier A/B: drives the real compiled `activate()` and runs `reltio.removeTenant` and
 * `reltio.removeEnvironment` on an in-memory workspace with the dialogs answered by the script.
 * Both commands delete a folder tree, so the checks are about asking first, deleting only what was
 * named, and cleaning up the session that went with it.
 *   TREE-021  Remove Tenant: #1 nothing is deleted unless the modal is confirmed; #2 confirming
 *             deletes that tenant's folder and nothing in a sibling tenant or another environment,
 *             and tells the tree; #3 a delete that fails shows an error and does not tell the tree.
 *   TREE-022  Remove Environment: #1 nothing happens unless the modal is confirmed; #2 confirming
 *             deletes that environment's folder only, ends its session, deletes its stored
 *             refresh token and OAuth client, and tells the tree; #3 another environment keeps its
 *             session and files.
 *
 * Not covered here (manual QA, Tier C): the tree repainting after the removal.
 */
const assert = require('assert');
// Must be first: it extends the vscode stub and installs the fake clock before any dist/ import.
const h = require('./lib/activation-harness.cjs');
const { rec, activateWith, flush, enc, TokenStore, MultiTenantTreeProvider } = h;
const { importDist } = require('./lib/import-dist.cjs');
const vscode = require('./lib/vscode-stub.cjs');

const { SessionStore } = importDist('api/sessionStore');
const { OAuthCredentialsStore } = importDist('api/oauthCredentialsStore');
const nodes = importDist('tree/multiTenantNodes');

const HOST = 'tst-01.reltio.com';
const OTHER = 'tst-02.reltio.com';
const pathIn = (host, ...rest) => ['/ws', host === HOST ? 'tst-01' : 'tst-02', ...rest].join('/');

let mem;
let answers = [];
let warnings = [];
let treeCalls = [];
let sessionCleared = [];
let refreshDeleted = [];
let clientDeleted = [];

vscode.window.showWarningMessage = async (message, ...rest) => {
	const modal = rest[0] && typeof rest[0] === 'object' ? rest[0].modal === true : false;
	warnings.push({ message, modal, buttons: rest.filter(x => typeof x === 'string') });
	return answers.shift();
};
const realRemoveTenant = MultiTenantTreeProvider.prototype.removeTenant;
MultiTenantTreeProvider.prototype.removeTenant = function removeTenant(env, tenant) {
	treeCalls.push(['tenant', env, tenant]);
	return realRemoveTenant.call(this, env, tenant);
};
const realRemoveEnvironment = MultiTenantTreeProvider.prototype.removeEnvironment;
MultiTenantTreeProvider.prototype.removeEnvironment = function removeEnvironment(env) {
	treeCalls.push(['environment', env]);
	return realRemoveEnvironment.call(this, env);
};
const realClear = TokenStore.prototype.clearSession;
TokenStore.prototype.clearSession = function clearSession(env) {
	sessionCleared.push(env);
	return realClear.call(this, env);
};
SessionStore.prototype.deleteRefreshToken = async function deleteRefreshToken(env) {
	refreshDeleted.push(env);
};
OAuthCredentialsStore.prototype.deleteClientCredentials = async function deleteClientCredentials(env) {
	clientDeleted.push(env);
};

async function start() {
	answers = [];
	warnings = [];
	treeCalls = [];
	sessionCleared = [];
	refreshDeleted = [];
	clientDeleted = [];
	({ mem } = await activateWith({
		setup: async m => {
			for (const [host, folder] of [[HOST, 'tst-01'], [OTHER, 'tst-02']]) {
				await m.writeFile(`/ws/${folder}/.reltio-environment.json`, enc({ kind: 'environment', host }));
				for (const tenant of ['t1', 't2']) {
					await m.writeFile(`/ws/${folder}/${tenant}/Business Config/BusinessConfig.json`, enc('{}'));
				}
			}
		},
	}));
	rec.errors.length = 0;
}

const exists = p => mem._files.has(p);
const tenantNode = (host, tenant) => new nodes.TenantNode(host, tenant, true, false, true);
const envNode = host => new nodes.EnvironmentNode(host, true, false);
const run = (id, node) => rec.commands.get(`reltio.${id}`)(node);

async function testRemoveTenant() {
	await start();
	assert.ok(rec.commands.has('reltio.removeTenant'), 'TREE-021 #1: activate() registers reltio.removeTenant');
	const file = pathIn(HOST, 't1', 'Business Config', 'BusinessConfig.json');

	await run('removeTenant', tenantNode(HOST, 't1'));
	await flush();
	assert.strictEqual(warnings.length, 1, 'TREE-021 #1: remove asks once');
	assert.strictEqual(warnings[0].modal, true, 'TREE-021 #1: the question is modal');
	assert.ok(warnings[0].message.includes('t1') && warnings[0].message.includes(HOST), 'TREE-021 #1: it names the tenant and the environment');
	assert.ok(exists(file) && treeCalls.length === 0, 'TREE-021 #1: closing the dialog deletes nothing and does not touch the tree');

	answers = ['Remove'];
	await run('removeTenant', tenantNode(HOST, 't1'));
	await flush();
	assert.ok(!exists(file), 'TREE-021 #2: confirming deletes the tenant\'s files');
	assert.ok(exists(pathIn(HOST, 't2', 'Business Config', 'BusinessConfig.json')), 'TREE-021 #2: a sibling tenant in the same environment is kept');
	assert.ok(exists(pathIn(OTHER, 't1', 'Business Config', 'BusinessConfig.json')), 'TREE-021 #2: the same tenant id in another environment is kept');
	assert.deepStrictEqual(treeCalls, [['tenant', HOST, 't1']], 'TREE-021 #2: the tree is told exactly once, for that tenant');
	assert.deepStrictEqual(sessionCleared, [], 'TREE-021 #2: removing a tenant does not end the environment session');
	assert.deepStrictEqual(rec.errors, [], 'TREE-021 #2: no error');

	await start();
	mem.delete = async () => {
		throw new Error('disk is read-only');
	};
	vscode.workspace.fs.delete = mem.delete;
	answers = ['Remove'];
	await run('removeTenant', tenantNode(HOST, 't1'));
	await flush();
	assert.strictEqual(rec.errors.length, 1, 'TREE-021 #3: a failed delete shows one error');
	assert.deepStrictEqual(treeCalls, [], 'TREE-021 #3: and the tree is not told the tenant is gone');
}

async function testRemoveEnvironment() {
	await start();
	assert.ok(rec.commands.has('reltio.removeEnvironment'), 'TREE-022 #1: activate() registers reltio.removeEnvironment');
	const marker = pathIn(HOST, '.reltio-environment.json');

	await run('removeEnvironment', envNode(HOST));
	await flush();
	assert.strictEqual(warnings[0].modal, true, 'TREE-022 #1: remove asks with a modal');
	assert.ok(warnings[0].message.includes(HOST), 'TREE-022 #1: it names the environment');
	assert.ok(exists(marker), 'TREE-022 #1: closing the dialog deletes nothing');
	assert.deepStrictEqual([sessionCleared, refreshDeleted, clientDeleted, treeCalls], [[], [], [], []], 'TREE-022 #1: and ends no session');

	answers = ['Remove'];
	await run('removeEnvironment', envNode(HOST));
	await flush();
	assert.ok(!exists(marker) && !exists(pathIn(HOST, 't1', 'Business Config', 'BusinessConfig.json')), 'TREE-022 #2: confirming deletes the environment folder with its tenants');
	assert.deepStrictEqual(sessionCleared, [HOST], 'TREE-022 #2: its session is ended');
	assert.deepStrictEqual(refreshDeleted, [HOST], 'TREE-022 #2: its stored refresh token is deleted');
	assert.deepStrictEqual(clientDeleted, [HOST], 'TREE-022 #2: its stored OAuth client is deleted');
	assert.deepStrictEqual(treeCalls, [['environment', HOST]], 'TREE-022 #2: the tree is told once');
	assert.ok(exists(pathIn(OTHER, '.reltio-environment.json')) && exists(pathIn(OTHER, 't2', 'Business Config', 'BusinessConfig.json')), 'TREE-022 #3: another environment keeps its files');
	assert.ok(!sessionCleared.includes(OTHER) && !refreshDeleted.includes(OTHER) && !clientDeleted.includes(OTHER), 'TREE-022 #3: and its session and stored credentials');
	assert.deepStrictEqual(rec.errors, [], 'TREE-022 #2: no error');
}

(async () => {
	let finished = false;
	process.on('exit', code => {
		if (!finished && code === 0) {
			console.error('test-tenant-commands: exited before finishing (a pending promise)');
			process.exitCode = 1;
		}
	});
	for (const t of [testRemoveTenant, testRemoveEnvironment]) {
		try {
			await t();
		} catch (e) {
			console.error(`FAILED in ${t.name}`);
			throw e;
		}
	}
	finished = true;
	assert.deepStrictEqual(h.unhandled, [], 'TREE-021: no unhandled rejection from any command');
	console.log('test-tenant-commands: OK');
	process.exit(0);
})().catch(e => {
	console.error(e);
	process.exit(1);
});
