// Cloudflare Pages Function: POST /api/delivery-distance
// The Google Maps API key is read from the encrypted Pages environment secret.
const CAFE_HOTSPOT = {
  latitude: 11.4075587,
  longitude: 76.7098686
};

export async function onRequestPost({ request, env }) {
  try {
    if (!env.GOOGLE_MAPS_API_KEY) {
      return json({ success: false, message: "Delivery distance service is not configured yet." }, 503);
    }

    const body = await request.json();
    const latitude = Number(body?.latitude);
    const longitude = Number(body?.longitude);

    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
        latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
      return json({ success: false, message: "A valid delivery location pin is required." }, 400);
    }

    const googleResponse = await fetch(
      "https://routes.googleapis.com/directions/v2:computeRoutes",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": env.GOOGLE_MAPS_API_KEY,
          "X-Goog-FieldMask": "routes.distanceMeters,routes.duration"
        },
        body: JSON.stringify({
          origin: {
            location: {
              latLng: {
                latitude: CAFE_HOTSPOT.latitude,
                longitude: CAFE_HOTSPOT.longitude
              }
            }
          },
          destination: {
            location: {
              latLng: { latitude, longitude }
            }
          },
          travelMode: "DRIVE",
          routingPreference: "TRAFFIC_UNAWARE"
        })
      }
    );

    const result = await googleResponse.json().catch(() => ({}));
    if (!googleResponse.ok) {
      // Do not expose Google's response or API key details to the customer.
      console.error("Google Routes API returned status", googleResponse.status, result?.error?.status || "");
      return json({ success: false, message: "Google Maps could not calculate this route. Please check the pin and try again." }, 502);
    }

    const route = result?.routes?.[0];
    if (!route || !Number.isFinite(Number(route.distanceMeters))) {
      return json({ success: false, message: "No drivable route was found for this location." }, 422);
    }

    const durationSeconds = Number.parseInt(String(route.duration || "0s").replace(/s$/, ""), 10) || 0;
    return json({
      success: true,
      distanceMeters: Number(route.distanceMeters),
      durationSeconds
    });
  } catch (error) {
    console.error("Delivery distance function failed:", error);
    return json({ success: false, message: "Unable to calculate delivery distance right now. Please try again." }, 500);
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}
