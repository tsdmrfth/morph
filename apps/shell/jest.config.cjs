module.exports = {
  watchman: false,
  // The first render pulls in the whole shell; hosted CI runners exceed the 5 s default.
  testTimeout: 30000,
  preset: "jest-expo",
  setupFiles: ["<rootDir>/jest.setup.js"],
  testMatch: ["<rootDir>/__tests__/**/*.test.tsx", "<rootDir>/regression/**/*.test.{ts,tsx}"],
  moduleNameMapper: {
    "^@react-native-async-storage/async-storage$":
      "<rootDir>/node_modules/@react-native-async-storage/async-storage",
    "^@babel/runtime/(.*)$": "<rootDir>/node_modules/@babel/runtime/$1",
    "^react$": "<rootDir>/node_modules/react",
    "^react-native-safe-area-context$": "<rootDir>/node_modules/react-native-safe-area-context",
    "^expo-updates$": "<rootDir>/node_modules/expo-updates",
    "^react-native$": "<rootDir>/node_modules/react-native",
  },
};
