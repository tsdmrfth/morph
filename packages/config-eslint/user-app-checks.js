import tseslint from "typescript-eslint";

/**
 * Type-aware checks the runner applies to every candidate snapshot, on top of the TypeScript compile.
 * It lives in the shell repo and is never part of a snapshot, so the agent cannot edit or switch it off:
 * inline directives are ignored (`noInlineConfig`) and the rule list is fixed here.
 *
 * Run from the user-app directory: the compiler project is its own tsconfig.json.
 */
export default tseslint.config({
  files: ["src/**/*.{ts,tsx}"],
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { project: ["./tsconfig.json"], tsconfigRootDir: process.cwd() },
  },
  plugins: { "@typescript-eslint": tseslint.plugin },
  linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: "off" },
  rules: {
    // A deprecated API still compiles; on a device it is the first thing to disappear in the next SDK.
    "@typescript-eslint/no-deprecated": "error",
    // Promise mistakes that TypeScript accepts and that fail silently.
    "@typescript-eslint/no-floating-promises": "error",
    "@typescript-eslint/no-misused-promises": "error",
    "@typescript-eslint/await-thenable": "error",
    "@typescript-eslint/only-throw-error": "error",
    "@typescript-eslint/no-implied-eval": "error",
    "@typescript-eslint/no-for-in-array": "error",
  },
});
