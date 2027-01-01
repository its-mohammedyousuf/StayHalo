import { createHostWorkbook } from "../_shared/xlsx.js";
import { BRAND } from "../_shared/branding.js";
import {
  authorizeAdmin,
  bytesToHex,
  corsHeaders,
  EXPORT_RECIPIENT,
  jsonResponse,
  loadHostSummary,
  logAdminExport,
  preflightResponse,
  type AdminHostSummary
} from "../_shared/admin.ts";

const encoder = new TextEncoder();

async function hashToken(token: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(token)));
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return preflightResponse(request);
  if (request.method !== "POST") return jsonResponse(request, { error: "Method not allowed." }, 405);
  const allowedOrigin = Deno.env.get("STAYHALO_ALLOWED_ORIGIN") || "";
  const origin = request.headers.get("origin");
  if (origin && allowedOrigin && origin !== allowedOrigin) {
    return jsonResponse(request, { error: "Origin is not allowed." }, 403);
  }

  const authorization = await authorizeAdmin(request);
  if ("response" in authorization) return authorization.response;
  let action: unknown;
  try {
    const body = await request.json();
    action = body?.action;
  } catch {
    return jsonResponse(request, { error: "A valid export action is required." }, 400);
  }
  if (action !== "download" && action !== "email") {
    return jsonResponse(request, { error: "Choose download or email." }, 400);
  }
  const resendKey = Deno.env.get("RESEND_API_KEY");
  const emailFrom = Deno.env.get("STAYHALO_EMAIL_FROM");
  if (action === "email" && (!resendKey || !emailFrom)) {
    const { error: auditError } = await logAdminExport(authorization.adminClient, {
      actorId: authorization.userId,
      action: "email",
      hostCount: 0,
      targetEmail: EXPORT_RECIPIENT,
      succeeded: false
    });
    if (auditError) {
      console.error("Could not audit the unconfigured email export request.", auditError.message);
      return jsonResponse(request, { error: "Email delivery is not configured and the request could not be audited." }, 500);
    }
    return jsonResponse(request, {
      error: "Secure email delivery is not configured. No export was sent."
    }, 503);
  }

  let hosts: AdminHostSummary[] = [];
  let auditRecorded = false;
  try {
    hosts = await loadHostSummary(authorization.adminClient);
    const workbook = createHostWorkbook(hosts);
    const dateStamp = new Date().toISOString().slice(0, 10);
    if (action === "download") {
      const { error } = await logAdminExport(authorization.adminClient, {
        actorId: authorization.userId,
        action: "download",
        hostCount: hosts.length,
        targetEmail: null,
        succeeded: true
      });
      if (error) throw new Error("Export audit could not be saved.");
      auditRecorded = true;
      return new Response(workbook, {
        headers: {
          ...corsHeaders(request),
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": `attachment; filename="${BRAND.shortName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-hosts-${dateStamp}.xlsx"`,
          "X-Content-Type-Options": "nosniff"
        }
      });
    }

    const { data: auditId, error: auditError } = await logAdminExport(authorization.adminClient, {
      actorId: authorization.userId,
      action: "email",
      hostCount: hosts.length,
      targetEmail: EXPORT_RECIPIENT,
      succeeded: false
    });
    if (auditError || typeof auditId !== "string") {
      throw new Error("Export audit could not be started.");
    }
    auditRecorded = true;

    const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
    const token = bytesToHex(tokenBytes);
    const tokenHash = await hashToken(token);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    const { error: linkError } = await authorization.adminClient.rpc("create_admin_export_link", {
      p_export_id: auditId,
      p_actor_id: authorization.userId,
      p_token_hash: `\\x${bytesToHex(tokenHash)}`,
      p_expires_at: expiresAt
    });
    if (linkError) throw new Error("Secure download link could not be created.");

    const downloadUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/admin-export-download?token=${token}`;
    let deliveryResponse: Response;
    try {
      deliveryResponse = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          from: emailFrom,
          to: [EXPORT_RECIPIENT],
          subject: `${BRAND.productName} administrator export — secure download`,
          html: `<p>Your requested ${BRAND.productName} host directory is ready.</p>
            <p><a href="${downloadUrl}">Download the XLSX export</a></p>
            <p>This link expires in 10 minutes and can be used once. If you did not request this export, ignore this email.</p>`
        })
      });
    } catch (error) {
      console.error("Elora Stay export email provider could not be reached.", error);
      await authorization.adminClient.rpc("revoke_admin_export_link", { p_export_id: auditId });
      await authorization.adminClient.rpc("complete_admin_export", {
        p_export_id: auditId,
        p_succeeded: false
      });
      return jsonResponse(request, { error: "Email delivery failed. No successful delivery was recorded." }, 502);
    }

    if (!deliveryResponse.ok) {
      console.error("Elora Stay export email provider rejected the request.", deliveryResponse.status);
      await authorization.adminClient.rpc("revoke_admin_export_link", { p_export_id: auditId });
      await authorization.adminClient.rpc("complete_admin_export", {
        p_export_id: auditId,
        p_succeeded: false
      });
      return jsonResponse(request, { error: "Email delivery failed. No successful delivery was recorded." }, 502);
    }
    const providerBody = await deliveryResponse.text();
    let providerResult: { id?: string } = {};
    try {
      providerResult = JSON.parse(providerBody);
    } catch {
      console.error("Email provider accepted the export request without a JSON response body.");
    }
    const { error: finishError } = await authorization.adminClient.rpc("complete_admin_export", {
      p_export_id: auditId,
      p_succeeded: true,
      p_provider_reference: typeof providerResult?.id === "string" ? providerResult.id : null
    });
    if (finishError) {
      console.error("Email was accepted, but export delivery audit completion failed.", finishError.message);
      await authorization.adminClient.rpc("revoke_admin_export_link", { p_export_id: auditId });
      return jsonResponse(request, {
        error: "The email provider accepted the message, but its audit record could not be completed. Check the provider before retrying."
      }, 502);
    }
    return jsonResponse(request, {
      message: `Secure download instructions were sent to ${EXPORT_RECIPIENT}. The link expires in 10 minutes.`
    });
  } catch (error) {
    console.error("Elora Stay administrator export failed.", error);
    if (!auditRecorded && (action === "download" || action === "email")) {
      const { error: auditError } = await logAdminExport(authorization.adminClient, {
        actorId: authorization.userId,
        action,
        hostCount: hosts.length,
        targetEmail: action === "email" ? EXPORT_RECIPIENT : null,
        succeeded: false
      });
      if (auditError) console.error("Could not record the failed administrator export.", auditError.message);
    }
    return jsonResponse(request, { error: "Export failed. No successful export was recorded." }, 500);
  }
});
