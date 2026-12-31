# Café Hotspot online ordering

## Automatic delivery distance and secure delivery submission (Cloudflare Pages)

Pages Functions must be deployed from these exact paths:

- `functions/api/delivery-distance.js` → `POST /api/delivery-distance`
- `functions/api/submit-order.js` → `POST /api/submit-order`

### Cloudflare Pages environment secrets

Add these encrypted secrets to the **Preview** environment first (and later Production only after successful testing):

- `GOOGLE_MAPS_API_KEY` — Google Routes API key.
- `DELIVERY_QUOTE_SECRET` — a long random secret used to sign delivery quotes. Use a different value from all other passwords/keys.
- `SUPABASE_URL` — `https://yxjfzhpjzlbkrhxrecuc.supabase.co`
- `SUPABASE_SERVICE_ROLE_KEY` — Supabase service-role key. Never put this in frontend HTML, GitHub, or a public variable.

Do not paste secrets into chat or commit them to GitHub.

### Database migration

After the Preview environment secrets are configured and the preview functions deploy, review and apply:

`supabase/migrations/20261231120000_secure_customer_delivery.sql`

This keeps the existing bill numbering and bill-clubbing workflow. Dine-in and pickup continue to call the existing RPC from the browser. New arbitrary-address delivery must pass through the signed-quote Cloudflare endpoint. The existing approved-cottage delivery path remains available to the current live branch during testing, so deploying this migration does not break its delivery flow.

### Delivery rules

- Café origin: 11.4075587, 76.7098686.
- Road-distance fee slabs: up to 1 km ₹30; 2 km ₹50; 3 km ₹70; 4 km ₹90; 5 km ₹110; 6 km ₹120; 8 km ₹140; 10 km ₹160.
- More than 10 km requires a separate quote.
- Quotes expire after 10 minutes.
- Staff delivery address and Google Maps navigation link are saved in `customer_orders.items` JSONB.
- Delivery finance remains in the existing owner-only `delivery_finance` table.

The Google Maps Demo Key is for testing only. Replace it with a properly configured production Routes API key before enabling real customer delivery.
