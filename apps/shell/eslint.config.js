import config from "@morph/config-eslint";

export default [
  { ignores: ["dist/**", "ios/**", "android/**", ".expo/**"] },
  ...config,
  { languageOptions: { globals: { process: "readonly" } } },
  {
    files: ["**/*.cjs"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
    languageOptions: {
      globals: { module: "readonly", require: "readonly", __dirname: "readonly" },
    },
  },
  {
    files: ["jest.setup.js"],
    languageOptions: { globals: { jest: "readonly" } },
  },
  {
    files: ["__tests__/**"],
    languageOptions: {
      globals: {
        jest: "readonly",
        test: "readonly",
        expect: "readonly",
        afterEach: "readonly",
        globalThis: "readonly",
        console: "readonly",
      },
    },
  },
];
