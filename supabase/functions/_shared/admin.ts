import { createClient } from "npm:@supabase/supabase-js@2";
import { BRAND } from "./branding.js";

export const EXPORT_RECIPIENT = BRAND.supportEmail;
const allowedOrigin = Deno.env.get("STAYHALO_ALLOWED_ORIGIN") || "";

export interface AdminHostSummary {
  host_name: string;
  email: string;
  phone_e164: string | null;
  registration_date: string;
  account_status: string;
  property_count: number;
  last_login: string | null;
}

export function corsHeaders(request: Request) {
  const origin = request.headers.get("origin");
  return {
    ...(origin && origin === allowedOrigin ? { "Access-Control-Allow-Origin": origin } : {}),
    "Access-Control-Allow-Headers": "authorization, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
    "Cache-Control": "no-store"
  };
}

export function jsonResponse(request: Request, body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(request), "Content-Type": "application/json" }
  });
}

export function preflightResponse(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && allowedOrigin && origin !== allowedOrigin) {
    return jsonResponse(request, { error: "Origin is not allowed." }, 403);
  }
  return new Response(null, { status: 204, headers: corsHeaders(request) });
}

export async function authenticateUser(request: Request) {
  const authorization = request.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  if (!match) return { response: jsonResponse(request, { error: "Authentication required." }, 401) };

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) {
    console.error("Missing Supabase Edge Function configuration.");
    return { response: jsonResponse(request, { error: "Server configuration is incomplete." }, 500) };
  }

  const userClient = createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${match[1]}` } },
    auth: { autoRefreshToken: false, persistSession: false }
  });
  const { data: userResult, error: userError } = await userClient.auth.getUser(match[1]);
  if (userError || !userResult.user) {
    return { response: jsonResponse(request, { error: "Your session is invalid or expired." }, 401) };
  }
  return {
    token: match[1],
    user: userResult.user,
    userClient,
    adminClient: createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false }
    })
  };
}

export async function authorizeAdmin(request: Request) {
  const authentication = await authenticateUser(request);
  if ("response" in authentication) return authentication;
  const { user, userClient, adminClient } = authentication;
  const { data: isAdmin, error: roleError } = await userClient.rpc("is_current_user_admin");
  if (roleError) {
    console.error("Could not verify the Elora Stay administrator role.", roleError.message);
    return { response: jsonResponse(request, { error: "Administrator access could not be verified." }, 500) };
  }
  if (isAdmin !== true) {
    return { response: jsonResponse(request, { error: "Administrator access required." }, 403) };
  }

  return {
    userId: user.id,
    userClient,
    adminClient
  };
}

export async function loadHostSummary(adminClient: ReturnType<typeof createClient>) {
  const pageSize = 500;
  const hosts: AdminHostSummary[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await adminClient.rpc("admin_host_summary", {
      p_offset: offset,
      p_limit: pageSize
    });
    if (error) {
      console.error("Could not load the Elora Stay administrator host summary.", error.message);
      throw new Error("Could not load administrator data.");
    }
    if (!Array.isArray(data)) throw new Error("Administrator summary returned invalid data.");
    hosts.push(...data);
    if (hosts.length > 10000) {
      throw new Error("Administrator export exceeds the current 10,000-account safety limit.");
    }
    if (data.length < pageSize) break;
  }
  return hosts;
}

export function logAdminExport(
  adminClient: ReturnType<typeof createClient>,
  input: {
    actorId: string;
    action: "download" | "email" | "email_download";
    hostCount: number;
    targetEmail: string | null;
    succeeded: boolean;
    providerReference?: string | null;
  }
) {
  return adminClient.rpc("record_admin_export", {
    p_actor_id: input.actorId,
    p_action: input.action,
    p_host_count: input.hostCount,
    p_target_email: input.targetEmail,
    p_succeeded: input.succeeded,
    p_provider_reference: input.providerReference || null
  });
}

export function bytesToHex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
