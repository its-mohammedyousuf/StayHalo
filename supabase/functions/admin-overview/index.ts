import { authorizeAdmin, jsonResponse, preflightResponse, loadHostSummary } from "../_shared/admin.ts";

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return preflightResponse(request);
  if (request.method !== "POST") {
    return jsonResponse(request, { error: "Method not allowed." }, 405);
  }
  const origin = request.headers.get("origin");
  const allowedOrigin = Deno.env.get("STAYHALO_ALLOWED_ORIGIN") || "";
  if (origin && allowedOrigin && origin !== allowedOrigin) {
    return jsonResponse(request, { error: "Origin is not allowed." }, 403);
  }

  const authorization = await authorizeAdmin(request);
  if ("response" in authorization) return authorization.response;
  try {
    const hosts = await loadHostSummary(authorization.adminClient);
    const recentCutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const newRegistrations = hosts.filter((host) => {
      const timestamp = Date.parse(host.registration_date);
      return Number.isFinite(timestamp) && timestamp >= recentCutoff;
    }).length;
    const propertyCount = hosts.reduce((total, host) => total + Number(host.property_count || 0), 0);
    return jsonResponse(request, {
      totals: {
        hostCount: hosts.length,
        propertyCount,
        newRegistrations
      },
      hosts
    });
  } catch (error) {
    console.error("Could not build the Elora Stay administrator overview.", error);
    return jsonResponse(request, { error: "Administrator overview is temporarily unavailable." }, 500);
  }
});
