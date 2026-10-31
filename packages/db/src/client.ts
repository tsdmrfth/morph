import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./generated-types.js";

export interface SupabaseClientConfig {
  url: string;
  key: string;
}

export function createSupabaseClient(
  config: SupabaseClientConfig
): SupabaseClient<Database> {
  return createClient<Database>(config.url, config.key, {
    auth: { persistSession: false },
  });
}

function readEnvClientConfig(keyEnvVar: string, legacyKeyEnvVar?: string): SupabaseClientConfig {
  const url = process.env.SUPABASE_URL;
  const key = process.env[keyEnvVar] || (legacyKeyEnvVar ? process.env[legacyKeyEnvVar] : undefined);

  if (!url || !key) {
    throw new Error(
      `Missing Supabase env vars: SUPABASE_URL and ${keyEnvVar} must both be set`
    );
  }

  return { url, key };
}

/** Server/worker contexts — bypasses RLS, never expose to a client app. */
export function createServiceRoleClient(): SupabaseClient<Database> {
  return createSupabaseClient(readEnvClientConfig("SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"));
}

/** Client-facing contexts — subject to RLS. */
export function createAnonClient(): SupabaseClient<Database> {
  return createSupabaseClient(readEnvClientConfig("SUPABASE_PUBLISHABLE_KEY", "SUPABASE_ANON_KEY"));
}
