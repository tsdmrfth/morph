# What this app can use

This note, runtime.json and the examples belong to the exact shell binary your app will run in. They are read-only.

- Write one screen per file under src/. The entry point is src/App.tsx with a default export.
- Import only the packages listed under allowedImports in runtime.json, and relative files inside src/.
- State lives in React (useState, useReducer). There is no storage or network access in this runtime. The only device access is the camera, through expo-camera (see below).
- Build the layout with View, Text, TextInput, Pressable, FlatList, Switch and StyleSheet from react-native.
- Keep every control reachable: give pressable elements an accessibilityRole and a label, and a testID for tests.
- shared types for a future host API are in types/shell-api.d.ts; do not import it while runtime.json does not list it.
- examples/ shows complete, working screens. Copy their shape, not their text.

## Camera (expo-camera)

- Import only CameraView and useCameraPermissions from "expo-camera". The runtime has no microphone, so do not record audio or video with sound.
- Never touch the camera outside a screen that shows it. Ask for permission on that screen, after the user chose to use it, not when the app opens.
- Handle every permission state: still loading (check `if (!permission)` first, before reading permission.granted; it is not an object yet, and tests run without a real camera), not granted and the system can ask (show a button that calls requestPermission), and not granted and the system will not ask again (canAskAgain is false: explain it and offer Linking.openSettings() from react-native). A denied camera must leave the rest of the app usable.
- The camera view is not shown while the permission is missing, and it stops when the screen is left. Keep scan results in state and do not scan repeatedly while one result is shown.
- examples/camera-scanner.tsx is a complete screen that does all of this.
