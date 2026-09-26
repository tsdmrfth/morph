import js from "@eslint/js";
import turbo from "eslint-config-turbo/flat";
import tseslint from "typescript-eslint";

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...turbo,
  {
    ignores: ["dist/**", ".turbo/**", "node_modules/**"],
  }
);
