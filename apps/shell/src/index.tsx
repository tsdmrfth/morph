import { registerRootComponent } from "expo";
import { createMobileAuthClient } from "@morph/shell-core/mobileAuth";
import { Shell } from "@morph/shell-core";
import UserApp from "@morph/user-app";
import React from "react";

const authClient = createMobileAuthClient(
  process.env.EXPO_PUBLIC_SUPABASE_URL,
  process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
);

function App() {
  return <Shell UserApp={UserApp} authClient={authClient} />;
}

registerRootComponent(App);
