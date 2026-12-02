declare function acquireVsCodeApi(): {
	postMessage(msg: unknown): void;
	getState(): { dismissedNotes?: string[] } | undefined;
	setState(state: { dismissedNotes?: string[] }): void;
};

const vscode = acquireVsCodeApi();

interface SheetTab {
	columns: string[];
	rows: Record<string, unknown>[];
	docs?: string;
}

interface EntityWorkbook {
	host: string;
	tenantId: string;
	entityType: string;
	entityTypeUri: string;
	generatedAt: string;
	tabOrder: string[];
	tabs: Record<string, SheetTab>;
}

const RULE_ACTIVITY_TAB = 'Rule Activity';
const RULE_OVERLAP_TAB = 'Rule Overlap';
const RULES_TAB = 'Rules';
const SUGGESTED_CHANGES_TAB = 'Suggested Changes';

/** One row per rule on a single screen; overlap columns repeat per partner rule. */
const SUMMARY_COLUMNS = [
	'Rule',
	'Label now',
	'Attributes',
	'Scope',
	'Profiles with potential matches',
	'Lab notes',
	'Rule overlap',
	'Profiles on both',
	'Finding',
	'Analysis',
	'Suggested changes',
];

const OVERLAP_COLUMNS = new Set(['Rule overlap', 'Profiles on both', 'Finding']);
const NUMBER_COLUMNS = new Set(['Profiles with potential matches', 'Profiles on both']);
const CHIP_COLUMNS = new Set(['Attributes', 'Also matched by']);

const SUMMARY_COLUMN_CLASS: Record<string, string> = {
	Rule: 'c-rule',
	'Label now': 'c-label',
	Attributes: 'c-keys',
	'Profiles with potential matches': 'c-num',
	'Lab notes': 'c-notes',
	'Rule overlap': 'c-partner',
	'Profiles on both': 'c-num',
	Finding: 'c-finding',
	Analysis: 'c-action',
	'Suggested changes': 'c-action',
};

const SUMMARY_HEADER_LABELS: Record<string, string> = {
	Rule: 'Match rule URI',
	'Label now': 'Match rule label',
	Attributes: 'Attributes in match rule',
	Scope: 'Scope of match rule',
	'Rule overlap': 'Overlapping match rules',
	'Profiles on both': 'Overlapping profiles',
	Finding: 'Reason for overlapping profiles',
	Analysis: 'Match rule analysis',
};

const CLAMPED_COLUMNS = new Set<string>();

/** Dialog heading → workbook column on Suggested Changes. */
const SUGGESTION_DIALOG_COLUMNS: [string, string][] = [
	['Attributes', 'Attributes'],
	['Fill rate', 'Fill rate'],
	['Uniqueness', 'Uniqueness'],
	['Why this helps', 'Why (fill / uniqueness)'],
	['Suggested change', 'Suggested change'],
	['Expected impact', 'After (range)'],
];

const HUB_COLS = new Set(['Profile A', 'Profile B', 'Entity', 'Partner']);

const CMP_CLASS: Record<string, string> = {
	equal: 'cmp-equal',
	differ: 'cmp-differ',
	'A only': 'cmp-one',
	'B only': 'cmp-one',
};

/** Workbook row key for a summary column header. */
function summaryField(col: string): string {
	return col === 'Label now' ? 'Label' : col;
}

/** Results saved before the rename still carry "Keys in rule". */
function fieldValue(row: Record<string, unknown>, field: string): unknown {
	return field === 'Attributes' ? (row.Attributes ?? row['Keys in rule']) : row[field];
}

interface OverlapEntry {
	partner: string;
	both: string;
	finding: string;
}

let workbooks: EntityWorkbook[] = [];
let selectedEntity = '';
const dismissedNotes = new Set<string>(vscode.getState()?.dismissedNotes ?? []);

function boot(): void {
	const raw = document.getElementById('match-lab-data')?.textContent;
	if (raw) {
		try {
			const parsed = JSON.parse(raw) as { workbooks?: EntityWorkbook[]; selectedEntity?: string };
			workbooks = parsed.workbooks ?? [];
			selectedEntity = parsed.selectedEntity || workbooks[0]?.entityType || '';
		} catch {
			workbooks = [];
		}
	}
	bindChrome();
	renderSheet();
}

function currentWorkbook(): EntityWorkbook | undefined {
	return workbooks.find(w => w.entityType === selectedEntity) ?? workbooks[0];
}

function str(value: unknown): string {
	return value == null ? '' : String(value);
}

function plural(n: number, one: string, many: string): string {
	return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

function bindChrome(): void {
	const picker = document.getElementById('entity-picker') as HTMLSelectElement | null;
	if (picker) {
		picker.addEventListener('change', () => {
			selectedEntity = picker.value;
			renderSheet();
		});
	}
	const dialog = document.getElementById('detail-dialog') as HTMLDialogElement | null;
	document.getElementById('detail-close')?.addEventListener('click', () => dialog?.close());
	let pressedOnBackdrop = false;
	dialog?.addEventListener('mousedown', ev => {
		pressedOnBackdrop = ev.target === dialog;
	});
	dialog?.addEventListener('click', ev => {
		if (pressedOnBackdrop && ev.target === dialog) dialog.close();
		pressedOnBackdrop = false;
	});
}

function overlapsByRule(wb: EntityWorkbook): Map<string, OverlapEntry[]> {
	const out = new Map<string, OverlapEntry[]>();
	const add = (rule: string, entry: OverlapEntry) => {
		const list = out.get(rule) ?? [];
		list.push(entry);
		out.set(rule, list);
	};
	for (const r of wb.tabs[RULE_OVERLAP_TAB]?.rows ?? []) {
		const a = str(r['Rule A']);
		const b = str(r['Rule B']);
		if (!a || !b) continue;
		const both = str(r['Profiles on both']);
		const finding = str(r.Finding);
		add(a, { partner: b, both, finding });
		add(b, { partner: a, both, finding });
	}
	return out;
}

function isRealSuggestion(row: Record<string, unknown>): boolean {
	return !/^No (change|suggestion)\b/.test(str(row['Suggested change']));
}

function suggestionCaption(suggestions: Record<string, unknown>[]): string {
	const real = suggestions.filter(isRealSuggestion).length;
	return real > 0 ? plural(real, 'suggestion', 'suggestions') : 'No suggestion';
}

function rowsForRule(tab: SheetTab | undefined, rule: string): Record<string, unknown>[] {
	return (tab?.rows ?? []).filter(r => str(r.Rule) === rule);
}

function renderSheet(): void {
	const main = document.getElementById('sheet');
	const wb = currentWorkbook();
	if (!main) return;
	main.replaceChildren();
	if (!wb) {
		main.appendChild(textEl('div', 'empty', 'No Analyse Match Rules results yet.'));
		return;
	}
	const activity = wb.tabs[RULE_ACTIVITY_TAB];
	const notes = [activity?.docs, wb.tabs[RULE_OVERLAP_TAB]?.docs]
		.filter((d): d is string => !!d)
		.map(d => d.replace(/^Reason: /, '').replace(/\bMatch Lab\b/g, 'Analyse Match Rules').replace(/ out of every tab\./g, ' out.'));
	for (const note of [...new Set(notes)]) {
		if (dismissedNotes.has(note)) continue;
		const callout = document.createElement('div');
		callout.className = 'callout';
		callout.appendChild(textEl('span', 'callout-icon', 'i'));
		callout.appendChild(textEl('span', 'callout-text', note));
		const close = textEl('button', 'callout-close', '\u2715') as HTMLButtonElement;
		close.type = 'button';
		close.title = 'Dismiss';
		close.setAttribute('aria-label', 'Dismiss');
		close.addEventListener('click', () => {
			dismissedNotes.add(note);
			vscode.setState({ ...(vscode.getState() ?? {}), dismissedNotes: [...dismissedNotes] });
			callout.remove();
		});
		callout.appendChild(close);
		main.appendChild(callout);
	}
	const activityRows = (activity?.rows ?? []).filter(r => str(r.Rule));
	if (activityRows.length === 0) return;

	const overlaps = overlapsByRule(wb);
	const wrap = document.createElement('div');
	wrap.className = 'table-wrap card';
	const table = document.createElement('table');
	table.className = 'summary';
	const headRow = document.createElement('tr');
	for (const col of SUMMARY_COLUMNS) {
		const th = document.createElement('th');
		th.textContent = SUMMARY_HEADER_LABELS[col] ?? col;
		if (OVERLAP_COLUMNS.has(col)) th.classList.add('overlap');
		if (col === 'Rule overlap') th.classList.add('overlap-start');
		if (NUMBER_COLUMNS.has(col)) th.classList.add('num');
		const colClass = SUMMARY_COLUMN_CLASS[col];
		if (colClass) th.classList.add(colClass);
		headRow.appendChild(th);
	}
	const thead = document.createElement('thead');
	thead.appendChild(headRow);
	table.appendChild(thead);

	activityRows.forEach((row, index) => {
		const rule = str(row.Rule);
		const ruleOverlaps = overlaps.get(rule) ?? [];
		const pairs = rowsForRule(wb.tabs[RULES_TAB], rule);
		const suggestions = rowsForRule(wb.tabs[SUGGESTED_CHANGES_TAB], rule);
		const tbody = document.createElement('tbody');
		tbody.className = index % 2 === 1 ? 'rule-group alt' : 'rule-group';
		const span = Math.max(1, ruleOverlaps.length);
		for (let i = 0; i < span; i++) {
			const tr = document.createElement('tr');
			const overlap = ruleOverlaps[i];
			for (const col of SUMMARY_COLUMNS) {
				if (OVERLAP_COLUMNS.has(col)) {
					const tdOverlap = overlapCell(col, overlap);
					const colClass = SUMMARY_COLUMN_CLASS[col];
					if (colClass) tdOverlap.classList.add(colClass);
					tr.appendChild(tdOverlap);
					continue;
				}
				if (i > 0) continue;
				let td: HTMLTableCellElement;
				if (col === 'Analysis') {
					td = actionCell(
						pairs.length > 0 ? 'View analysis' : 'No sampled pairs',
						pairs.length > 0 ? plural(pairs.length, 'sampled pair', 'sampled pairs') : '',
						'primary',
						() => openAnalysis(wb, rule, pairs),
					);
				} else if (col === 'Suggested changes') {
					td = actionCell(
						suggestions.length > 0 ? 'View changes' : 'None',
						suggestions.length > 0 ? suggestionCaption(suggestions) : '',
						'secondary',
						() => openSuggestions(rule, suggestions),
					);
				} else {
					const field = summaryField(col);
					td = cell(col, fieldValue(row, field), wb);
					if (col === 'Rule') td.classList.add('rowhead');
					if (CLAMPED_COLUMNS.has(col)) clamp(td);
				}
				const colClass = SUMMARY_COLUMN_CLASS[col];
				if (colClass) td.classList.add(colClass);
				td.rowSpan = span;
				tr.appendChild(td);
			}
			tbody.appendChild(tr);
		}
		table.appendChild(tbody);
	});
	wrap.appendChild(table);
	main.appendChild(wrap);
	requestAnimationFrame(() => finishClamps(table));
}

function overlapCell(col: string, overlap: OverlapEntry | undefined): HTMLTableCellElement {
	let td: HTMLTableCellElement;
	const wb = currentWorkbook();
	if (!overlap) {
		td = document.createElement('td');
		td.classList.add('muted');
		td.textContent = col === 'Rule overlap' ? 'No overlap' : '';
	} else {
		const value =
			col === 'Rule overlap' ? overlap.partner : col === 'Profiles on both' ? overlap.both : overlap.finding;
		td =
			col === 'Rule overlap'
				? chipCell([value], 'chip-rule')
				: cell(col, value, wb);
		if (CLAMPED_COLUMNS.has(col)) clamp(td);
	}
	td.classList.add('overlap');
	if (col === 'Rule overlap') td.classList.add('overlap-start');
	return td;
}

function actionCell(
	label: string,
	caption: string,
	kind: 'primary' | 'secondary',
	onClick: () => void,
): HTMLTableCellElement {
	const td = document.createElement('td');
	td.classList.add('action');
	const btn = document.createElement('button');
	btn.type = 'button';
	btn.className = `btn btn-${kind}`;
	btn.textContent = label;
	btn.disabled = !caption;
	if (caption) btn.addEventListener('click', onClick);
	td.appendChild(btn);
	if (caption) td.appendChild(textEl('div', 'caption', caption));
	return td;
}

function clamp(td: HTMLTableCellElement): void {
	const box = document.createElement('div');
	box.className = 'clamp';
	box.append(...Array.from(td.childNodes));
	td.appendChild(box);
}

function finishClamps(root: HTMLElement): void {
	for (const box of Array.from(root.querySelectorAll('.clamp'))) {
		const el = box as HTMLElement;
		if (el.scrollHeight <= el.clientHeight + 2) {
			el.classList.add('fits');
			continue;
		}
		const toggle = document.createElement('button');
		toggle.type = 'button';
		toggle.className = 'link-btn';
		toggle.textContent = 'Show more';
		toggle.addEventListener('click', () => {
			const open = el.classList.toggle('open');
			toggle.textContent = open ? 'Show less' : 'Show more';
		});
		el.after(toggle);
	}
}

function openDialog(title: string, subtitle: string, body: HTMLElement): void {
	const dialog = document.getElementById('detail-dialog') as HTMLDialogElement | null;
	const heading = document.getElementById('detail-title');
	const sub = document.getElementById('detail-subtitle');
	const content = document.getElementById('detail-body');
	if (!dialog || !heading || !content) return;
	heading.textContent = title;
	if (sub) sub.textContent = subtitle;
	content.replaceChildren(body);
	if (!dialog.open) dialog.showModal();
	content.scrollTop = 0;
	content.scrollLeft = 0;
}

function openAnalysis(wb: EntityWorkbook, rule: string, pairs: Record<string, unknown>[]): void {
	const columns = (wb.tabs[RULES_TAB]?.columns ?? []).filter(c => c !== 'Rule' && c !== 'Scope');
	const tab: SheetTab = { columns, rows: pairs };
	const wrap = renderTable(tab, wb, 'analysis');
	for (const td of Array.from(wrap.querySelectorAll('tbody td'))) {
		const cellEl = td as HTMLTableCellElement;
		const text = cellEl.textContent ?? '';
		if (!cellEl.classList.contains('crosswalks') && text.length <= 40) continue;
		cellEl.classList.add('trunc');
		cellEl.title = `${text}\n\nClick to expand`;
		cellEl.addEventListener('click', () => cellEl.classList.toggle('expanded'));
	}
	openDialog(
		`Analysis — ${rule}`,
		`${plural(pairs.length, 'sampled pair', 'sampled pairs')}. A and B are the two profiles.`,
		wrap,
	);
	const table = wrap.querySelector('table');
	if (table) freezeColumns(table, frozenCount(tab, widthClasses(tab)));
}

function openSuggestions(rule: string, suggestions: Record<string, unknown>[]): void {
	const wb = currentWorkbook();
	if (!wb) return;
	const tab: SheetTab = {
		columns: SUGGESTION_DIALOG_COLUMNS.map(([heading]) => heading),
		rows: suggestions.map(s =>
			Object.fromEntries(SUGGESTION_DIALOG_COLUMNS.map(([heading, source]) => [heading, fieldValue(s, source) ?? ''])),
		),
	};
	openDialog(
		`Suggested changes — ${rule}`,
		`${suggestionCaption(suggestions)}. Projected from sampled pairs; nothing is applied from here.`,
		renderTable(tab, wb, 'suggestions'),
	);
}

function widthClasses(tab: SheetTab): Record<string, string> {
	const out: Record<string, string> = {};
	for (const col of tab.columns) {
		if (HUB_COLS.has(col)) {
			out[col] = 'col-compact';
			continue;
		}
		let widest = col.length;
		for (const row of tab.rows) {
			widest = Math.max(widest, str(row[col]).length);
		}
		out[col] = widest > 60 ? 'col-prose' : widest <= 24 ? 'col-compact' : '';
	}
	return out;
}

function bandedColumns(columns: string[]): Set<string> {
	const attributeOf = (col: string) => /^(?:a|b|cmp)_(.+)$/.exec(col)?.[1];
	const order: string[] = [];
	for (const col of columns) {
		const attr = attributeOf(col);
		if (attr && !order.includes(attr)) order.push(attr);
	}
	const banded = new Set<string>();
	for (const col of columns) {
		const attr = attributeOf(col);
		if (attr && order.indexOf(attr) % 2 === 1) banded.add(col);
	}
	return banded;
}

function headerLabel(col: string): string {
	const m = /^(a|b|cmp)_(.+)$/.exec(col);
	if (!m) return col === 'Why it matched' ? 'Why they matched' : col;
	const side = m[1] === 'a' ? 'A' : m[1] === 'b' ? 'B' : 'compare';
	return `${m[2] === 'crosswalks' ? 'Crosswalks' : m[2]} · ${side}`;
}

const IDENTITY_COLUMNS = new Set(['Profile A', 'Profile B']);

function frozenCount(tab: SheetTab, widths: Record<string, string>): number {
	let n = 0;
	while (
		n < tab.columns.length &&
		n < 3 &&
		IDENTITY_COLUMNS.has(tab.columns[n]) &&
		widths[tab.columns[n]] !== 'col-prose'
	) {
		n++;
	}
	return n;
}

function renderTable(tab: SheetTab, wb: EntityWorkbook, kind: 'analysis' | 'suggestions'): HTMLElement {
	const wrap = document.createElement('div');
	wrap.className = 'table-wrap';
	const table = document.createElement('table');
	table.className = `detail ${kind}`;
	const widths = widthClasses(tab);
	const banded = bandedColumns(tab.columns);
	const headRow = document.createElement('tr');
	for (const col of tab.columns) {
		const th = document.createElement('th');
		th.textContent = kind === 'analysis' ? headerLabel(col) : col;
		th.title = col;
		applyColumnClasses(th, col, widths, banded);
		headRow.appendChild(th);
	}
	const thead = document.createElement('thead');
	thead.appendChild(headRow);
	table.appendChild(thead);
	const tbody = document.createElement('tbody');
	for (const row of tab.rows) {
		const tr = document.createElement('tr');
		for (const col of tab.columns) {
			const td = cell(col, row[col], wb);
			applyColumnClasses(td, col, widths, banded);
			tr.appendChild(td);
		}
		tbody.appendChild(tr);
	}
	table.appendChild(tbody);
	wrap.appendChild(table);
	return wrap;
}

function applyColumnClasses(
	el: HTMLTableCellElement,
	col: string,
	widths: Record<string, string>,
	banded: Set<string>,
): void {
	const width = widths[col];
	if (width) el.classList.add(width);
	if (banded.has(col)) el.classList.add('band');
	if (col.startsWith('cmp_')) el.classList.add('cmp-col');
	if (col === 'Suggested change') el.classList.add('emphasis');
	if (col === 'Expected impact') el.classList.add('outcome');
}

function freezeColumns(table: HTMLTableElement, count: number): void {
	const headCells = Array.from(table.tHead?.rows[0]?.cells ?? []);
	const offsets: number[] = [];
	let left = 0;
	for (let i = 0; i < Math.min(count, headCells.length); i++) {
		if (left > 0 && left + headCells[i].offsetWidth > 420) break;
		offsets.push(left);
		left += headCells[i].offsetWidth;
	}
	if (offsets.length < 1) return;
	const rows = [table.tHead?.rows[0], ...Array.from(table.tBodies[0]?.rows ?? [])];
	for (const row of rows) {
		if (!row) continue;
		offsets.forEach((offset, i) => {
			const target = row.cells[i];
			if (!target) return;
			target.classList.add('frozen');
			if (i === offsets.length - 1) target.classList.add('frozen-last');
			target.style.left = `${offset}px`;
		});
	}
}

function chipCell(values: string[], extra = '', commas = false): HTMLTableCellElement {
	const td = document.createElement('td');
	const list = document.createElement('div');
	list.className = 'chips';
	values.forEach((v, i) => {
		const notMapped = v.endsWith(' (not mapped)');
		const chip = textEl('span', `chip ${extra} ${notMapped ? 'chip-warn' : ''}`.trim(), v);
		if (notMapped) chip.title = 'Not in the attribute mapping list';
		list.appendChild(chip);
		if (commas && i < values.length - 1) list.appendChild(textEl('span', 'chip-comma', ','));
	});
	td.appendChild(list);
	return td;
}

function bulletList(text: string): HTMLUListElement | undefined {
	const lines = text
		.split('\n')
		.map(l => l.trim())
		.filter(Boolean);
	if (lines.length === 0 || !lines.every(l => l.startsWith('•'))) return undefined;
	const ul = document.createElement('ul');
	ul.className = 'bullets';
	for (const line of lines) ul.appendChild(textEl('li', '', line.replace(/^•\s*/, '')));
	return ul;
}

function cell(col: string, value: unknown, wb?: EntityWorkbook): HTMLTableCellElement {
	const text = str(value);
	if (CHIP_COLUMNS.has(col)) {
		const parts = text
			.split(',')
			.map(s => s.trim())
			.filter(Boolean);
		if (parts.length > 0) return chipCell(parts, '', col === 'Attributes');
	}
	const td = document.createElement('td');
	if (NUMBER_COLUMNS.has(col)) {
		td.classList.add('num');
		if (text === 'error') {
			td.classList.add('census-error');
			td.title = 'The count failed. This is unknown, not zero.';
		}
		td.textContent = text;
		return td;
	}
	if (col === 'Scope' && text) {
		td.appendChild(textEl('span', `pill scope-${text.toLowerCase()}`, text));
		return td;
	}
	if (col.startsWith('cmp_')) {
		if (text) td.appendChild(textEl('span', `cmp ${CMP_CLASS[text] ?? ''}`.trim(), text));
		return td;
	}
	if (HUB_COLS.has(col) && text && wb) {
		const url = hubUrl(text, wb);
		if (url) {
			td.appendChild(hubLink(labelForHub(text), url));
			return td;
		}
	}
	if (/_crosswalks$/.test(col) && text.includes(' | ')) {
		td.classList.add('multi-line', 'crosswalks');
		td.textContent = text.split(' | ').join('\n');
		return td;
	}
	const list = bulletList(text);
	if (list) {
		td.appendChild(list);
		return td;
	}
	if (text.includes('\n')) td.classList.add('multi-line');
	td.textContent = text;
	return td;
}

function labelForHub(text: string): string {
	if (text.startsWith('http')) {
		try {
			const u = new URL(text);
			const entity = u.searchParams.get('entityUri') ?? text;
			return decodeURIComponent(entity);
		} catch {
			return text;
		}
	}
	return text;
}

function hubUrl(text: string, wb: EntityWorkbook): string | undefined {
	if (/^https?:\/\//i.test(text)) return text;
	const m = /(?:^|\/)entities\/([^/?#]+)/i.exec(text);
	if (!m) return undefined;
	const host = wb.host.replace(/^https?:\/\//i, '');
	return `https://${host}/nui/${encodeURIComponent(wb.tenantId)}/profile?entityUri=${encodeURIComponent(`entities/${m[1]}`)}`;
}

function hubLink(label: string, url: string): HTMLAnchorElement {
	const a = document.createElement('a');
	a.textContent = label;
	a.href = '#';
	a.title = 'Open in Reltio Hub';
	a.addEventListener('click', e => {
		e.preventDefault();
		vscode.postMessage({ type: 'openExternal', url });
	});
	return a;
}

function textEl(tag: string, className: string, text: string): HTMLElement {
	const node = document.createElement(tag);
	if (className) node.className = className;
	node.textContent = text;
	return node;
}

window.addEventListener('message', event => {
	const msg = event.data as { type?: string; workbooks?: EntityWorkbook[] };
	if (msg.type === 'setWorkbooks' && msg.workbooks) {
		workbooks = msg.workbooks;
		selectedEntity = workbooks[0]?.entityType ?? '';
		(document.getElementById('detail-dialog') as HTMLDialogElement | null)?.close();
		renderSheet();
	}
});

if (document.readyState === 'loading') {
	document.addEventListener('DOMContentLoaded', boot);
} else {
	boot();
}