import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { MATCH_LAB_DIRNAME } from './matchingGate';
import type { AgentSuggestionsFile, FillRateCacheFile, FillRateScope } from './types';
import { CROSSWALKS_KEY } from './workbook';
import type { EntityWorkbook } from './workbook';
import { buildXlsx } from './xlsx';
import type { XlsxSheet } from './xlsx';

export const FILL_RATE_CACHE_SUFFIX = '.fill-rates.json';
export const AGENT_SUGGESTIONS_SUFFIX = '.suggestions.json';
export function entityWorkbookPath(tenantRoot: string, entityTypeShortName: string): string {
	return path.join(tenantRoot, MATCH_LAB_DIRNAME, `${entityTypeShortName}.json`);
}

export function entityWorkbookXlsxPath(tenantRoot: string, entityTypeShortName: string): string {
	return path.join(tenantRoot, MATCH_LAB_DIRNAME, `${entityTypeShortName}.xlsx`);
}

/** The panel reads the JSON; the .xlsx is the shareable copy, one sheet per tab. */
export async function writeEntityWorkbook(tenantRoot: string, workbook: EntityWorkbook): Promise<string> {
	const file = entityWorkbookPath(tenantRoot, workbook.entityType);
	await fs.mkdir(path.dirname(file), { recursive: true });
	await fs.writeFile(file, JSON.stringify(workbook, null, 2), 'utf8');
	await fs.writeFile(
		entityWorkbookXlsxPath(tenantRoot, workbook.entityType),
		buildXlsx(workbookSheets(workbook)),
	);
	return file;
}

/** The spreadsheet uses the panel's column order and headings; the JSON keeps the workbook keys. */
const XLSX_COLUMN_ORDER: Record<string, string[]> = {
	'Rule Activity': ['Rule', 'Label', 'Attributes', 'Scope', 'Profiles with potential matches', 'Lab notes'],
	'Suggested Changes': ['Rule', 'Attributes', 'Fill rate', 'Uniqueness', 'Why (fill / uniqueness)', 'Suggested change', 'After (range)'],
};

const XLSX_DROPPED_COLUMNS: Record<string, Set<string>> = {
	Rules: new Set(['Scope']),
	'Suggested Changes': new Set(['Census now']),
};

const XLSX_HEADER_LABELS: Record<string, Record<string, string>> = {
	'Rule Activity': {
		Rule: 'Match rule URI',
		Label: 'Match rule label',
		Attributes: 'Attributes in match rule',
		Scope: 'Scope of match rule',
	},
	'Rule Overlap': {
		'Rule A': 'Match rule URI',
		'Rule B': 'Overlapping match rule',
		'Profiles on both': 'Overlapping profiles',
		Finding: 'Reason for overlapping profiles',
	},
	'By Profile': { Rule: 'Match rule URI' },
	Rules: { Rule: 'Match rule URI', 'Why it matched': 'Why they matched' },
	'Suggested Changes': {
		Rule: 'Match rule URI',
		'Why (fill / uniqueness)': 'Why this helps',
		'After (range)': 'Expected impact',
	},
};

function xlsxHeaderLabel(tabName: string, col: string): string {
	const mapped = XLSX_HEADER_LABELS[tabName]?.[col];
	if (mapped) return mapped;
	const m = /^(a|b|cmp)_(.+)$/.exec(col);
	if (!m) return col;
	const side = m[1] === 'a' ? 'A' : m[1] === 'b' ? 'B' : 'compare';
	return `${m[2] === CROSSWALKS_KEY ? 'Crosswalks' : m[2]} \u00b7 ${side}`;
}

function xlsxColumns(tabName: string, columns: string[]): string[] {
	const dropped = XLSX_DROPPED_COLUMNS[tabName];
	const kept = columns.filter(c => !dropped?.has(c));
	const order = XLSX_COLUMN_ORDER[tabName];
	if (!order) return kept;
	return [...order.filter(c => kept.includes(c)), ...kept.filter(c => !order.includes(c))];
}

export function workbookSheets(workbook: EntityWorkbook): XlsxSheet[] {
	const sheets: XlsxSheet[] = [];
	for (const name of workbook.tabOrder) {
		const tab = workbook.tabs[name];
		if (!tab) continue;
		const columns = xlsxColumns(name, tab.columns);
		// The panel shows `docs` above the table; in a spreadsheet it has to become a row.
		const rows = tab.docs
			? [{ [columns[0]]: tab.docs }, Object.fromEntries(columns.map(c => [c, ''])), ...tab.rows]
			: tab.rows;
		const labels = columns.map(c => xlsxHeaderLabel(name, c));
		sheets.push({
			name,
			columns: labels,
			rows: rows.map(row => Object.fromEntries(columns.map((c, i) => [labels[i], row[c] ?? '']))),
		});
	}
	return sheets;
}

export function fillRateCachePath(tenantRoot: string, entityTypeShortName: string): string {
	return path.join(tenantRoot, MATCH_LAB_DIRNAME, `${entityTypeShortName}${FILL_RATE_CACHE_SUFFIX}`);
}

export function agentSuggestionsPath(tenantRoot: string, entityTypeShortName: string): string {
	return path.join(tenantRoot, MATCH_LAB_DIRNAME, `${entityTypeShortName}${AGENT_SUGGESTIONS_SUFFIX}`);
}

async function readJsonFile<T>(file: string): Promise<T | undefined> {
	try {
		return JSON.parse(await fs.readFile(file, 'utf8')) as T;
	} catch {
		return undefined;
	}
}

export async function readFillRateCache(
	tenantRoot: string,
	entityTypeShortName: string,
): Promise<FillRateCacheFile | undefined> {
	const file = await readJsonFile<FillRateCacheFile>(fillRateCachePath(tenantRoot, entityTypeShortName));
	return file && Array.isArray(file.rows) ? file : undefined;
}

/**
 * A cache answers a request only when it was taken by this engine, for this type, at a
 * scope at least as broad as the one asked for, and recently enough to still describe
 * the tenant. Anything else re-measures rather than showing stale numbers as current.
 */
export function fillRateCacheUsable(
	file: FillRateCacheFile | undefined,
	want: {
		engineVersion: string;
		entityTypeUri: string;
		scope: FillRateScope;
		maxAgeHours: number;
		now?: Date;
	},
): boolean {
	if (!file) return false;
	if (file.engineVersion !== want.engineVersion) return false;
	if (file.entityTypeUri !== want.entityTypeUri) return false;
	if (want.scope === 'all' && file.scope !== 'all') return false;
	const measured = Date.parse(file.measuredAt);
	if (!Number.isFinite(measured)) return false;
	const ageHours = ((want.now ?? new Date()).getTime() - measured) / 3_600_000;
	return ageHours >= 0 && ageHours <= want.maxAgeHours;
}

export async function writeFillRateCache(
	tenantRoot: string,
	entityTypeShortName: string,
	file: FillRateCacheFile,
): Promise<string> {
	const out = fillRateCachePath(tenantRoot, entityTypeShortName);
	await fs.mkdir(path.dirname(out), { recursive: true });
	await fs.writeFile(out, JSON.stringify(file, null, 2), 'utf8');
	return out;
}

export async function readAgentSuggestions(
	tenantRoot: string,
	entityTypeShortName: string,
): Promise<AgentSuggestionsFile | undefined> {
	const file = await readJsonFile<AgentSuggestionsFile>(
		agentSuggestionsPath(tenantRoot, entityTypeShortName),
	);
	return file && Array.isArray(file.rows) ? file : undefined;
}
