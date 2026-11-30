#!/usr/bin/env node
'use strict';
/**
 * Regression area: Business Configuration (edit commands and reveal)
 *
 * Tier A: the tree "Add ..." / "Insert ..." commands that test-business-configuration.cjs does
 * not drive, run on an in-memory document, plus `revealInEditor`.
 *   BIZCFG-015  #1 addRelationType / addGroupingType / addGraphType / addHierarchyType / addInteractionType /
 *                  addSource append one skeleton to an existing array and create the array when the
 *                  document lacks it; every other byte of the document is kept.
 *               #2 insertSurvivorshipGroup (entity and relation type) and insertCleanseConfig add
 *                  the skeleton, refuse other node types, and refuse a second cleanseConfig.
 *               #3 insertAttribute from an attributes folder and from a nested attribute; an
 *                  unsupported node type is refused.
 *               #4 insertIntoArray refuses a missing array that is not creatable, a target that is
 *                  not an array, and a root that is not an object, with an error and no edit.
 *               #5 insertIntoArray into an empty array in tab- and 4-space-indented documents\n *                  yields valid JSON with the item inserted (invariants only, not exact whitespace).
 *   BIZCFG-016  revealInEditor does nothing without an AST or for an unknown path, and otherwise
 *               selects and reveals the node and clears the highlight after the timeout.
 */
const assert = require('assert');
const vscode = require('./lib/vscode-stub.cjs');

// --- vscode stub extensions (must exist before dist modules are imported) -------------------------

class WorkspaceEdit {
	constructor() {
		this.ops = [];
	}
	replace(uri, range, text) {
		this.ops.push({ kind: 'replace', uri, range, text });
	}
	insert(uri, position, text) {
		this.ops.push({ kind: 'insert', uri, range: new vscode.Range(position, position), text });
	}
	delete(uri, range) {
		this.ops.push({ kind: 'delete', uri, range, text: '' });
	}
}
class Selection extends vscode.Range {}
vscode.WorkspaceEdit = WorkspaceEdit;
vscode.Selection = Selection;
vscode.TextEditorRevealType = { Default: 0, InCenter: 2 };
const decorationTypes = [];
vscode.window.createTextEditorDecorationType = options => {
	const type = { options, dispose() {} };
	decorationTypes.push(type);
	return type;
};

/** In-memory documents keyed by fsPath; `applyEdit` mutates them like the editor would. */
const docs = new Map();
const appliedEdits = [];
const errors = [];
const infos = [];
const shown = [];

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
function offsetAt(text, pos) {
	let line = 0;
	let i = 0;
	while (line < pos.line) {
		const nl = text.indexOf('\n', i);
		if (nl < 0) return text.length;
		i = nl + 1;
		line++;
	}
	return i + pos.character;
}
function makeDoc(uri) {
	const key = uri.fsPath;
	return {
		uri,
		fileName: key,
		getText: () => docs.get(key),
		positionAt: o => positionAt(docs.get(key), o),
		offsetAt: p => offsetAt(docs.get(key), p),
	};
}
function setDoc(path, text) {
	docs.set(path, text);
	return vscode.Uri.file(path);
}

vscode.workspace.openTextDocument = async uri => makeDoc(uri);
vscode.workspace.applyEdit = async edit => {
	appliedEdits.push(edit);
	const byDoc = new Map();
	for (const op of edit.ops) {
		const key = op.uri.fsPath;
		if (!byDoc.has(key)) byDoc.set(key, []);
		const text = docs.get(key);
		byDoc.get(key).push({ start: offsetAt(text, op.range.start), end: offsetAt(text, op.range.end), text: op.text });
	}
	for (const [key, list] of byDoc) {
		let text = docs.get(key);
		for (const o of list.sort((a, b) => b.start - a.start)) text = text.slice(0, o.start) + o.text + text.slice(o.end);
		docs.set(key, text);
	}
	return true;
};
vscode.window.showTextDocument = async doc => {
	const editor = {
		document: doc,
		selection: undefined,
		revealed: [],
		decorations: [],
		revealRange(range, type) {
			this.revealed.push({ range, type });
		},
		setDecorations(type, ranges) {
			this.decorations.push({ type, ranges });
		},
	};
	shown.push(editor);
	return editor;
};
vscode.window.showInformationMessage = async m => {
	infos.push(m);
	return undefined;
};
vscode.window.showErrorMessage = async m => {
	errors.push(m);
	return undefined;
};

const { importDist } = require('./lib/import-dist.cjs');
const { parseDocument } = importDist('parser/configParser');
const edits = importDist('commands/editCommands');
const { revealInEditor } = importDist('commands/revealCommand');

const parsesStrict = (text, what) => {
	try {
		return JSON.parse(text);
	} catch (e) {
		assert.fail(`${what}: result is not valid JSON (${e.message})`);
	}
};
/** True when `after` is `before` with one contiguous block inserted and nothing else changed. */
function isPureInsertion(before, after) {
	if (after.length <= before.length) return false;
	let k = 0;
	while (k < before.length && before[k] === after[k]) k++;
	return after.slice(0, k) + after.slice(k + after.length - before.length) === before;
}
function reset() {
	appliedEdits.length = 0;
	errors.length = 0;
	infos.length = 0;
	shown.length = 0;
}

// --- BIZCFG-015 ---------------------------------------------------------------------------------

async function testAddRootCommands() {
	const cases = [
		['relationTypes', 'RelationType', edits.addRelationType, e => assert.ok('startObject' in e && 'endObject' in e, 'BIZCFG-015 #1: relation skeleton has both objects')],
		['groupingTypes', 'GroupingType', edits.addGroupingType, e => assert.ok('members' in e, 'BIZCFG-015 #1: grouping skeleton has members')],
		['graphTypes', 'GraphType', edits.addGraphType, e => assert.ok('relationshipTypeURIs' in e, 'BIZCFG-015 #1: graph skeleton has relationshipTypeURIs')],
		['hierarchyTypes', 'HierarchyType', edits.addHierarchyType, e => assert.ok('allowedEntityTypes' in e, 'BIZCFG-015 #1: hierarchy skeleton has allowedEntityTypes')],
		['interactionTypes', 'InteractionType', edits.addInteractionType, e => assert.ok('attributes' in e, 'BIZCFG-015 #1: interaction skeleton has attributes')],
		['sources', 'Source', edits.addSource, e => assert.strictEqual(e.abbreviation, e.label, 'BIZCFG-015 #1: source abbreviation defaults to the label')],
	];
	for (const [key, prefix, run, extra] of cases) {
		// Appending to an array that already holds one element (and a label that bumps the counter).
		{
			const text = `{\n  "uri": "configuration",\n  "${key}": [\n    {\n      "uri": "configuration/${key}/${prefix}1",\n      "label": "${prefix}1"\n    }\n  ]\n}\n`;
			const path = `/ws/${key}-append.reltio.json`;
			reset();
			const uri = setDoc(path, text);
			assert.strictEqual(await run(uri, parseDocument(text).ast), true, `BIZCFG-015 #1: ${key} append returns true`);
			const out = docs.get(path);
			const parsed = parsesStrict(out, `BIZCFG-015 #1: ${key} append`);
			assert.strictEqual(parsed[key].length, 2, `BIZCFG-015 #1: ${key} append adds exactly one element`);
			assert.strictEqual(parsed[key][1].label, `${prefix}2`, `BIZCFG-015 #1: ${key} new label continues the numbering`);
			assert.strictEqual(parsed[key][1].uri, `configuration/${key}/${prefix}2`, `BIZCFG-015 #1: ${key} new uri is under configuration/${key}/`);
			assert.deepStrictEqual(parsed[key][0], { uri: `configuration/${key}/${prefix}1`, label: `${prefix}1` }, `BIZCFG-015 #1: ${key} existing element is untouched`);
			assert.ok(isPureInsertion(text, out), `BIZCFG-015 #1: ${key} append is a pure insertion`);
			extra(parsed[key][1]);
			assert.strictEqual(shown.length, 1, `BIZCFG-015 #1: ${key} the new element is revealed once`);
			assert.deepStrictEqual(errors, [], `BIZCFG-015 #1: ${key} append shows no error`);
		}
		// Creating the array when the document does not declare it.
		{
			const text = '{\n  "uri": "configuration",\n  "entityTypes": []\n}\n';
			const path = `/ws/${key}-create.reltio.json`;
			reset();
			const uri = setDoc(path, text);
			assert.strictEqual(await run(uri, parseDocument(text).ast), true, `BIZCFG-015 #1: ${key} create returns true`);
			const out = docs.get(path);
			const parsed = parsesStrict(out, `BIZCFG-015 #1: ${key} create`);
			assert.ok(Array.isArray(parsed[key]) && parsed[key].length === 1, `BIZCFG-015 #1: ${key} is created with one element`);
			assert.strictEqual(parsed[key][0].label, `${prefix}1`, `BIZCFG-015 #1: ${key} created element is ${prefix}1`);
			assert.deepStrictEqual(parsed.entityTypes, [], `BIZCFG-015 #1: ${key} create leaves the other arrays alone`);
			assert.strictEqual(parsed.uri, 'configuration', `BIZCFG-015 #1: ${key} create leaves other properties alone`);
			assert.ok(isPureInsertion(text, out), `BIZCFG-015 #1: ${key} create is a pure insertion`);
		}
	}
}

async function testInsertGroupsAndCleanse() {
	const text = JSON.stringify({
		uri: 'configuration',
		entityTypes: [
			{ uri: 'configuration/entityTypes/Org', label: 'Org' },
			{
				uri: 'configuration/entityTypes/Person',
				label: 'Person',
				survivorshipGroups: [{ uri: 'configuration/entityTypes/Person/survivorshipGroups/SurvivorshipGroup3', label: 'SurvivorshipGroup3' }],
				cleanseConfig: { uri: 'configuration/entityTypes/Person/cleanseConfig', mappings: [] },
			},
		],
		relationTypes: [{ uri: 'configuration/relationTypes/Knows', label: 'Knows' }],
	}, null, 2) + '\n';
	const path = '/ws/groups.reltio.json';
	const org = { nodeLabel: 'Org', nodeType: 'entityType', jsonPath: ['entityTypes', 0] };
	const person = { nodeLabel: 'Person', nodeType: 'entityType', jsonPath: ['entityTypes', 1] };
	const knows = { nodeLabel: 'Knows', nodeType: 'relationType', jsonPath: ['relationTypes', 0] };
	const attrFolder = { nodeLabel: 'Attributes', nodeType: 'attributesFolder', jsonPath: ['entityTypes', 0, 'attributes'] };

	// Survivorship group: entity type (missing array) and relation type, numbering continues.
	reset();
	let uri = setDoc(path, text);
	assert.strictEqual(await edits.insertSurvivorshipGroup(org, uri, parseDocument(text).ast), true, 'BIZCFG-015 #2: survivorship group on an entity type returns true');
	let parsed = parsesStrict(docs.get(path), 'BIZCFG-015 #2: survivorship on entity');
	assert.deepStrictEqual(parsed.entityTypes[0].survivorshipGroups.map(g => g.uri), ['configuration/entityTypes/Org/survivorshipGroups/SurvivorshipGroup1'], 'BIZCFG-015 #2: first group uri is under the entity type');
	assert.ok(isPureInsertion(text, docs.get(path)), 'BIZCFG-015 #2: survivorship insert is a pure insertion');

	uri = setDoc(path, text);
	assert.strictEqual(await edits.insertSurvivorshipGroup(person, uri, parseDocument(text).ast), true, 'BIZCFG-015 #2: survivorship group appends to an existing array');
	parsed = parsesStrict(docs.get(path), 'BIZCFG-015 #2: survivorship append');
	assert.deepStrictEqual(parsed.entityTypes[1].survivorshipGroups.map(g => g.label), ['SurvivorshipGroup3', 'SurvivorshipGroup4'], 'BIZCFG-015 #2: numbering continues after the highest existing group');

	uri = setDoc(path, text);
	assert.strictEqual(await edits.insertSurvivorshipGroup(knows, uri, parseDocument(text).ast), true, 'BIZCFG-015 #2: survivorship group on a relation type returns true');
	parsed = parsesStrict(docs.get(path), 'BIZCFG-015 #2: survivorship on relation');
	assert.strictEqual(parsed.relationTypes[0].survivorshipGroups[0].uri, 'configuration/relationTypes/Knows/survivorshipGroups/SurvivorshipGroup1', 'BIZCFG-015 #2: relation group uri is under the relation type');

	// Cleanse config: added once, refused the second time, refused for other node types.
	reset();
	uri = setDoc(path, text);
	assert.strictEqual(await edits.insertCleanseConfig(org, uri, parseDocument(text).ast), true, 'BIZCFG-015 #2: cleanse config on an entity type without one returns true');
	parsed = parsesStrict(docs.get(path), 'BIZCFG-015 #2: cleanse config');
	assert.deepStrictEqual(parsed.entityTypes[0].cleanseConfig, { uri: 'configuration/entityTypes/Org/cleanseConfig', mappings: [] }, 'BIZCFG-015 #2: cleanse config skeleton');
	assert.ok(isPureInsertion(text, docs.get(path)), 'BIZCFG-015 #2: cleanse config insert is a pure insertion');

	reset();
	uri = setDoc(path, text);
	assert.strictEqual(await edits.insertCleanseConfig(person, uri, parseDocument(text).ast), false, 'BIZCFG-015 #2: a second cleanse config is refused');
	assert.deepStrictEqual(infos, ['This entity type already has a cleanse config.'], 'BIZCFG-015 #2: the user is told why');
	assert.strictEqual(appliedEdits.length, 0, 'BIZCFG-015 #2: the refused cleanse config applies no edit');
	assert.strictEqual(docs.get(path), text, 'BIZCFG-015 #2: the refused cleanse config leaves the document unchanged');

	for (const [name, run] of [
		['insertCleanseConfig on a relation type', () => edits.insertCleanseConfig(knows, uri, parseDocument(text).ast)],
		['insertMatchGroup on a relation type', () => edits.insertMatchGroup(knows, uri, parseDocument(text).ast)],
		['insertSurvivorshipGroup on an attributes folder', () => edits.insertSurvivorshipGroup(attrFolder, uri, parseDocument(text).ast)],
		['insertAttribute on a folder that is not attributes', () => edits.insertAttribute({ nodeLabel: 'x', nodeType: 'matchGroupsFolder', jsonPath: ['entityTypes', 0, 'matchGroups'] }, uri, parseDocument(text).ast, 'String')],
	]) {
		reset();
		assert.strictEqual(await run(), false, `BIZCFG-015 #2: ${name} is refused`);
		assert.strictEqual(appliedEdits.length, 0, `BIZCFG-015 #2: ${name} applies no edit`);
	}
}

async function testInsertAttributeKinds() {
	const text = JSON.stringify({
		uri: 'configuration',
		entityTypes: [{
			uri: 'configuration/entityTypes/Org',
			label: 'Org',
			attributes: [
				{
					uri: 'configuration/entityTypes/Org/attributes/Address',
					label: 'Address',
					type: 'Nested',
					attributes: [],
				},
			],
		}],
	}, null, 2) + '\n';
	const path = '/ws/attrs.reltio.json';

	// From the attributes folder: appended after the existing attribute.
	reset();
	let uri = setDoc(path, text);
	const folder = { nodeLabel: 'Attributes', nodeType: 'attributesFolder', jsonPath: ['entityTypes', 0, 'attributes'] };
	assert.strictEqual(await edits.insertAttribute(folder, uri, parseDocument(text).ast, 'String'), true, 'BIZCFG-015 #3: attribute from the attributes folder returns true');
	let parsed = parsesStrict(docs.get(path), 'BIZCFG-015 #3: folder insert');
	assert.deepStrictEqual(parsed.entityTypes[0].attributes.map(a => [a.label, a.type]), [['Address', 'Nested'], ['Attribute1', 'String']], 'BIZCFG-015 #3: the new String attribute follows the existing one');
	assert.strictEqual(parsed.entityTypes[0].attributes[1].uri, 'configuration/entityTypes/Org/attributes/Attribute1', 'BIZCFG-015 #3: attribute uri is under the entity type');
	assert.ok(isPureInsertion(text, docs.get(path)), 'BIZCFG-015 #3: folder insert is a pure insertion');

	// From a nested attribute: goes into its own attributes array, uri under the nested attribute.
	uri = setDoc(path, text);
	const nested = { nodeLabel: 'Address', nodeType: 'nestedAttribute', jsonPath: ['entityTypes', 0, 'attributes', 0] };
	assert.strictEqual(await edits.insertAttribute(nested, uri, parseDocument(text).ast, 'Reference'), true, 'BIZCFG-015 #3: attribute under a nested attribute returns true');
	parsed = parsesStrict(docs.get(path), 'BIZCFG-015 #3: nested insert');
	const child = parsed.entityTypes[0].attributes[0].attributes;
	assert.strictEqual(child.length, 1, 'BIZCFG-015 #3: the nested attribute gets one child');
	assert.strictEqual(child[0].type, 'Reference', 'BIZCFG-015 #3: the child is a Reference attribute');
	assert.strictEqual(child[0].uri, 'configuration/entityTypes/Org/attributes/Address/attributes/Attribute1', 'BIZCFG-015 #3: child uri is under the nested attribute');
	assert.strictEqual(parsed.entityTypes[0].attributes.length, 1, 'BIZCFG-015 #3: the entity type attribute list is unchanged');
}

async function testInsertIntoArrayGuards() {
	const root = new Set(['entityTypes']);

	// Missing array that is not creatable: refused with a message.
	{
		const text = '{\n  "uri": "configuration"\n}\n';
		reset();
		const uri = setDoc('/ws/g1.reltio.json', text);
		assert.strictEqual(await edits.insertIntoArray(uri, parseDocument(text).ast, ['notAllowed'], '{}', root), false, 'BIZCFG-015 #4: a non-creatable missing array is refused');
		assert.strictEqual(errors.length, 1, 'BIZCFG-015 #4: one error is shown');
		assert.match(errors[0], /Cannot find insertion point/, 'BIZCFG-015 #4: the error says the insertion point is missing');
		assert.strictEqual(docs.get('/ws/g1.reltio.json'), text, 'BIZCFG-015 #4: the document is unchanged');
	}
	// Key declared but not an array: must not create a duplicate key.
	{
		const text = '{\n  "entityTypes": {"a": 1}\n}\n';
		reset();
		const uri = setDoc('/ws/g2.reltio.json', text);
		assert.strictEqual(await edits.insertIntoArray(uri, parseDocument(text).ast, ['entityTypes'], '{}', root), false, 'BIZCFG-015 #4: a target that is not an array is refused');
		assert.strictEqual(appliedEdits.length, 0, 'BIZCFG-015 #4: no second "entityTypes" key is written');
		assert.strictEqual(errors.length, 1, 'BIZCFG-015 #4: the user is told');
	}
	// Root is an array: nothing to attach a property to.
	{
		const text = '[]';
		reset();
		const uri = setDoc('/ws/g3.reltio.json', text);
		assert.strictEqual(await edits.insertIntoArray(uri, parseDocument(text).ast, ['entityTypes'], '{}', root), false, 'BIZCFG-015 #4: a root that is not an object is refused');
		assert.deepStrictEqual(errors, ['JSON root must be an object.'], 'BIZCFG-015 #4: the error says the root must be an object');
		assert.strictEqual(docs.get('/ws/g3.reltio.json'), text, 'BIZCFG-015 #4: the document is unchanged');
	}
	// Parent for an optional array is missing.
	{
		const text = '{\n  "entityTypes": []\n}\n';
		reset();
		const uri = setDoc('/ws/g4.reltio.json', text);
		const ghost = { nodeLabel: 'Ghost', nodeType: 'entityType', jsonPath: ['entityTypes', 5] };
		assert.strictEqual(await edits.insertSurvivorshipGroup(ghost, uri, parseDocument(text).ast), false, 'BIZCFG-015 #4: an item whose entity type is gone is refused');
		assert.strictEqual(appliedEdits.length, 0, 'BIZCFG-015 #4: no edit for a missing entity type');
	}
}

async function testEmptyArrayIndentation() {
	for (const [name, indent] of [['tab', '\t'], ['four spaces', '    ']]) {
		const text = `{\n${indent}"entityTypes": []\n}\n`;
		const path = `/ws/indent-${name.replace(' ', '-')}.reltio.json`;
		reset();
		const uri = setDoc(path, text);
		assert.strictEqual(await edits.addEntityType(uri, parseDocument(text).ast), true, `BIZCFG-015 #5: ${name}: addEntityType into an empty array returns true`);
		const out = docs.get(path);
		const parsed = parsesStrict(out, `BIZCFG-015 #5: ${name}`);
		assert.strictEqual(parsed.entityTypes.length, 1, `BIZCFG-015 #5: ${name}: one entity type added`);
		const lines = out.split('\n');
		const uriLine = lines.find(l => l.includes('"uri": "configuration/entityTypes/EntityType1"'));
		// Only the invariant is asserted: the body sits deeper than the array's own indent (the exact
		// whitespace mix for tab-indented files is not pinned).
		assert.ok(uriLine && uriLine.startsWith(indent) && uriLine.length - uriLine.trimStart().length > indent.length, `BIZCFG-015 #5: ${name}: the element body is indented deeper than the array`);
		assert.strictEqual(lines[lines.length - 3], `${indent}]`, `BIZCFG-015 #5: ${name}: the closing bracket keeps its original indent`);
	}
}

// --- BIZCFG-016 ---------------------------------------------------------------------------------

async function testRevealInEditor() {
	const text = '{\n  "entityTypes": [\n    {"uri": "configuration/entityTypes/A", "label": "A"}\n  ]\n}\n';
	const path = '/ws/reveal.reltio.json';
	const uri = setDoc(path, text);
	const ast = parseDocument(text).ast;
	const opened = [];
	const originalOpen = vscode.workspace.openTextDocument;
	vscode.workspace.openTextDocument = async u => {
		opened.push(u);
		return originalOpen(u);
	};

	// 1. No AST: nothing is opened.
	reset();
	await revealInEditor({ jsonPath: ['entityTypes', 0] }, undefined, uri);
	assert.strictEqual(opened.length, 0, 'BIZCFG-016 #1: no AST: no document is opened');
	assert.strictEqual(shown.length, 0, 'BIZCFG-016 #1: no AST: no editor is shown');

	// 2. Unknown path: nothing is opened.
	await revealInEditor({ jsonPath: ['entityTypes', 9] }, ast, uri);
	assert.strictEqual(opened.length, 0, 'BIZCFG-016 #1: unknown path: no document is opened');
	assert.strictEqual(shown.length, 0, 'BIZCFG-016 #1: unknown path: no editor is shown');

	// 3. Known path: selection collapsed at the start, node range revealed and highlighted, then cleared.
	const timers = [];
	const originalSetTimeout = global.setTimeout;
	global.setTimeout = (fn, ms) => {
		timers.push({ fn, ms });
		return 0;
	};
	try {
		await revealInEditor({ jsonPath: ['entityTypes', 0] }, ast, uri);
	} finally {
		global.setTimeout = originalSetTimeout;
	}
	assert.strictEqual(opened.length, 1, 'BIZCFG-016 #2: the document is opened once');
	assert.strictEqual(shown.length, 1, 'BIZCFG-016 #2: the editor is shown once');
	const editor = shown[0];
	const nodeStart = text.indexOf('{"uri"');
	const nodeEnd = text.indexOf('}', nodeStart) + 1;
	assert.strictEqual(editor.revealed.length, 1, 'BIZCFG-016 #2: the range is revealed once');
	assert.strictEqual(editor.revealed[0].type, vscode.TextEditorRevealType.InCenter, 'BIZCFG-016 #2: the node is revealed in the centre');
	const r = editor.revealed[0].range;
	assert.strictEqual(offsetAt(text, r.start), nodeStart, 'BIZCFG-016 #2: the revealed range starts at the node');
	assert.strictEqual(offsetAt(text, r.end), nodeEnd, 'BIZCFG-016 #2: the revealed range ends at the node');
	assert.deepStrictEqual(editor.selection.start, r.start, 'BIZCFG-016 #2: the cursor is placed at the node start');
	assert.deepStrictEqual(editor.selection.end, r.start, 'BIZCFG-016 #2: the selection is collapsed');
	assert.strictEqual(editor.decorations.length, 1, 'BIZCFG-016 #2: the node is highlighted');
	assert.deepStrictEqual(editor.decorations[0].ranges, [r], 'BIZCFG-016 #2: the highlight covers the node range');
	assert.strictEqual(timers.length, 1, 'BIZCFG-016 #2: one timer clears the highlight');
	assert.strictEqual(timers[0].ms, 1500, 'BIZCFG-016 #2: the highlight lasts 1.5 seconds');
	timers[0].fn();
	assert.strictEqual(editor.decorations.length, 2, 'BIZCFG-016 #2: the timer clears the highlight');
	assert.deepStrictEqual(editor.decorations[1].ranges, [], 'BIZCFG-016 #2: the cleared highlight has no ranges');
	assert.strictEqual(editor.decorations[1].type, editor.decorations[0].type, 'BIZCFG-016 #2: the same decoration type is cleared');
	vscode.workspace.openTextDocument = originalOpen;
}

(async () => {
	await testAddRootCommands();
	await testInsertGroupsAndCleanse();
	await testInsertAttributeKinds();
	await testInsertIntoArrayGuards();
	await testEmptyArrayIndentation();
	await testRevealInEditor();
	console.log('test-business-config-edit-gaps: OK');
})().catch(e => {
	console.error(e);
	process.exit(1);
});
