'use strict';
/**
 * Runs async test functions one after another and ends the script.
 *
 * `runAsyncTests(name, tests, { unhandled })`
 *   - names the failing test on stderr, then fails the script;
 *   - fails if the script is about to exit 0 before every test finished: an awaited promise that
 *     never settles (a fake clock, a missing answer) would otherwise let Node exit silently with 0;
 *   - when `activation-harness.cjs` is loaded, fails on any unhandled rejection it recorded (the
 *     array is picked up automatically; pass `{ unhandled }` only to use a different array);
 *   - prints `<name>: OK` and exits 0 when everything passed.
 */
const assert = require('assert');

function runAsyncTests(name, tests, options = {}) {
	let finished = false;
	const harness = require.cache[require.resolve('./activation-harness.cjs')];
	const unhandled = options.unhandled || (harness && harness.exports.unhandled);
	process.on('exit', code => {
		if (!finished && code === 0) {
			console.error(`${name}: exited before every test finished (a promise never settled)`);
			process.exitCode = 1;
		}
	});
	(async () => {
		for (const test of tests) {
			try {
				await test();
			} catch (e) {
				console.error(`FAILED in ${test.name}`);
				throw e;
			}
		}
		if (unhandled) assert.deepStrictEqual(unhandled, [], `${name}: no unhandled promise rejection during any scenario`);
		finished = true;
		console.log(`${name}: OK`);
		process.exit(0);
	})().catch(e => {
		console.error(e);
		process.exit(1);
	});
}

module.exports = { runAsyncTests };
