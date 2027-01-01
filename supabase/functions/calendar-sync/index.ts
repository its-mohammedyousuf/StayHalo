import { createClient } from "npm:@supabase/supabase-js@2";
import {
  fetchCalendarEvents,
  nextCalendarStay,
  validateCalendarUrl
} from "../_shared/calendar.js";

const allowedPlatforms = new Set(["Booking.com", "Airbnb", "Agoda", "Vrbo", "Other"]);
const allowedOrigin = Deno.env.get("STAYHALO_ALLOWED_ORIGIN") || "";

function corsHeaders(request: Request) {
  const origin = request.headers.get("origin");
  return {
    ...(origin && origin === allowedOrigin ? { "Access-Control-Allow-Origin": origin } : {}),
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Cache-Control": "no-store",
    "Vary": "Origin"
  };
}

function jsonResponse(request: Request, body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(request), "Content-Type": "application/json" }
  });
}

function getClient(request: Request) {
  const authorization = request.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!match) return { error: "Authentication required.", status: 401 as const };
  if (!url || !anonKey) {
    console.error("Missing StayHalo calendar function configuration.");
    return { error: "Calendar service configuration is incomplete.", status: 500 as const };
  }
  return {
    client: createClient(url, anonKey, {
      global: { headers: { Authorization: `Bearer ${match[1]}` } },
      auth: { autoRefreshToken: false, persistSession: false }
    }),
    token: match[1]
  };
}

async function loadFeedSummaries(client: ReturnType<typeof createClient>, ownerId: string, propertyId: string) {
  const { data, error } = await client
    .from("calendar_feeds")
    .select("id,platform,name,last_synced_at,last_status,last_error")
    .eq("owner_id", ownerId)
    .eq("property_id", propertyId)
    .order("created_at", { ascending: true });
  if (error) throw new Error("Calendar feeds could not be loaded.");
  return (data || []).map((feed) => ({
    id: feed.id,
    platform: feed.platform,
    name: feed.name,
    lastSyncedAt: feed.last_synced_at,
    lastStatus: feed.last_status,
    lastError: feed.last_error
  }));
}

async function requireOwnedProperty(
  client: ReturnType<typeof createClient>,
  ownerId: string,
  propertyId: string
) {
  const { data, error } = await client
    .from("properties")
    .select("id")
    .eq("id", propertyId)
    .eq("owner_id", ownerId)
    .maybeSingle();
  if (error) throw new Error("The selected property could not be checked.");
  if (!data) return false;
  return true;
}

async function syncProperty(
  client: ReturnType<typeof createClient>,
  ownerId: string,
  propertyId: string
) {
  const { data: feeds, error: feedError } = await client
    .from("calendar_feeds")
    .select("id,platform,url")
    .eq("owner_id", ownerId)
    .eq("property_id", propertyId)
    .order("created_at", { ascending: true });
  if (feedError) throw new Error("Calendar feeds could not be loaded.");

  const fetchedEvents = [];
  let successfulFeeds = 0;
  for (const feed of feeds || []) {
    let status = "Connected";
    let lastError = "";
    try {
      const url = validateCalendarUrl(
        feed.platform,
        feed.url,
        (Deno.env.get("STAYHALO_CALENDAR_HOSTS") || "").split(",")
      );
      fetchedEvents.push(...await fetchCalendarEvents(url, feed.platform));
      successfulFeeds += 1;
    } catch (error) {
      status = "Needs attention";
      lastError = error instanceof Error ? error.message.slice(0, 500) : "The calendar feed could not be read.";
    }

    const { error: updateError } = await client
      .from("calendar_feeds")
      .update({
        last_synced_at: new Date().toISOString(),
        last_status: status,
        last_error: lastError
      })
      .eq("id", feed.id)
      .eq("owner_id", ownerId)
      .eq("property_id", propertyId);
    if (updateError) throw new Error("Calendar status could not be saved.");
  }

  let updated = false;
  if (successfulFeeds > 0) {
    const today = new Date().toISOString().slice(0, 10);
    const stay = nextCalendarStay(fetchedEvents, today);
    const { error } = await client.rpc("apply_calendar_stay", {
      p_property_id: propertyId,
      p_guest_name: stay?.name || "Guest",
      p_check_in: stay?.checkInDate || null,
      p_check_out: stay?.checkOutDate || null,
      p_source: stay?.source || "Calendar"
    });
    if (error) throw new Error("The next guest stay could not be saved.");
    updated = Boolean(stay);
  }

  return {
    updated,
    successfulFeeds,
    feeds: await loadFeedSummaries(client, ownerId, propertyId)
  };
}

Deno.serve(async (request: Request) => {
  const origin = request.headers.get("origin");
  if (origin && (!allowedOrigin || origin !== allowedOrigin)) {
    return jsonResponse(request, { error: "Origin is not allowed." }, 403);
  }
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }
  if (request.method !== "POST") {
    return jsonResponse(request, { error: "Method not allowed." }, 405);
  }

  const authentication = getClient(request);
  if ("error" in authentication) {
    return jsonResponse(request, { error: authentication.error }, authentication.status);
  }
  const { data: userResult, error: userError } = await authentication.client.auth.getUser(authentication.token);
  if (userError || !userResult.user) {
    return jsonResponse(request, { error: "Your session is invalid or expired." }, 401);
  }
  const ownerId = userResult.user.id;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(request, { error: "A valid calendar action is required." }, 400);
  }
  const action = body?.action;
  const propertyId = typeof body?.propertyId === "string" ? body.propertyId : "";
  if (!["list", "add", "sync", "delete"].includes(String(action)) || !propertyId) {
    return jsonResponse(request, { error: "Choose a property and a valid calendar action." }, 400);
  }

  try {
    if (!await requireOwnedProperty(authentication.client, ownerId, propertyId)) {
      return jsonResponse(request, { error: "The selected property was not found." }, 404);
    }

    if (action === "list") {
      return jsonResponse(request, { feeds: await loadFeedSummaries(authentication.client, ownerId, propertyId) });
    }

    if (action === "add") {
      const platform = typeof body.platform === "string" ? body.platform : "";
      const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!allowedPlatforms.has(platform) || !rawUrl || rawUrl.length > 4096 || name.length > 80) {
        return jsonResponse(request, { error: "Choose a supported platform and valid calendar URL." }, 400);
      }
      let url: URL;
      try {
        url = validateCalendarUrl(
          platform,
          rawUrl,
          (Deno.env.get("STAYHALO_CALENDAR_HOSTS") || "").split(",")
        );
      } catch (error) {
        return jsonResponse(request, { error: error instanceof Error ? error.message : "The calendar URL is invalid." }, 400);
      }
      const { error } = await authentication.client.from("calendar_feeds").insert({
        owner_id: ownerId,
        property_id: propertyId,
        platform,
        name: name || platform,
        url: url.href,
        last_status: "Syncing",
        last_error: ""
      });
      if (error) throw new Error("The calendar feed could not be saved.");
      const result = await syncProperty(authentication.client, ownerId, propertyId);
      return jsonResponse(request, {
        ...result,
        message: result.updated
          ? "Calendar connected and next stay imported."
          : "Calendar saved; no upcoming reservation was found."
      }, 201);
    }

    if (action === "sync") {
      return jsonResponse(request, await syncProperty(authentication.client, ownerId, propertyId));
    }

    const feedId = typeof body.feedId === "string" ? body.feedId : "";
    if (!feedId) return jsonResponse(request, { error: "Choose a calendar feed to remove." }, 400);
    const { data: removed, error } = await authentication.client
      .from("calendar_feeds")
      .delete()
      .eq("id", feedId)
      .eq("owner_id", ownerId)
      .eq("property_id", propertyId)
      .select("id");
    if (error) throw new Error("The calendar feed could not be removed.");
    if (!removed?.length) return jsonResponse(request, { error: "Calendar feed not found." }, 404);
    return jsonResponse(request, { feeds: await loadFeedSummaries(authentication.client, ownerId, propertyId) });
  } catch (error) {
    console.error("StayHalo cloud calendar operation failed.", error);
    return jsonResponse(request, {
      error: error instanceof Error ? error.message : "Calendar operation failed."
    }, 500);
  }
});
