import { registerRootComponent } from "expo";
import { createMobileAuthClient } from "@morph/shell-core/mobileAuth";
import { Shell } from "@morph/shell-core";
import React from "react";

const authClient = createMobileAuthClient(
  process.env.EXPO_PUBLIC_SUPABASE_URL,
  process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
);

// The user app is evaluated lazily inside the boundary, so a module-scope throw in generated
// code renders the fallback while the Morph panel stays available.
function UserApp() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Loaded = (require("@morph/user-app") as { default: React.ComponentType }).default;

  return <Loaded />;
}

function App() {
  return <Shell UserApp={UserApp} authClient={authClient} />;
}

registerRootComponent(App);
