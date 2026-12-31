# cafe-hotspot-menu
Cafe Hotsppot Online Menu


## Automatic delivery distance (Cloudflare Pages)

- The Pages Function is `functions/api/delivery-distance.js` and is served at `POST /api/delivery-distance`.
- It reads the encrypted Cloudflare Pages secret `GOOGLE_MAPS_API_KEY`.
- The café origin is fixed to Café Hotspot: 11.4075587, 76.7098686.
- The customer page accepts a full Google Maps URL with coordinates or browser geolocation.
- Deploy this change to a Cloudflare Pages preview first. Do not publish it to the production branch until the preview test succeeds.
- The Google Demo Key is for testing only. Replace it with a properly restricted production Routes API key before enabling this for real customer orders.
