
// Cloudflare Pages Function: POST /api/delivery-distance
const CAFE_HOTSPOT = {
  latitude: 11.4075587,
  longitude: 76.7098686
};

export async function onRequestPost({ request, env }) {
  try {
    if (!env.GOOGLE_MAPS_API_KEY) {
      return json({ success: false, message: "Delivery distance service is not configured yet." }, 503);
    }

    if (!env.DELIVERY_QUOTE_SECRET) {
      return json({ success: false, message: "Delivery quote signing is not configured yet." }, 503);
    }

    const body = await request.json();
    const latitude = Number(body?.latitude);
    const longitude = Number(body?.longitude);
    const address = String(body?.address || '').trim();
    const googleMapsUrl = String(body?.googleMapsUrl || '').trim();

    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
        latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
      return json({ success: false, message: "A valid delivery location pin is required." }, 400);
    }

    if (address.length < 8 || address.length > 300) {
      return json({ success: false, message: "Please enter a valid delivery address." }, 400);
    }

    if (!isAllowedMapsUrl(googleMapsUrl)) {
      return json({ success: false, message: "Please provide a valid Google Maps location link." }, 400);
    }

    const linkedCoordinates = coordinatesFromMapsUrl(googleMapsUrl);
    if (!linkedCoordinates ||
        Math.abs(linkedCoordinates.latitude - latitude) > 0.0005 ||
        Math.abs(linkedCoordinates.longitude - longitude) > 0.0005) {
      return json({ success: false, message: "The Google Maps link and location coordinates do not match. Please select the pin again." }, 400);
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
            location: { latLng: { latitude, longitude } }
          },
          travelMode: "DRIVE",
          routingPreference: "TRAFFIC_UNAWARE"
        })
      }
    );

    const result = await googleResponse.json().catch(() => ({}));

    if (!googleResponse.ok) {
      console.error("Google Routes API returned status", googleResponse.status, result?.error?.status || "");
      return json({ success: false, message: "Google Maps could not calculate this route. Please check the pin and try again." }, 502);
    }

    const route = result?.routes?.[0];
    if (!route || !Number.isFinite(Number(route.distanceMeters))) {
      return json({ success: false, message: "No drivable route was found for this location." }, 422);
    }

   const distanceMeters = Number(route.distanceMeters);
const durationSeconds = Number.parseInt(String(route.duration || "0s").replace(/s$/, ""), 10) || 0;

// Apply 20% buffer only for customer delivery-fee calculation.
const oneWayKm = distanceMeters / 1000;
const adjustedOneWayKm = oneWayKm * 1.20;
const adjustedDistanceMeters = Math.ceil(distanceMeters * 1.20);

const fee = deliveryFeeFor(adjustedOneWayKm);

    if (fee === null) {
      return json({ success: false, message: "This location is beyond our 10 km automatic delivery range. Please contact Café Hotspot for a separate quote." }, 422);
    }

    const now = Date.now();
    const quote = {
      address,
      googleMapsUrl,
      latitude,
      longitude,
      distanceMeters,
      adjustedDistanceMeters,
      durationSeconds,
      fee,
      issuedAt: now,
      expiresAt: now + 10 * 60 * 1000
    };

    const token = await signQuote(quote, env.DELIVERY_QUOTE_SECRET);
    return json({
  success: true,
  distanceMeters,
  adjustedDistanceMeters,
  durationSeconds,
  fee,
  token,
  expiresAt: quote.expiresAt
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

function deliveryFeeFor(oneWayKm) {
  if (oneWayKm <= 0) return null;
  if (oneWayKm <= 1) return 30;
  if (oneWayKm <= 2) return 50;
  if (oneWayKm <= 3) return 70;
  if (oneWayKm <= 4) return 90;
  if (oneWayKm <= 5) return 110;
  if (oneWayKm <= 6) return 120;
  if (oneWayKm <= 8) return 140;
  if (oneWayKm <= 10) return 160;
  return null;
}

function isAllowedMapsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && [
      'maps.app.goo.gl', 'maps.google.com', 'www.google.com', 'google.com',
      'goo.gl', 'share.google'
    ].includes(url.hostname.toLowerCase());
  } catch (_) {
    return false;
  }
}

async function signQuote(payload, secret) {
  const encoded = base64url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(encoded)
  );
  return encoded + '.' + base64url(new Uint8Array(signature));
}

function base64url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function coordinatesFromMapsUrl(value) {
  const patterns = [
    // Actual destination coordinates FIRST; camera centre comes second.
    /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/,
    /@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/,
    /[?&](?:q|query|destination)=(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/i
  ];

  for (const pattern of patterns) {
    const match = String(value).match(pattern);
    if (match) {
      return {
        latitude: Number(match[1]),
        longitude: Number(match[2])
      };
    }
  }

  return null;
}
