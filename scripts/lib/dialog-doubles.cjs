'use strict';
/**
 * Scripted dialogs for tests that run a real command from `activate()`.
 *
 * `installDialogs(vscode)` replaces `withProgress`, `showWarningMessage` and `showInputBox` on the
 * stub and returns one state object:
 *   answers     one entry is consumed per warning dialog: the label of a button the dialog shows, a
 *               number (the index of a shown button), or `undefined` (the user closed it). Any other
 *               answer throws, so a renamed or missing button fails the test instead of passing.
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
		const buttons = rest.filter(x => typeof x === 'string');
		d.warnings.push({ message, modal, buttons });
		if (d.onWarn) await d.onWarn(d.warnings.length);
		const answer = d.answers.shift();
		if (typeof answer === 'number') {
			if (!(answer in buttons)) throw new Error(`scripted answer index ${answer} but the dialog shows ${JSON.stringify(buttons)}`);
			return buttons[answer];
		}
		if (answer !== undefined && !buttons.includes(answer)) {
			throw new Error(`scripted answer ${JSON.stringify(answer)} is not one of the buttons shown: ${JSON.stringify(buttons)}`);
		}
		return answer;
	};
	vscode.window.showInputBox = async options => {
		d.inputBoxes.push(options);
		return d.inputs.shift();
	};
	return d;
}

module.exports = { installDialogs };
