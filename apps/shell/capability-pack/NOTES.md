# What this app can use

This note, runtime.json and the examples belong to the exact shell binary your app will run in. They are read-only.

- Write one screen per file under src/. The entry point is src/App.tsx with a default export.
- Import only the packages listed under allowedImports in runtime.json, and relative files inside src/.
- State lives in React (useState, useReducer). There is no storage, network or device access in this runtime.
- Build the layout with View, Text, TextInput, Pressable, FlatList, Switch and StyleSheet from react-native.
- Keep every control reachable: give pressable elements an accessibilityRole and a label, and a testID for tests.
- shared types for a future host API are in types/shell-api.d.ts; do not import it while runtime.json does not list it.
- examples/ shows complete, working screens. Copy their shape, not their text.
