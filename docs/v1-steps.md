# mretail v1 steps

`backend` and `client` are separate repositories. Planning docs stay in `backend/docs` until the client repo needs its own.

Tick a box only when that step works against the running API or the running client.

## Stack

- API: NestJS and TypeScript. SQL migrations checked in. Queries go through `pg`, including `SELECT … FOR UPDATE`. No ORM.
- Local API: `http://localhost:4000/mretail/api` (`PORT=4000`, `BASE_PATH=mretail`). Auth UI keeps port 3000. Client origin: `http://localhost:5173`.
- Data: PostgreSQL. Schema in `v1-db.md`.
- Redis: rate limits only. Do not cache `/auth/verify` here.
- Client: React, TypeScript, Vite, React Router, TanStack Query. No Next.js. The browser prints invoices.
- Auth: Mahiruho Auth UI redirect and the shared session cookie. The API sends the access-cookie value as `Bearer` to `POST /auth/verify`. On `TOKEN_EXPIRED`, or when only the refresh cookie arrives (the browser drops the access cookie when the token expires), it forwards the cookie to `POST /auth/refresh-token` once. It does not read a Firebase token and it does not verify the Mirai JWT locally.

## Rate limits

Env-configured, enforced before feature work, backed by Redis.

- No session: 401, and 60 requests a minute per IP. Health is the only open route.
- Signed in, per auth user id: 300 requests a minute.
- Document post routes, per auth user id: 30 requests a minute.
- Key prefix: `mretail:rl:`.
- A request with a cookie from an IP already over the no-session limit gets 429 before the API calls auth.
- `TRUST_PROXY` is the number of proxy hops in front of the API, so the per-IP limit sees the client address. 0 locally.

## API

- [x] NestJS app, config from env, health check.
- [x] PostgreSQL connection and the first migration from `v1-db.md`. Shops, memberships, and per-shop units replace the single company row.
- [x] Posted-document triggers from `v1-db.md`.
- [x] Redis connection and the three rate limits.
- [x] Auth guard: `POST /auth/verify` with the access cookie, upsert `app_users`, reject a missing session.
- [x] CORS with credentials for the client origin.
- [x] Register this API and client origin in the Mahiruho Apps registry.
- [x] Company and units. A user creates a shop, becomes owner, and sees only that shop. Base units and the cash customer are created with the shop.
- [x] Products, with the service and batch checks. List supports search, filters, and pagination.
- [x] Customers and suppliers. Block a credit sale to the cash customer in the sale post.
- [x] Staff records, and an optional staff member on a sale invoice: set on the draft, name copied at post, `?staffId=` filter on the sale list.
- [x] Opening stock draft, post, and lot creation.
- [x] Purchase draft, post, one lot per line, draft payment posted with the bill.
- [x] Standalone payment against a posted bill, capped at due.
- [x] Debit note against one purchase bill, including qty 0.
- [x] Supplier credit applied on a later purchase.
- [x] Sale draft, lot allocation for products that do not track batches, GST override, tax mode, draft receipt posted with the invoice.
- [x] Cash-customer sale posts only when receipts cover the total.
- [x] Standalone receipt, credit note, and customer credit applied on a later sale.
- [x] Stock by product and by lot.
- [x] Customer balance and the documents behind it. Supplier balance the same way.
- [x] Read endpoints used by print for sale invoice, credit note, purchase bill, debit note, receipt, and payment.
- [x] Client support: dashboard summary, product `usedOnDocs` and stock summary, cash same-day credit, list search, date filters and due, lot expiry status and source document, editable document-series prefixes.
- [x] Create returns 201 and `POST .../{id}/post` returns 200. Unknown body fields return 400. Due, batch, and expiry checks run at draft save and again at post.

## Client

- [ ] Vite app, router, API client with `credentials: 'include'`.
- [ ] Send logged-out users to Auth UI with an absolute `redirect` back to this app.
- [ ] On 401, or auth `TOKEN_EXPIRED` that refresh does not clear, send the user to Auth UI again.
- [ ] Company, units, products, customers, suppliers, staff.
- [ ] Opening stock.
- [ ] Purchase bill, payment, debit note.
- [ ] Sale screen for retail and wholesale, including lot pick, allocation review, part payment, credit, and an optional staff pick.
- [ ] Receipt and credit note.
- [ ] Stock list. Customer balance. Supplier balance.
- [ ] Print sale invoice, credit note, purchase bill, and debit note with GSTIN, HSN, taxable value, and CGST, SGST, or IGST.

## Done when

A posted purchase increases a lot. A posted sale decreases that lot and charges that lot’s GST percent unless the line overrides it. A receipt and a payment change only the due. A credit note and a debit note point at the original line and move stock only when qty is above 0. The cash customer cannot leave a due. An uninvited Mahiruho user can sign in, create a shop as owner, and post in that shop. Rate limits answer over the cap with 429.
