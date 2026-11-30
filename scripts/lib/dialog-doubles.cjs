'use strict';
/**
 * Scripted dialogs for tests that run a real command from `activate()`.
 *
 * `installDialogs(vscode)` replaces `withProgress`, `showWarningMessage` and `showInputBox` on the
 * stub and returns one state object:
 *   answers     one entry is consumed per warning dialog (`undefined` = the user closed it)
 *   inputs      one entry is consumed per input box
 *   warnings    every warning dialog shown: { message, modal, buttons }
 *   inputBoxes  the options of every input box shown (so a test can call `validateInput`)
 *   onWarn      optional async hook, called with the dialog count just before the answer is returned
 *   reset()     empties all of the above
 * Tests assert on `modal` and `buttons`, not on the full message text.
 */
function installDialogs(vscode) {
	const d = {
		answers: [],
		inputs: [],
		warnings: [],
		inputBoxes: [],
		onWarn: undefined,
		reset() {
			d.answers = [];
			d.inputs = [];
			d.warnings = [];
			d.inputBoxes = [];
			d.onWarn = undefined;
		},
	};
	// The shared stub calls the task without a progress object; the real API passes one.
	vscode.window.withProgress = async (_options, task) => task({ report() {} });
	vscode.window.showWarningMessage = async (message, ...rest) => {
		const modal = rest[0] && typeof rest[0] === 'object' ? rest[0].modal === true : false;
		d.warnings.push({ message, modal, buttons: rest.filter(x => typeof x === 'string') });
		if (d.onWarn) await d.onWarn(d.warnings.length);
		return d.answers.shift();
	};
	vscode.window.showInputBox = async options => {
		d.inputBoxes.push(options);
		return d.inputs.shift();
	};
	return d;
}

module.exports = { installDialogs };
