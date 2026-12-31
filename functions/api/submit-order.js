// Secure delivery order submission. The service-role key and quote secret stay server-side.
export async function onRequestPost({ request, env }) {
  try {
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !env.DELIVERY_QUOTE_SECRET) {
      return json({ success: false, message: 'Secure delivery submission is not configured yet.' }, 503);
    }

    const body = await request.json();
    const quote = await verifyQuote(body?.quoteToken, env.DELIVERY_QUOTE_SECRET);
    if (!quote) return json({ success: false, message: 'Your delivery quote is invalid or expired. Please calculate it again.' }, 400);

    const name = String(body?.customerName || '').trim();
    const phone = String(body?.customerPhone || '').trim();
    const order = body?.items;
    if (!name || name.length > 120) return json({ success: false, message: 'Please enter a valid customer name.' }, 400);
    if (!/^91[6-9]\d{9}$/.test(phone.replace(/\D/g, ''))) return json({ success: false, message: 'Please enter a valid Indian phone number.' }, 400);
    if (!order || typeof order !== 'object' || !Array.isArray(order.lines) || order.lines.length === 0) {
      return json({ success: false, message: 'Your cart is empty or invalid.' }, 400);
    }

    const address = String(order.delivery_address || '').trim();
    const mapsUrl = String(order.google_maps_url || '').trim();
    if (address !== quote.address || mapsUrl !== quote.googleMapsUrl) {
      return json({ success: false, message: 'Your delivery address or pin changed. Please calculate the delivery fee again.' }, 400);
    }

    const subtotal = Number(order.subtotal);
    const gst = Number(order.gst);
    if (!Number.isFinite(subtotal) || subtotal < 0 || !Number.isFinite(gst) || gst < 0) {
      return json({ success: false, message: 'The cart total is invalid. Please refresh and try again.' }, 400);
    }

    // Never trust the distance, fee, coordinates or total supplied by the browser.
    const oneWayKm = quote.distanceMeters / 1000;
    const roundTripKm = oneWayKm * 2;
    const trustedItems = {
      ...order,
      order_type: 'delivery',
      delivery_address: quote.address,
      delivery_latitude: quote.latitude,
      delivery_longitude: quote.longitude,
      delivery_one_way_km: oneWayKm,
      delivery_round_trip_km: roundTripKm,
      delivery_fee: quote.fee,
      google_maps_url: quote.googleMapsUrl,
      subtotal,
      gst
    };
    const total = Math.round(subtotal + gst) + quote.fee;

    const response = await fetch(env.SUPABASE_URL.replace(/\/$/, '') + '/rest/v1/rpc/submit_cafe_order', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': env.SUPABASE_SERVICE_ROLE_KEY,
        'Authorization': 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY
      },
      body: JSON.stringify({
        p_customer_name: name,
        p_customer_phone: phone,
        p_items: trustedItems,
        p_total_amount: total,
        p_order_type: 'delivery'
      })
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      console.error('Supabase delivery order RPC failed:', response.status, data?.message || data?.code || '');
      return json({ success: false, message: data?.message || 'We could not save your delivery order. Please try again.' }, 502);
    }
    return json(data || { success: false, message: 'No response received from order service.' });
  } catch (error) {
    console.error('Secure delivery submission failed:', error);
    return json({ success: false, message: 'We could not submit your delivery order. Please try again.' }, 500);
  }
}

async function verifyQuote(token, secret) {
  if (typeof token !== 'string' || token.length > 5000) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']
  );
  let signature;
  try { signature = fromBase64url(parts[1]); } catch (_) { return null; }
  const valid = await crypto.subtle.verify('HMAC', key, signature, new TextEncoder().encode(parts[0]));
  if (!valid) return null;
  let payload;
  try { payload = JSON.parse(new TextDecoder().decode(fromBase64url(parts[0]))); } catch (_) { return null; }
  const now = Date.now();
  if (!payload || !Number.isFinite(payload.expiresAt) || payload.expiresAt < now ||
      !Number.isFinite(payload.issuedAt) || payload.issuedAt > now + 60000 ||
      payload.expiresAt - payload.issuedAt !== 600000 ||
      !Number.isFinite(payload.distanceMeters) || payload.distanceMeters <= 0 || payload.distanceMeters > 10000 ||
      !Number.isFinite(payload.latitude) || !Number.isFinite(payload.longitude) ||
      typeof payload.address !== 'string' || typeof payload.googleMapsUrl !== 'string' ||
      !Number.isFinite(payload.fee)) return null;
  const expectedAdjustedDistanceMeters = Math.ceil(payload.distanceMeters * 1.20);

if (
  !Number.isFinite(payload.adjustedDistanceMeters) ||
  payload.adjustedDistanceMeters !== expectedAdjustedDistanceMeters
) return null;

const expectedFee = feeFor(payload.adjustedDistanceMeters / 1000);
  if (expectedFee === null || expectedFee !== payload.fee) return null;
  return payload;
}
function feeFor(km) {
  if (km <= 0) return null;
  if (km <= 1) return 30;
  if (km <= 2) return 50;
  if (km <= 3) return 70;
  if (km <= 4) return 90;
  if (km <= 5) return 110;
  if (km <= 6) return 120;
  if (km <= 8) return 140;
  if (km <= 10) return 160;
  return null;
}
function fromBase64url(value) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}
function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}
