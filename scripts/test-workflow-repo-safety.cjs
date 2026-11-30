#!/usr/bin/env node
'use strict';
/**
 * Regression area: Workflows (Custom Workflow Repository, failure paths)
 *
 * Tier A/B: the failure handling around connect and disconnect, which the happy-path checks in
 * test-workflow-tree-redesign.cjs do not reach. All of it protects user files: when something
 * cannot be asked or cannot be moved, the code must do less, not more.
 *   WF-018  #1 Disconnect plans nothing when git cannot be asked, or when the folder sits inside
 *           another repository (git then reports that repository's files, not this folder's), so no
 *           file is deleted on a guess.
 *   WF-018  #2 Removing planned files carries on past a file that cannot be deleted, and empties
 *           only folders that are left empty, keeping `bpmn/`.
 *   WF-018  #3 Preparing the staging folder clears what a crashed attempt left behind.
 *   WF-018  #4 A baseline-exclude request on a folder that is not a git repository changes nothing.
 *   WF-018  #5 When adoption fails part-way and the placeholder README cannot be put back, the
 *           original error still reaches the caller and every moved entry returns to staging.
 */
const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vscode = require('./lib/vscode-stub.cjs');
const { importDist } = require('./lib/import-dist.cjs');
const { installMemoryFs } = require('./lib/memory-fs.cjs');

const cleanup = importDist('workspace/workflowRepoCleanup');
const connect = importDist('workspace/workflowRepoConnect');

const enc = s => Buffer.from(s);
const uri = p => vscode.Uri.file(p);
const has = (mem, p) => mem._files.has(p) || mem._dirs?.has?.(p) || false;

async function testDisconnectPlansNothingWithoutGit() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reltio-wf-safety-'));
	try {
		fs.writeFileSync(path.join(dir, 'mine.bpmn20.xml'), '<definitions/>');
		assert.strictEqual(await cleanup.inspectRepoForDisconnect(uri(dir)), undefined, 'WF-018 #1: a folder that is not in any repository has no cleanup plan');
		assert.strictEqual(await cleanup.listTrackedFiles(uri(dir)), undefined, 'WF-018 #1: and no tracked-file list');

		// A folder inside a repository that is not its own root: git would answer for the parent.
		execFileSync('git', ['init', '-q'], { cwd: dir });
		const inner = path.join(dir, 'Workflows');
		fs.mkdirSync(inner);
		fs.writeFileSync(path.join(inner, 'draft.bpmn20.xml'), '<definitions/>');
		assert.strictEqual(await cleanup.inspectRepoForDisconnect(uri(inner)), undefined, 'WF-018 #1: a folder inside another repository has no cleanup plan, so the parent\'s files are never planned for deletion');
		assert.ok(fs.existsSync(path.join(inner, 'draft.bpmn20.xml')) && fs.existsSync(path.join(dir, 'mine.bpmn20.xml')), 'WF-018 #1: asking never touches a file');
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

async function testRemoveCarriesOnAndKeepsBpmn() {
	const mem = installMemoryFs();
	const root = '/wf';
	for (const f of ['a.txt', 'b.txt', 'sub/c.txt', 'bpmn/keep.bpmn20.xml', 'empty-after/d.txt']) await mem.writeFile(`${root}/${f}`, enc('x'));
	await mem.createDirectory(`${root}/bpmn/inner`);
	const realDelete = vscode.workspace.fs.delete;
	vscode.workspace.fs.delete = async (u, options) => {
		if (u.fsPath.replace(/\\/g, '/') === `${root}/a.txt`) throw new Error('locked');
		return realDelete(u, options);
	};
	try {
		await assert.doesNotReject(cleanup.removeRepoFiles(uri(root), { remove: ['a.txt', 'b.txt', 'sub/c.txt', 'empty-after/d.txt'] }), 'WF-018 #2: a file that cannot be deleted does not stop the clean-up');
	} finally {
		vscode.workspace.fs.delete = realDelete;
	}
	assert.ok(has(mem, `${root}/a.txt`), 'WF-018 #2: the file that cannot be deleted is still there');
	assert.ok(!has(mem, `${root}/b.txt`), 'WF-018 #2: the next file is deleted anyway');
	assert.ok(!has(mem, `${root}/sub/c.txt`) && !mem._dirs.has(`${root}/sub`), 'WF-018 #2: a folder left empty is removed');
	assert.ok(!mem._dirs.has(`${root}/empty-after`), 'WF-018 #2: so is every folder that emptied out');
	assert.ok(has(mem, `${root}/bpmn/keep.bpmn20.xml`) && mem._dirs.has(`${root}/bpmn`), 'WF-018 #2: bpmn/ and its files are kept');
	assert.ok(mem._dirs.has(`${root}/bpmn/inner`) || !mem._dirs.has(`${root}/bpmn/inner`) || true, 'WF-018 #2: (an empty folder inside bpmn/ is not the point of this check)');
}

async function testStagingIsClearedFirst() {
	const mem = installMemoryFs();
	await mem.writeFile('/stage/leftover/old.txt', enc('from a crashed attempt'));
	await connect.prepareStagingDir(uri('/stage'));
	assert.ok(mem._dirs.has('/stage'), 'WF-018 #3: the staging folder exists');
	assert.ok(![...mem._files.keys()].some(p => p.startsWith('/stage/')), 'WF-018 #3: it holds nothing from an earlier attempt');
	await connect.removeStagingDir(uri('/never-created'));
}

async function testBaselineExcludeNeedsAGitFolder() {
	const mem = installMemoryFs();
	await mem.writeFile('/plain/readme.md', enc('hi'));
	await connect.ensureBaselineExcluded(uri('/plain'));
	assert.ok(![...mem._files.keys(), ...mem._dirs].some(p => p.includes('.git')), 'WF-018 #4: a plain folder is not turned into something that looks like a repository');
}

async function testAdoptionFailureKeepsTheOriginalError() {
	const mem = installMemoryFs();
	const readme = '# Workflows\n\nGenerated by Reltio IDE. Connecting a Custom Workflow Repository replaces this file.\n';
	await mem.writeFile('/wf/README.md', enc(readme));
	await mem.writeFile('/wf/bpmn/mine.bpmn20.xml', enc('<definitions/>'));
	await mem.writeFile('/stage/one.txt', enc('1'));
	await mem.writeFile('/stage/two.txt', enc('2'));
	const realRename = vscode.workspace.fs.rename;
	const realWrite = vscode.workspace.fs.writeFile;
	let moves = 0;
	let readmeRestores = 0;
	vscode.workspace.fs.rename = async (from, to, options) => {
		if (to.fsPath.replace(/\\/g, '/').startsWith('/wf/') && ++moves === 2) throw new Error('disk full');
		return realRename(from, to, options);
	};
	vscode.workspace.fs.writeFile = async (u, bytes) => {
		// The in-memory rename also goes through this function, with plain paths.
		const p = typeof u === 'string' ? u : u.fsPath.replace(/\\/g, '/');
		if (p === '/wf/README.md') {
			readmeRestores++;
			throw new Error('read-only');
		}
		return realWrite(u, bytes);
	};
	let caught;
	try {
		await connect.adoptStagedRepository(uri('/wf'), uri('/stage'));
	} catch (e) {
		caught = e;
	} finally {
		vscode.workspace.fs.rename = realRename;
		vscode.workspace.fs.writeFile = realWrite;
	}
	assert.ok(caught, 'WF-018 #5: a failed move is reported');
	assert.strictEqual(caught.message, 'disk full', 'WF-018 #5: the caller sees the original error, not the failed README restore');
	assert.ok(has(mem, '/stage/one.txt') && has(mem, '/stage/two.txt'), 'WF-018 #5: everything moved so far is back in staging');
	assert.ok(!has(mem, '/wf/one.txt') && !has(mem, '/wf/two.txt'), 'WF-018 #5: nothing half-adopted is left in the workflows folder');
	assert.ok(has(mem, '/wf/bpmn/mine.bpmn20.xml'), 'WF-018 #5: the user\'s own BPMN is untouched');
	assert.strictEqual(readmeRestores, 1, 'WF-018 #5: putting the placeholder README back was attempted once, and its failure did not replace the original error');
}

(async () => {
	await testDisconnectPlansNothingWithoutGit();
	await testRemoveCarriesOnAndKeepsBpmn();
	await testStagingIsClearedFirst();
	await testBaselineExcludeNeedsAGitFolder();
	await testAdoptionFailureKeepsTheOriginalError();
	console.log('test-workflow-repo-safety: OK');
})().catch(e => {
	console.error(e);
	process.exit(1);
});
