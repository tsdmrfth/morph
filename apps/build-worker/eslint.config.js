import config from "@morph/config-eslint";

export default [
  ...config,
  {
    rules: { "turbo/no-undeclared-env-vars": ["error", { allowList: ["PATH", "HOME", "TMPDIR"] }] },
  },
];
