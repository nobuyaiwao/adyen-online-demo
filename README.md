# Adyen Payment Demo

Static Adyen Checkout demos with a zero-dependency Node.js server that proxies
Checkout API calls to Adyen.

## Requirements

- Node.js 20 or later
- An Adyen API key, client key, and merchant account

## Run locally

1. Create a `.env` file:

   ```dotenv
   ADYEN_ENVIRONMENT=test
   ADYEN_API_KEY=your_adyen_api_key
   ADYEN_CLIENT_KEY=your_adyen_client_key
   ADYEN_MERCHANT_ACCOUNT=your_merchant_account
   API_VERSION=v71
   PORT=3000
   ```

   For live payments, set `ADYEN_ENVIRONMENT=live` and provide
   `ENDPOINT_PREFIX`.

2. Start the application:

   ```bash
   node --env-file=.env server.js
   ```

   Open http://localhost:3000.

## Advanced Drop-in checkout

`/dropin-advanced/` uses Adyen Web 6.50.0 with SRI, an enforced checkout-only
CSP, and guarded Advanced flow callbacks. The server selects the CDN origin
from `ADYEN_ENVIRONMENT` when it serves this page.

This page creates a short-lived, in-memory demo order on the server before
mounting Drop-in. Its price is fixed at JPY 100, country JP. The server generates
the reference and uses `PUBLIC_ORIGIN` (default `http://localhost:3000`) for the
return URL. Set `PUBLIC_ORIGIN` to your public HTTPS origin when deployed, or
to your local origin if you change the port. Price and return URL inputs are
read-only. Payment data goes through `/api/dropin-advanced/payments`, which
allowlists SDK fields and checks the method against the order's Adyen response.
Other demos retain their existing proxy routes.

These are demo orders, not a production order store or authenticated shopper
identity. For production, use persisted orders belonging to the signed-in
shopper, server-controlled shopper/recurring settings, and payment idempotency.
Restarting this server expires its demo orders.

Run `npm test` and `npm run lint`. Review Adyen Web updates at least every six
months, including release notes and refreshed SRI hashes. After deployment,
rescan the page and test cards, redirects, 3DS, and enabled wallets. Review CSP
violations for any additional payment-method script origins before authorizing
them. The broad frame allowance follows Adyen's guidance for issuer 3DS frames;
inline styles are allowed for SDK and demo styling, but inline scripts are not.

## Heroku

This repository needs no npm dependencies. Heroku detects the Node.js runtime
from `package.json` and runs `web: node server.js` from the `Procfile`.

Set the required environment variables as Heroku config vars:

```bash
heroku config:set ADYEN_ENVIRONMENT=test
heroku config:set ADYEN_API_KEY=your_adyen_api_key
heroku config:set ADYEN_CLIENT_KEY=your_adyen_client_key
heroku config:set ADYEN_MERCHANT_ACCOUNT=your_merchant_account
```

To run the Procfile locally with the Heroku CLI:

```bash
heroku local web -p 3000
```

Use publicly valid HTTPS for payment redirects and Apple Pay domain verification.
