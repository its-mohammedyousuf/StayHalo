import { createClient } from "npm:@supabase/supabase-js@2";
import { createHostWorkbook } from "../_shared/xlsx.js";
import { bytesToHex, loadHostSummary, logAdminExport } from "../_shared/admin.ts";

const encoder = new TextEncoder();

async function hashToken(token: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(token)));
}

Deno.serve(async (request: Request) => {
  if (request.method !== "GET") return new Response("Method not allowed.", { status: 405 });
  const token = new URL(request.url).searchParams.get("token") || "";
  if (!/^[0-9a-f]{64}$/.test(token)) {
    return new Response("This secure download link is invalid or expired.", { status: 410 });
  }

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) {
    console.error("Missing Supabase download function configuration.");
    return new Response("Secure download is temporarily unavailable.", { status: 500 });
  }
  const adminClient = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false }
  });
  const tokenHash = await hashToken(token);
  const { data: consumed, error: consumeError } = await adminClient.rpc("consume_admin_export_link", {
    p_token_hash: `\\x${bytesToHex(tokenHash)}`
  });
  if (consumeError) {
    console.error("Could not consume secure export link.", consumeError.message);
    return new Response("Secure download is temporarily unavailable.", { status: 500 });
  }
  const link = Array.isArray(consumed) ? consumed[0] : null;
  if (!link?.actor_id) {
    return new Response("This secure download link is invalid, expired, or already used.", { status: 410 });
  }

  try {
    const hosts = await loadHostSummary(adminClient);
    const workbook = createHostWorkbook(hosts);
    const { error: auditError } = await logAdminExport(adminClient, {
      actorId: link.actor_id,
      action: "email_download",
      hostCount: hosts.length,
      targetEmail: null,
      succeeded: true
    });
    if (auditError) throw new Error("Download audit could not be saved.");
    const dateStamp = new Date().toISOString().slice(0, 10);
    return new Response(workbook, {
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="elora-stay-hosts-${dateStamp}.xlsx"`,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer"
      }
    });
  } catch (error) {
    console.error("Secure host export download failed.", error);
    await logAdminExport(adminClient, {
      actorId: link.actor_id,
      action: "email_download",
      hostCount: 0,
      targetEmail: null,
      succeeded: false
    });
    return new Response("Secure download failed. Request a new link.", { status: 500 });
  }
});
