// Dev-time only. Nothing here reaches the shipped plugin.
import js from "@eslint/js";
import globals from "globals";

export default [
	{
		ignores: ["node_modules/**", "tmp/**"],
	},
	{
		// The shipped behaviour file: vanilla ES5 in the shared global scope of
		// someone else's application. Every global it touches is declared in a
		// /* global */ block inside the file, so this list stays empty on purpose.
		files: ["fixdate/init.js"],
		languageOptions: {
			ecmaVersion: 5,
			sourceType: "script",
			globals: {},
		},
		rules: {
			...js.configs.recommended.rules,
			"no-unused-vars": ["error", { args: "none", caughtErrors: "none" }],
			"no-implicit-globals": "off",
			eqeqeq: ["warn", "always"],
		},
	},
	{
		files: ["tests/**/*.mjs", "*.mjs"],
		languageOptions: {
			ecmaVersion: 2023,
			sourceType: "module",
			globals: globals.node,
		},
		rules: js.configs.recommended.rules,
	},
];
