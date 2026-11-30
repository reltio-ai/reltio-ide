#!/usr/bin/env node
'use strict';
/**
 * Regression area: Business Configuration (editor navigation)
 *
 * Tier A: the language providers a configuration author uses while typing and navigating, driven
 * with a fake text document and a real `UriIndex` built from the same text.
 *   BIZCFG-014  #1 URI autosuggest: only offered for `.reltio.json` / `L3.json` json documents, only
 *                  inside a string value, and not before an index exists.
 *               #2 Suggestions follow the property (entity type URIs for `referencedEntityTypeURI`,
 *                  attributes of the sibling entity type for `referencedAttributeURIs`), narrow as
 *                  the author types, list values already used in the file first, list each value
 *                  once, replace only the text between the quotes, and stop at 400 items.
 *               #3 Go to definition from a reference, and nothing for unknown or non-URI strings.
 *               #4 Find references from a definition or from a reference, with and without the
 *                  declaration.
 *               #5 Document links: one per reference, covering the text between the quotes.
 *               #6 Each completion scope keeps only the definition URIs of its kind.
 */
const assert = require('assert');
const vscode = require('./lib/vscode-stub.cjs');

// --- vscode stub extensions (must exist before dist modules are imported) -------------------------

class Location {
	constructor(uri, range) {
		this.uri = uri;
		this.range = range;
	}
}
class CompletionItem {
	constructor(label, kind) {
		this.label = label;
		this.kind = kind;
	}
}
class DocumentLink {
	constructor(range, target) {
		this.range = range;
		this.target = target;
	}
}
vscode.Location = Location;
vscode.CompletionItem = CompletionItem;
vscode.CompletionItemKind = { Reference: 17 };
vscode.DocumentLink = DocumentLink;

const { importDist } = require('./lib/import-dist.cjs');
const { parseDocument } = importDist('parser/configParser');
const { UriIndex } = importDist('navigation/uriIndex');
const { ReltioUriCompletionProvider } = importDist('navigation/uriCompletionProvider');
const { ReltioReferenceProvider } = importDist('navigation/referenceProvider');
const { ReltioDefinitionProvider } = importDist('navigation/definitionProvider');
const { ReltioDocumentLinkProvider } = importDist('navigation/documentLinkProvider');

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
		i = text.indexOf('\n', i) + 1;
		line++;
	}
	return i + pos.character;
}
/** A document whose text is `textWithCaret` minus its single `|`; returns the caret offset too. */
function docWithCaret(textWithCaret, fileName = '/ws/model.reltio.json', languageId = 'json') {
	const caret = textWithCaret.indexOf('|');
	assert.ok(caret >= 0 && textWithCaret.indexOf('|', caret + 1) < 0, 'test fixture has exactly one caret');
	const text = textWithCaret.slice(0, caret) + textWithCaret.slice(caret + 1);
	const doc = {
		uri: vscode.Uri.file(fileName),
		fileName,
		languageId,
		getText: () => text,
		positionAt: o => positionAt(text, o),
		offsetAt: p => offsetAt(text, p),
	};
	return { doc, text, caret, position: positionAt(text, caret) };
}
function indexFor(text) {
	const { model, ast } = parseDocument(text);
	const index = new UriIndex();
	index.build(model, ast);
	return index;
}
const token = {};
const completionContext = {};

const ORG = 'configuration/entityTypes/Org';
const PERSON = 'configuration/entityTypes/Person';

/** `{{caret}}` marks where the author's cursor is; everything else is a small realistic model. */
function modelText(caretSlot) {
	return `{
  "uri": "configuration",
  "entityTypes": [
    {
      "uri": "${PERSON}",
      "label": "Person",
      "attributes": [
        { "uri": "${PERSON}/attributes/Name", "label": "Name", "type": "String" },
        {
          "uri": "${PERSON}/attributes/Employer",
          "label": "Employer",
          "type": "Reference",
          "referencedEntityTypeURI": "${caretSlot.entity ?? ORG}",
          "referencedAttributeURIs": ["${caretSlot.attr ?? `${ORG}/attributes/Title`}"]
        },
        {
          "uri": "${PERSON}/attributes/Manager",
          "label": "Manager",
          "type": "Reference",
          "referencedEntityTypeURI": "${ORG}"
        }
      ]
    },
    {
      "uri": "${ORG}",
      "label": "Org",
      "attributes": [ { "uri": "${ORG}/attributes/Title", "label": "Title", "type": "String" } ]
    }
  ],
  "relationTypes": [
    {
      "uri": "configuration/relationTypes/WorksAt",
      "label": "WorksAt",
      "startObject": { "objectTypeURI": "${PERSON}" },
      "endObject": { "objectTypeURI": "${ORG}" }
    }
  ],
  "sources": [ { "uri": "configuration/sources/CRM", "label": "CRM" } ]
}
`;
}

function labels(items) {
	return (items ?? []).map(i => i.label);
}

// --- BIZCFG-014 #1, #2: autosuggest -------------------------------------------------------------

function testCompletionGuards() {
	const provider = new ReltioUriCompletionProvider();
	const base = docWithCaret(modelText({ entity: 'configuration/entityTypes/|' }));
	const run = (p, d) => p.provideCompletionItems(d.doc, d.position, token, completionContext);

	// 1. No index yet.
	assert.strictEqual(run(provider, base), undefined, 'BIZCFG-014 #1: no suggestions before an index exists');
	provider.setIndex(indexFor(base.text));
	assert.ok(run(provider, base)?.length > 0, 'BIZCFG-014 #1: suggestions appear once the index is set');

	// 2. Document kind: language and file name.
	const wrongLanguage = docWithCaret(modelText({ entity: 'configuration/entityTypes/|' }), '/ws/model.reltio.json', 'plaintext');
	assert.strictEqual(run(provider, wrongLanguage), undefined, 'BIZCFG-014 #1: not a json document: no suggestions');
	const otherFile = docWithCaret(modelText({ entity: 'configuration/entityTypes/|' }), '/ws/package.json');
	assert.strictEqual(run(provider, otherFile), undefined, 'BIZCFG-014 #1: an arbitrary .json file gets no suggestions');
	for (const name of ['/ws/L3.json', 'C:\\ws\\tenants\\L3.json', '/ws/a.reltio.json']) {
		const d = docWithCaret(modelText({ entity: 'configuration/entityTypes/|' }), name);
		assert.ok(run(provider, d)?.length > 0, `BIZCFG-014 #1: ${name} gets suggestions`);
	}
	const notL3 = docWithCaret(modelText({ entity: 'configuration/entityTypes/|' }), '/ws/NotL3.json');
	assert.strictEqual(run(provider, notL3), undefined, 'BIZCFG-014 #1: only a file named exactly L3.json qualifies');

	// 3. Caret outside any string value.
	const outside = docWithCaret(`{\n  "uri": "configuration",\n  |\n  "entityTypes": []\n}\n`);
	assert.strictEqual(run(provider, outside), undefined, 'BIZCFG-014 #1: caret between properties: no suggestions');
	const unparsable = docWithCaret('|');
	assert.strictEqual(run(provider, unparsable), undefined, 'BIZCFG-014 #1: an empty document: no suggestions');
}

function testCompletionContent() {
	const provider = new ReltioUriCompletionProvider();
	// The half-typed value itself can come back as a same-property suggestion; whether it should is
	// not asserted either way, so it is left out of every comparison below.
	const run = d => {
		const typed = d.text.slice(d.text.lastIndexOf('"', d.caret - 1) + 1, d.caret);
		const all = provider.provideCompletionItems(d.doc, d.position, token, completionContext);
		const rest = (all ?? []).filter(i => i.label !== typed);
		return rest.length > 0 ? rest : undefined;
	};

	// 1. referencedEntityTypeURI: entity type URIs only, nothing else from the model.
	let d = docWithCaret(modelText({ entity: 'configuration/entityTypes/|' }));
	provider.setIndex(indexFor(d.text));
	let items = run(d);
	// Org is already used under this property (Manager), Person is only defined: used values first.
	assert.deepStrictEqual(labels(items), [ORG, PERSON], 'BIZCFG-014 #2: entity type property offers exactly the entity types, used ones first');
	assert.ok(items.every(i => i.kind === vscode.CompletionItemKind.Reference), 'BIZCFG-014 #2: items are reference completions');
	assert.strictEqual(new Set(labels(items)).size, items.length, 'BIZCFG-014 #2: each value is listed once');
	assert.ok(!labels(items).some(l => l.includes('/attributes/') || l.includes('relationTypes') || l.includes('sources')), 'BIZCFG-014 #2: attributes, relation types and sources are not offered');

	// Values already used under the same property come first and are described as such.
	assert.strictEqual(items[0].detail, 'Used elsewhere in this file (same property)', 'BIZCFG-014 #2: a value used in this file is labelled as such');
	assert.strictEqual(items[0].sortText, `0-${ORG}`, 'BIZCFG-014 #2: used values sort first');
	assert.strictEqual(items[1].detail, 'Definition URI in this configuration', 'BIZCFG-014 #2: an unused definition is labelled as a definition');
	assert.strictEqual(items[1].sortText, `1-${PERSON}`, 'BIZCFG-014 #2: definitions sort after used values');

	// The replacement range is exactly the text between the quotes.
	const start = d.text.indexOf('"configuration/entityTypes/"') + 1;
	const end = start + 'configuration/entityTypes/'.length;
	for (const item of items) {
		assert.strictEqual(offsetAt(d.text, item.range.start), start, 'BIZCFG-014 #2: the range starts after the opening quote');
		assert.strictEqual(offsetAt(d.text, item.range.end), end, 'BIZCFG-014 #2: the range ends before the closing quote');
	}

	// 2. Typing narrows the list; no match gives nothing.
	d = docWithCaret(modelText({ entity: 'configuration/entityTypes/P|' }));
	provider.setIndex(indexFor(d.text));
	assert.deepStrictEqual(labels(run(d)), [PERSON], 'BIZCFG-014 #2: a typed prefix narrows to matching values');
	d = docWithCaret(modelText({ entity: 'configuration/entityTypes/zzz|' }));
	provider.setIndex(indexFor(d.text));
	assert.strictEqual(run(d), undefined, 'BIZCFG-014 #2: a prefix that matches nothing offers nothing');

	// The prefix is what is left of the caret: text after it does not hide matches.
	d = docWithCaret(modelText({ entity: 'configuration/entityTypes/P|erson' }));
	provider.setIndex(indexFor(d.text));
	assert.deepStrictEqual(labels(run(d)), [PERSON], 'BIZCFG-014 #2: only the text before the caret is used as the prefix');

	// 3. referencedAttributeURIs: attributes of the sibling referencedEntityTypeURI only.
	d = docWithCaret(modelText({ attr: 'configuration/|' }));
	provider.setIndex(indexFor(d.text));
	assert.deepStrictEqual(labels(run(d)), [`${ORG}/attributes/Title`], 'BIZCFG-014 #2: attribute suggestions are limited to the referenced entity type');
	d = docWithCaret(modelText({ entity: PERSON, attr: 'configuration/|' }));
	provider.setIndex(indexFor(d.text));
	const personAttrs = labels(run(d));
	for (const own of ['Employer', 'Manager', 'Name']) {
		assert.ok(personAttrs.includes(`${PERSON}/attributes/${own}`), `BIZCFG-014 #2: the sibling entity type offers its own attribute ${own}`);
	}
	assert.ok(personAttrs.every(u => u.startsWith(`${PERSON}/attributes/`)), 'BIZCFG-014 #2: the sibling entity type decides which attributes are offered (nothing from other entity types)');

	// 4. A property with no model scope still offers values already used under that property.
	d = docWithCaret(modelText({}).replace('"label": "Org"', '"label": "Per|"'));
	provider.setIndex(indexFor(d.text));
	assert.deepStrictEqual(labels(run(d)), ['Person'], 'BIZCFG-014 #2: an unscoped property offers same-property values from the file');
}

function testCompletionCap() {
	const provider = new ReltioUriCompletionProvider();
	const many = Array.from({ length: 500 }, (_, i) => `configuration/entityTypes/T${String(i).padStart(3, '0')}`);
	provider.setIndex({ getAllDefinitionUris: () => many });
	const d = docWithCaret(modelText({ entity: 'configuration/entityTypes/|' }));
	const items = provider.provideCompletionItems(d.doc, d.position, token, completionContext);
	assert.strictEqual(items.length, 400, 'BIZCFG-014 #2: the list stops at 400 items');
	const modelItems = items.filter(i => i.detail === 'Definition URI in this configuration').map(i => i.label);
	assert.deepStrictEqual(modelItems, many.slice(0, modelItems.length), 'BIZCFG-014 #2: definitions come back in sorted order, so the cap drops the tail');
	const sameCount = items.filter(i => i.detail !== 'Definition URI in this configuration').length;
	assert.strictEqual(modelItems.length + sameCount, 400, 'BIZCFG-014 #2: the cap is filled, same-file values included');
}

// --- BIZCFG-014 #3: go to definition --------------------------------------------------------------

function testDefinitionProvider() {
	const provider = new ReltioDefinitionProvider();
	const text = modelText({});
	const refAt = d => provider.provideDefinition(d.doc, d.position, token);

	let d = docWithCaret(text.replace(`"referencedEntityTypeURI": "${ORG}"`, `"referencedEntityTypeURI": "configuration/entityTypes/O|rg"`));
	assert.strictEqual(refAt(d), undefined, 'BIZCFG-014 #3: no definition before an index exists');
	provider.setIndex(indexFor(d.text));

	const location = refAt(d);
	assert.ok(location, 'BIZCFG-014 #3: a reference resolves to its definition');
	const defOffset = d.text.indexOf(`"uri": "${ORG}"`) + '"uri": '.length + 1;
	assert.strictEqual(offsetAt(d.text, location.range), defOffset, 'BIZCFG-014 #3: the target is inside the definition string of the entity type');
	assert.strictEqual(location.uri, d.doc.uri, 'BIZCFG-014 #3: the target is in the same document');

	d = docWithCaret(text.replace('"label": "Org"', '"label": "O|rg"'));
	provider.setIndex(indexFor(d.text));
	assert.strictEqual(refAt(d), undefined, 'BIZCFG-014 #3: a string that is not a configuration URI has no definition');

	d = docWithCaret(text.replace(`"referencedEntityTypeURI": "${ORG}"`, `"referencedEntityTypeURI": "configuration/entityTypes/Mi|ssing"`));
	provider.setIndex(indexFor(d.text));
	assert.strictEqual(refAt(d), undefined, 'BIZCFG-014 #3: an unresolved URI has no definition');

	d = docWithCaret(text.replace('"entityTypes": [', '"entityTypes": [ |'));
	provider.setIndex(indexFor(d.text));
	assert.strictEqual(refAt(d), undefined, 'BIZCFG-014 #3: a caret outside any string has no definition');
}

// --- BIZCFG-014 #4: find references ---------------------------------------------------------------

function testReferenceProvider() {
	const provider = new ReltioReferenceProvider();
	const text = modelText({});
	const find = (d, includeDeclaration) => provider.provideReferences(d.doc, d.position, { includeDeclaration }, token);
	const offsetsOf = (t, needle) => {
		const out = [];
		for (let i = t.indexOf(needle); i >= 0; i = t.indexOf(needle, i + 1)) out.push(i);
		return out;
	};

	// Caret on the Org definition.
	let d = docWithCaret(text.replace(`"uri": "${ORG}",`, `"uri": "configuration/entityTypes/O|rg",`));
	assert.deepStrictEqual(find(d, true), [], 'BIZCFG-014 #4: no references before an index exists');
	provider.setIndex(indexFor(d.text));

	// All string occurrences of the URI (as a whole value), +1 to land inside the quotes.
	const whole = offsetsOf(d.text, `"${ORG}"`).map(o => o + 1);
	const definitionOffset = d.text.indexOf(`"uri": "${ORG}"`) + '"uri": '.length + 1;
	const expectedRefs = whole.filter(o => o !== definitionOffset);
	assert.ok(expectedRefs.length >= 3, 'BIZCFG-014 #4: the fixture references Org from an attribute and two relation endpoints');

	let locations = find(d, true);
	assert.deepStrictEqual(locations.map(l => offsetAt(d.text, l.range)).sort((a, b) => a - b), whole.slice().sort((a, b) => a - b), 'BIZCFG-014 #4: with the declaration: definition plus every reference');
	assert.strictEqual(locations[0].range.line, positionAt(d.text, definitionOffset).line, 'BIZCFG-014 #4: the declaration comes first');
	locations = find(d, false);
	assert.deepStrictEqual(locations.map(l => offsetAt(d.text, l.range)).sort((a, b) => a - b), expectedRefs.sort((a, b) => a - b), 'BIZCFG-014 #4: without the declaration: references only');
	assert.ok(locations.every(l => l.uri === d.doc.uri), 'BIZCFG-014 #4: every location is in the document');

	// Caret on a reference gives the same answer as the definition.
	const fromRef = docWithCaret(text.replace(`"objectTypeURI": "${ORG}"`, `"objectTypeURI": "configuration/entityTypes/O|rg"`));
	provider.setIndex(indexFor(fromRef.text));
	assert.deepStrictEqual(
		find(fromRef, true).map(l => offsetAt(fromRef.text, l.range)).sort((a, b) => a - b),
		offsetsOf(fromRef.text, `"${ORG}"`).map(o => o + 1).sort((a, b) => a - b),
		'BIZCFG-014 #4: find references from a reference lists the same places',
	);

	// Not a URI, or no occurrences, or outside a string.
	d = docWithCaret(text.replace('"label": "Org"', '"label": "O|rg"'));
	provider.setIndex(indexFor(d.text));
	assert.deepStrictEqual(find(d, true), [], 'BIZCFG-014 #4: a plain label has no references');
	d = docWithCaret(text.replace('"sources": [', '"sources": [ |'));
	provider.setIndex(indexFor(d.text));
	assert.deepStrictEqual(find(d, true), [], 'BIZCFG-014 #4: a caret outside any string has no references');
	d = docWithCaret(text.replace('"uri": "configuration/sources/CRM"', '"uri": "configuration/sources/C|RM"'));
	provider.setIndex(indexFor(d.text));
	assert.strictEqual(find(d, false).length, 0, 'BIZCFG-014 #4: an unreferenced definition has no references without the declaration');
	assert.strictEqual(find(d, true).length, 1, 'BIZCFG-014 #4: an unreferenced definition lists only its declaration');
}

// --- BIZCFG-014 #5: document links ----------------------------------------------------------------

function testDocumentLinks() {
	const provider = new ReltioDocumentLinkProvider();
	const text = modelText({});
	const d = docWithCaret(`${text}|`);
	assert.deepStrictEqual(provider.provideDocumentLinks(d.doc, token), [], 'BIZCFG-014 #5: no links before an index exists');

	const index = indexFor(d.text);
	provider.setIndex(index);
	const links = provider.provideDocumentLinks(d.doc, token);
	let referenceCount = 0;
	for (const nodes of index.references.values()) referenceCount += nodes.length;
	assert.ok(referenceCount > 0, 'BIZCFG-014 #5: the fixture has references');
	assert.strictEqual(links.length, referenceCount, 'BIZCFG-014 #5: one link per reference');
	for (const link of links) {
		const startOffset = offsetAt(d.text, link.range.start);
		const endOffset = offsetAt(d.text, link.range.end);
		assert.strictEqual(d.text[startOffset - 1], '"', 'BIZCFG-014 #5: a link starts right after an opening quote');
		assert.strictEqual(d.text[endOffset], '"', 'BIZCFG-014 #5: a link ends right before a closing quote');
		assert.ok(d.text.slice(startOffset, endOffset).startsWith('configuration/'), 'BIZCFG-014 #5: a link covers a configuration URI');
		assert.strictEqual(link.tooltip, 'Follow URI (Ctrl+click)', 'BIZCFG-014 #5: the tooltip tells the user how to follow it');
		assert.strictEqual(provider.resolveDocumentLink(link, token), link, 'BIZCFG-014 #5: resolving a link returns it unchanged');
	}
}

/** BIZCFG-014 #6: one row per scope; a URI of the wrong kind in the list must be dropped. */
function testScopeFilter() {
	const { filterDefinitionUris } = importDist('navigation/uriCompletionFilter');
	const defs = [
		'configuration/entityTypes/Org',
		'configuration/entityTypes/Org/attributes/Name',
		'configuration/entityTypes/Person/attributes/Name',
		'configuration/relationTypes/Employs',
		'configuration/attributeTypes/Shared',
		'configuration/sources/CRM',
		'configuration/other/sources/Elsewhere',
		'configuration/entityTypes/Org/matchGroups/Strict',
		'configuration/survivorshipStrategies/Recent',
		'configuration/entityTypes/Org/cleanse/Mapping1',
		'configuration/_vertical/health',
		'configuration/roles/Admin',
	];
	const rows = [
		['entityType', undefined, ['configuration/entityTypes/Org']],
		['relationType', undefined, ['configuration/relationTypes/Employs']],
		['attributeUnderEntity', 'configuration/entityTypes/Org', ['configuration/entityTypes/Org/attributes/Name']],
		['attributeUnderEntity', undefined, ['configuration/entityTypes/Org/attributes/Name', 'configuration/entityTypes/Person/attributes/Name']],
		['attributePath', undefined, ['configuration/entityTypes/Org/attributes/Name', 'configuration/entityTypes/Person/attributes/Name']],
		['source', undefined, ['configuration/sources/CRM']],
		['matchGroup', undefined, ['configuration/entityTypes/Org/matchGroups/Strict']],
		['survivorshipStrategy', undefined, ['configuration/survivorshipStrategies/Recent']],
		['cleanseMapping', undefined, ['configuration/entityTypes/Org/cleanse/Mapping1']],
		['extendsType', undefined, ['configuration/entityTypes/Org', 'configuration/relationTypes/Employs', 'configuration/attributeTypes/Shared']],
		['verticalReference', undefined, ['configuration/_vertical/health']],
		['role', undefined, ['configuration/roles/Admin']],
		['anyDefinition', undefined, defs],
		['somethingNew', undefined, defs],
	];
	for (const [scope, entityUri, expected] of rows) {
		assert.deepStrictEqual(filterDefinitionUris(defs, scope, entityUri), expected, `BIZCFG-014 #6: scope ${scope}${entityUri ? ' under an entity type' : ''} keeps only its own kind`);
	}
	assert.notStrictEqual(filterDefinitionUris(defs, 'anyDefinition', undefined), defs, 'BIZCFG-014 #6: the unfiltered list is a copy, so a caller cannot change the index');
}

(async () => {
	testCompletionGuards();
	testCompletionContent();
	testCompletionCap();
	testDefinitionProvider();
	testReferenceProvider();
	testDocumentLinks();
	testScopeFilter();
	console.log('test-business-config-navigation-providers: OK');
})().catch(e => {
	console.error(e);
	process.exit(1);
});
