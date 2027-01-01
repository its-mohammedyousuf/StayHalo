import { createClient } from "@supabase/supabase-js";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim() || "";
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim() || "";

export const cloudConfigurationState = supabaseUrl && supabaseAnonKey
  ? "configured"
  : supabaseUrl || supabaseAnonKey
    ? "incomplete"
    : "disabled";

export const supabase = cloudConfigurationState === "configured"
  ? createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      flowType: "pkce",
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: true,
      storage: window.sessionStorage,
      storageKey: "stayhalo-cloud-auth"
    }
  })
  : null;
