import "react-native-url-polyfill/auto";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { createClient } from "@supabase/supabase-js";

// A dedicated mobile client. Never import the server/worker client into this bundle.
export function createMobileAuthClient(url?: string, publicKey?: string) {
  if (!url || !publicKey) {
    return null;
  }

  // Defense against mistakenly passing a privileged key from host configuration.
  let isPublic = publicKey.startsWith("sb_publishable_");

  if (!isPublic) {
    try {
      const payload = publicKey.split(".")[1];

      isPublic = Boolean(
        payload &&
        JSON.parse(globalThis.atob(payload.replace(/-/g, "+").replace(/_/g, "/"))).role === "anon",
      );
    } catch {
      /* Reject malformed and privileged legacy JWT keys. */
    }
  }

  if (!isPublic) {
    throw new Error("Only a publishable or anon key can be used in the mobile client");
  }

  return createClient(url, publicKey, {
    auth: {
      storage: AsyncStorage,
      storageKey: "morph.auth.session",
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    },
  });
}

export type MobileAuthClient = NonNullable<ReturnType<typeof createMobileAuthClient>>;
