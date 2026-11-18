# What this app can use

This note, runtime.json and the examples belong to the exact shell binary your app will run in. They are read-only.

- Write one screen per file under src/. The entry point is src/App.tsx with a default export.
- Import only the packages listed under allowedImports in runtime.json, and relative files inside src/.
- State lives in React (useState, useReducer). There is no network access in this runtime. Anything that must survive a restart goes in expo-secure-store (see below). Device access is only through the packages listed below.
- Build the layout with View, Text, TextInput, Pressable, FlatList, Switch and StyleSheet from react-native.
- The shell draws your app edge to edge, under the status bar and the home indicator, and adds no padding of its own. Make the root of every screen a SafeAreaView from "react-native-safe-area-context" that carries the screen background colour (as the examples do), so the colour fills the whole display and the content stays clear of the notch. Inside a navigator the header and tab bar already handle the insets.
- Keep every control reachable: give pressable elements an accessibilityRole and a label, and a testID for tests.
- shared types for a future host API are in types/shell-api.d.ts; do not import it while runtime.json does not list it.
- examples/ shows complete, working screens. Copy their shape, not their text.

## Camera (expo-camera)

- Import only CameraView and useCameraPermissions from "expo-camera". The runtime has no microphone, so do not record audio or video with sound.
- Never touch the camera outside a screen that shows it. Ask for permission on that screen, after the user chose to use it, not when the app opens.
- Handle every permission state: still loading (check `if (!permission)` first, before reading permission.granted; it is not an object yet, and tests run without a real camera), not granted and the system can ask (show a button that calls requestPermission), and not granted and the system will not ask again (canAskAgain is false: explain it and offer Linking.openSettings() from react-native). A denied camera must leave the rest of the app usable.
- The camera view is not shown while the permission is missing, and it stops when the screen is left. Keep scan results in state and do not scan repeatedly while one result is shown.
- examples/camera-scanner.tsx is a complete screen that does all of this.

## Rules for every device feature

- Ask for a permission only on the screen that needs it, after the user chose the action. Never when the app opens.
- Handle each state: still unknown, granted, denied but the system can ask again (show a button), and denied for good (canAskAgain is false: explain, then offer Linking.openSettings() from react-native). A refused permission must leave the rest of the app usable.
- Wrap every call into a device module in try/catch and show a plain message. A cancelled picker or prompt is a normal result, not an error.
- Write device results to state in the screen. Do not call a device module while rendering.
- Each feature has a complete example under examples/. Copy its shape.

## Photos (expo-image-picker)

- launchImageLibraryAsync needs no permission screen. launchCameraAsync needs requestCameraPermissionsAsync first. No video, no audio: mediaTypes is ["images"]. See examples/photo-picker.tsx.

## Face ID and fingerprint (expo-local-authentication)

- Check hasHardwareAsync and isEnrolledAsync before authenticateAsync, and explain the case where biometrics are not set up. See examples/secure-notes.tsx.

## Private storage (expo-secure-store)

- getItemAsync, setItemAsync, deleteItemAsync with small string values. Keys may use only letters, digits, ".", "-" and "_". It is not a database and not for files.

## Files (expo-document-picker, expo-sharing)

- getDocumentAsync to pick, isAvailableAsync then shareAsync to share. Use only these two functions of expo-sharing; the rest of that package is not set up in this runtime. See examples/file-share.tsx.

## Location (expo-location, expo-task-manager)

- Foreground first: requestForegroundPermissionsAsync, then getCurrentPositionAsync. Background updates are a separate request (requestBackgroundPermissionsAsync) that the user must choose on purpose, and they need a foregroundService notification on Android.
- A background task is defined at the top of a file with TaskManager.defineTask, never inside a component, and has no screen. Stop updates when the feature is switched off. See examples/location.tsx.

## Notifications (expo-notifications)

- Local reminders only: scheduleNotificationAsync with a trigger. There is no push server, so never call getExpoPushTokenAsync or getDevicePushTokenAsync. On Android create a channel before asking for the permission. See examples/reminder.tsx.

## Background work (expo-background-task, expo-task-manager)

- registerTaskAsync / unregisterTaskAsync with a task defined at the top of the file. The system chooses when it runs (about every 15 minutes at best, never guaranteed); do not promise a time on screen. See examples/background-task.tsx.

## Navigation (React Navigation)

- Import only createNativeStackNavigator from "@react-navigation/native-stack", createBottomTabNavigator from "@react-navigation/bottom-tabs", and NavigationContainer, useNavigation, useRoute from "@react-navigation/native". SafeAreaView-style spacing comes from "react-native-safe-area-context". There are no routes from files: expo-router is not available.
- Render exactly one NavigationContainer, at the root of src/App.tsx. Do not nest containers.
- Use tabs for the main areas and a native stack for screens that open from them. Type the route params (a ParamList type per navigator) and pass only small serializable values; keep data in state or pass an id.
- Give screen content a testID and every pressable an accessibilityRole and a label, as everywhere else. The header back button comes from the stack; do not draw your own.
- examples/navigation.tsx is a complete app shape with tabs and a stack.
