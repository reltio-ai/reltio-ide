#!/usr/bin/env node
'use strict';

const { execSync } = require('child_process');
const path = require('path');

const repoRoot = path.join(__dirname, '..');

const CODE_MODEL_FIRST = 'test-code-model-and-schema.cjs';

/** Explicit registry — one script per OpenSpec feature change (alphabetical after code-model). */
const SCRIPTS = [
	'test-agent-skills.cjs',
	'test-apply-tenant-configuration-action.cjs',
	'test-attribute-skeleton-mandatory-fields.cjs',
	'test-autocomplete-improvements.cjs',
	'test-bpmn-local-validation.cjs',
	'test-browser-oauth-login.cjs',
	'test-business-config-commands.cjs',
	'test-business-config-edit-gaps.cjs',
	'test-business-config-navigation-providers.cjs',
	'test-business-config-panels.cjs',
	'test-business-configuration.cjs',
	'test-common-utils.cjs',
	'test-config-tree-view.cjs',
	'test-configuration-history-review.cjs',
	'test-context-menu-reorganization.cjs',
	'test-copy-tenant-id-to-clipboard.cjs',
	'test-csp-nonce-hardening.cjs',
	'test-custom-workflow-repository.cjs',
	'test-docs-light-theme-screenshots-and-setup-guide.cjs',
	'test-editor-navigation.cjs',
	'test-extension-activation.cjs',
	'test-extension-packaging.cjs',
	'test-git-integration.cjs',
	'test-git-ready-tenant-folder-structure.cjs',
	'test-git-repository-source.cjs',
	'test-harden-reltio-client-base-url.cjs',
	'test-hide-reference-attribute-for-relation-types.cjs',
	'test-insert-interaction-type.cjs',
	'test-lca-assistant.cjs',
	'test-lca-workflow.cjs',
	'test-lca.cjs',
	'test-match-rule-generation-skill.cjs',
	'test-multi-tenant-tree-view.cjs',
	'test-no-create-wizards.cjs',
	'test-ontology-view.cjs',
	'test-ontology-webview-hardening.cjs',
	'test-rdm-api-client.cjs',
	'test-rdm-commands.cjs',
	'test-rdm-component-folder.cjs',
	'test-rdm-configuration-authoring.cjs',
	'test-rdm-configuration-fetch.cjs',
	'test-rdm-csv-parsing.cjs',
	'test-rdm-load-bridge-security.cjs',
	'test-rdm-lookup-csv-load.cjs',
	'test-rdm-lookup-merge.cjs',
	'test-rdm-lookup-type-concepts.cjs',
	'test-rdm-lookup-value-authoring.cjs',
	'test-rdm-lookup-values.cjs',
	'test-rdm-relocation.cjs',
	'test-rdm-tree-view.cjs',
	'test-reltio-client.cjs',
	'test-replace-tenants-with-enhanced-tenants.cjs',
	'test-schema-alignment-with-live-l3.cjs',
	'test-setup-auth.cjs',
	'test-setup-ux-redesign.cjs',
	'test-skills-and-enablement-packs-library.cjs',
	'test-tenant-commands.cjs',
	'test-tenant-explorer-ux.cjs',
	'test-terms-of-use-gate.cjs',
	'test-workflow-adapter-registry.cjs',
	'test-workflow-authoring.cjs',
	'test-workflow-bpmn-diagnostics.cjs',
	'test-workflow-bpmn-diagram.cjs',
	'test-workflow-bpmn-panel.cjs',
	'test-workflow-bulk-download-run.cjs',
	'test-workflow-commands.cjs',
	'test-workflow-inspector.cjs',
	'test-workflow-repo-java-discovery.cjs',
	'test-workflow-repo-safety.cjs',
	'test-workflow-skills-library.cjs',
	'test-workflow-skills-sync.cjs',
	'test-workflow-tree-redesign.cjs',
	'test-workflow-bulk-download.cjs',
	'test-workflow-input-trust.cjs',
	'test-workflow-review-fixes.cjs',
	'test-workflows.cjs',
];

function main() {
	const ordered = [CODE_MODEL_FIRST, ...SCRIPTS.filter(s => s !== CODE_MODEL_FIRST)];
	let failed = 0;
	for (const script of ordered) {
		const scriptPath = path.join(__dirname, script);
		process.stdout.write(`\n▶ ${script}\n`);
		try {
			execSync(`node "${scriptPath}"`, { stdio: 'inherit', cwd: repoRoot });
		} catch {
			failed++;
		}
	}
	if (failed > 0) {
		console.error(`\n${failed} test script(s) failed.`);
		process.exit(1);
	}
	console.log(`\nAll ${ordered.length} OpenSpec test scripts passed.`);
}

main();
