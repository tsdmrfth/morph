import config from "@morph/config-eslint";

export default [
  ...config,
  { languageOptions: { globals: { console: "readonly", process: "readonly" } } },
];
