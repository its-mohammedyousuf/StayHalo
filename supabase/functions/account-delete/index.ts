import { authenticateUser, jsonResponse, preflightResponse } from "../_shared/admin.ts";

function readAuthTime(token: string) {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(atob(base64));
    return Number.isFinite(claims.auth_time) ? Number(claims.auth_time) : null;
  } catch {
    return null;
  }
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return preflightResponse(request);
  if (request.method !== "POST") return jsonResponse(request, { error: "Method not allowed." }, 405);
  const allowedOrigin = Deno.env.get("STAYHALO_ALLOWED_ORIGIN") || "";
  const origin = request.headers.get("origin");
  if (origin && allowedOrigin && origin !== allowedOrigin) {
    return jsonResponse(request, { error: "Origin is not allowed." }, 403);
  }

  const authentication = await authenticateUser(request);
  if ("response" in authentication) return authentication.response;
  let confirmationEmail = "";
  try {
    const body = await request.json();
    confirmationEmail = typeof body?.confirmationEmail === "string" ? body.confirmationEmail.trim().toLowerCase() : "";
  } catch {
    return jsonResponse(request, { error: "Confirm your account email before continuing." }, 400);
  }
  if (!authentication.user.email
    || confirmationEmail !== authentication.user.email.trim().toLowerCase()) {
    return jsonResponse(request, { error: "The confirmation email does not match your account." }, 400);
  }

  const authTime = readAuthTime(authentication.token);
  const now = Math.floor(Date.now() / 1000);
  if (!authTime || authTime > now + 60 || now - authTime > 15 * 60) {
    return jsonResponse(request, {
      error: "For safety, sign out and sign in again before deleting your account."
    }, 403);
  }

  const { data: auditId, error: auditError } = await authentication.adminClient.rpc("create_account_deletion_audit");
  if (auditError || typeof auditId !== "string") {
    console.error("Could not begin Elora Stay account deletion audit.", auditError?.message);
    return jsonResponse(request, { error: "Account deletion could not be started." }, 500);
  }
  const { error: deleteError } = await authentication.adminClient.auth.admin.deleteUser(authentication.user.id);
  const { error: finishError } = await authentication.adminClient.rpc("finish_account_deletion_audit", {
    p_audit_id: auditId,
    p_succeeded: !deleteError
  });
  if (finishError) {
    console.error("Could not finish Elora Stay account deletion audit.", finishError.message);
  }
  if (deleteError) {
    console.error("Elora Stay account deletion failed.", deleteError.message);
    return jsonResponse(request, { error: "Account deletion failed. Your account has not been confirmed as deleted." }, 502);
  }
  return jsonResponse(request, finishError
    ? {
      deleted: true,
      message: "Account, host profile, and associated properties were deleted.",
      warning: "The deletion completed, but its final audit status could not be recorded."
    }
    : {
      deleted: true,
      message: "Account, host profile, and associated properties were deleted."
    });
});
