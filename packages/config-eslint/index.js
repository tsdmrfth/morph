import js from "@eslint/js";
import turbo from "eslint-config-turbo/flat";
import tseslint from "typescript-eslint";
import stylistic from "@stylistic/eslint-plugin";

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...turbo,
  {
    ignores: ["dist/**", ".turbo/**", "node_modules/**", "**/generated-types.ts"],
  },
  {
    plugins: { "@stylistic": stylistic },
    rules: {
      curly: ["error", "all"],
      "@stylistic/brace-style": ["error", "1tbs", { allowSingleLine: false }],
      "one-var": ["error", "never"],
      "@stylistic/lines-between-class-members": ["error", "always"],
      "@stylistic/max-statements-per-line": ["error", { max: 1 }],
      "@stylistic/padding-line-between-statements": [
        "error",
        {
          blankLine: "always",
          prev: "*",
          next: ["function", "class", "export", "interface", "type"],
        },
        {
          blankLine: "always",
          prev: ["function", "class", "export", "interface", "type"],
          next: "*",
        },
        { blankLine: "always", prev: "*", next: ["if", "for", "while", "switch", "try", "return"] },
        { blankLine: "always", prev: "block-like", next: "*" },
        { blankLine: "always", prev: "*", next: ["multiline-const", "multiline-let"] },
        { blankLine: "always", prev: ["multiline-const", "multiline-let"], next: "*" },
        { blankLine: "always", prev: "*", next: "multiline-expression" },
        { blankLine: "always", prev: "multiline-expression", next: "*" },
        { blankLine: "always", prev: "import", next: "*" },
        { blankLine: "any", prev: "import", next: "import" },
      ],
    },
  },
);
