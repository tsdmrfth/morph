// Trusted test environment for the regression suite. jest-expo replaces native modules with empty stand-ins, and the
// stand-in for notification handling returns subscriptions without remove(). A screen that calls
// Notifications.setNotificationHandler (what the library documents) would then crash in the suite for a reason
// that is not in the screen, so give the handler module a subscription that can be removed.
jest.mock("expo-notifications/build/NotificationsHandlerModule", () => ({
  __esModule: true,
  default: {
    addListener: () => ({ remove: () => {} }),
    handleNotificationAsync: async () => {},
    removeListeners: () => {},
  },
}));
