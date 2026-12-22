# mretail v1 requirements

A company is one shop and one GSTIN. A user may own more than one shop. Source of truth for behaviour. Database: `v1-db.md`. Build order and stack: `v1-steps.md`.

## Product

- Type is `physical` or `service`.
- Fields: name, SKU, base unit, default HSN, default GST %.
- GST slabs: 0, 5, 12, 18, 28.
- HSN is required on every product: HSN for goods, SAC for services, 4, 6, or 8 digits. An HSN override on an opening-stock or purchase line follows the same rule and cannot be blank.
- Physical product flags: track batch, track expiry. Each flag is independent.
- Batch number is required only when the product tracks batches. Expiry is required only when it tracks expiry.
- Service: no batch, no expiry, no stock. GST % comes from the product default.
- A service may carry a default price (`servicePrice`) that the counter screen fills into the line rate; the line rate can still be edited. It stays editable after the service is used. A physical product has no service price, and an unused service turned physical loses it.
- Once a product is used on a document, its type and base unit are fixed, and batch or expiry tracking cannot be turned on.

## Units

- `piece`, `kg`, and `ltr` are base units, created with the shop. Factor is 1.
- A derived unit belongs to one base unit and has a factor. `12 piece box` means 12 of `piece`.
- A product has one base unit. A line may use that base unit or one of its derived units.
- The line stores the unit, the quantity typed, and the factor. Stock moves by quantity × factor.

## Stock lot

Physical stock is held in lots, in the product base unit. On-hand of a product is the sum of its lot quantities.

A lot is created by a purchase line or by an opening-stock entry. A lot stores: product, batch number, expiry, qty on hand, cost, MRP, HSN, GST %.

- MRP is the printed maximum retail price, GST included. It is optional: loose items and lots made before v1.1 have none and are not capped.
- MRP is typed per line unit on the purchase or opening-stock line and kept on the lot per base unit to 4 decimals, so a box of 12 at ₹100 is 8.3333 a piece and 12 pieces still cap at ₹100.00.
- A purchase line's total after the line discount, its share of the bill discount, and GST cannot exceed qty × MRP. An opening-stock unit cost cannot exceed its MRP.
- A sale line's total after both discounts and GST cannot exceed its base qty × the lot MRP. This is checked at draft save and again at post.

- Same batch number bought twice stays two lots when cost, GST %, or expiry differ. Lots are never merged.
- Opening stock is a hand-entered lot with the same fields. It has no supplier and no payable.
- Sale never drives stock negative. Purchase return never drives a lot negative.
- Batch-tracked product: the user picks the lot. The screen suggests the nearest expiry.
- Product that does not track batches: the system allocates by nearest expiry, then oldest lot. Qty that spans lots becomes one invoice line per lot.
- A lot whose expiry is before the invoice date is never sold. Allocation skips it, a picked expired lot is rejected, and post checks again.

## Parties

- Supplier: name, phone, address, state, GSTIN.
- Customer: same fields. GSTIN is optional.
- A GSTIN must have a valid check character, needs a state, and its first two digits must equal the state code. This applies to suppliers, customers, and the company, on create and on edit.
- Walk-in sale uses a built-in cash customer and must be fully paid. A credit sale needs a named customer.
- The cash customer stays active and never has a GSTIN or state, so walk-in sales stay intra-state. Its name, phone, and address can be edited; posted invoices keep their own copy.
- A counter exchange is a walk-in sale paid partly with credit from a same-day credit note on the cash customer. Receipts plus that credit must equal the total.
- Missing customer state means intra-state, same as the shop.

## Staff

- A staff member is a record in the shop (name, phone, active), not a login. Active names are unique in the shop.
- A sale invoice can carry one staff member (optional). It is set, changed, or cleared on the draft only, and only an active staff member can be picked.
- Post refuses a draft whose staff member has been deactivated since; the user picks another or clears it. Post copies the staff name onto the invoice, so a later rename does not change posted invoices.
- A deactivated staff member stays on the invoices already posted. Staff are never deleted.
- v1 has no retagging after post. If it is added later, each change goes into an append-only history (invoice, old staff, new staff, who, when, reason), so any change can be traced and undone by a new change.

## Company

Legal name, address, state, GSTIN. State compared with the customer state chooses the tax split. Invoice number series and the default tax mode live on the shop.

- Document numbers are `PREFIX/FY/0001`. The owner can change a type's prefix for a financial year until the first document of that type posts in that year. A new year keeps the last prefix.
- Optional separate series for services (v1.3): when the shop turns it on, an all-service sale is numbered in its own series (default `SRV`) and a sale cannot mix physical products and services. Turning it off returns all sales to the invoice series; posted numbers never change.
- The shop can have one logo (PNG or JPEG, up to 512 KB and 2048 by 2048 pixels). Prints and PDF reports show the current logo.

- A signed-in user with no shop creates one and becomes its owner.
- The same user can create another shop. Each request names the shop, and the user must be a member of it.
- v1 writes one role, `owner`. Joining someone else's shop, and any other role, come later. The membership row already stores the role.

## Subscription (v1.4)

Each business pays for itself: ₹12,000 plus 18% GST a year, paid in advance, renewed by hand. A renewal adds a year after the current end, so no days are lost.

- A user's first business gets a free trial while trials are on (default 14 days). Later businesses start without one and must be paid for. Businesses that existed before v1.4 got 14 days from rollout.
- Without a running subscription (after any grace period) a business is read-only. Viewing, prints, reports and exports still work. Creating or changing records gives 402 `SUBSCRIPTION_REQUIRED`. Company details and billing stay open, so the owner can fix the GSTIN and pay. This only applies when the server has `BILLING_ENFORCED=true`.
- Seasonal offers apply by themselves in their window. Coupons are typed in. A coupon either stacks after the seasonal offer or competes with it, and the bigger saving wins. Coupons can be limited overall, per business, and to the first purchase.
- Payment is by Razorpay Checkout, or recorded by the platform admin for an offline payment. Every paid order gets a GST tax invoice from Mahiruho (`MRB/FY/0001`, SAC 998314): CGST and SGST when the business is in the seller's state, otherwise IGST. A free order (a 100% coupon or an admin comp) has no invoice.
- Platform admins are listed by Mahiruho user id. They set the trial, grace period and seller GST details, manage offers, activate or cancel a business by hand, and see all orders.

## Authentication

Mahiruho centralized auth (MCS). This app does not collect passwords and does not run its own login.

- The browser sends the user to Auth UI with `?redirect=` set to an absolute URL on this app.
- The session is the Mirai cookie on the shared parent domain. The API confirms it with `POST /auth/verify` and the access-cookie value. A 403 `TOKEN_EXPIRED` refreshes that cookie once.
- A Firebase ID token is not a session. This app does not verify Mirai JWTs locally.
- The auth `user_id` is the only user key stored here. Display name and email are copied from auth when a user first acts.
- There is no invite list. The first authenticated request creates the local user row. Shop access is the membership. Every posted document stores that `user_id`.

## Documents

Posted documents are immutable. A draft can be edited and deleted. Stock and balances move only on post. A posted document is reversed by a credit note or a debit note, not by editing. Each posted document stores the auth `user_id` of who posted it.

- A draft may be saved without lines. Post rejects a document with no lines.
- Rules that can be checked on the draft alone are checked at draft save and again at post: amount over the due, batch and expiry on tracked products, return qty and value caps. Post re-checks because other documents may have posted in between.
- A request body with a field the API does not know is rejected, so a misspelt field is never silently dropped.

| Document | Balance | Stock | GST |
|---|---|---|---|
| Sale invoice | Customer owes the unpaid part | Lot qty down | Output tax |
| Receipt | Customer pays one sale invoice | None | None |
| Credit note | Cuts what the customer owes | Lot qty up only when goods come back | Output tax down |
| Purchase bill | Shop owes the unpaid part | New lot | Input tax stored on the lot |
| Payment | Shop pays one purchase bill | None | None |
| Debit note | Cuts what the shop owes | That lot qty down | Input tax down |

- A credit sale is a sale invoice with a balance left. Receipts settle it, one or many.
- An invoice can be part-paid at the counter. The rest stays on credit.
- Receipt amount cannot exceed the remaining due on that invoice. Same rule for a payment against a purchase bill.
- Receipt and payment never change stock or GST.
- Mode is cash, UPI, card, or bank. Optional details: a reference (UTR, RRN, auth code, or bank reference) for anything but cash, a UPI ID for UPI, and the card's last 4 digits and network for card. Full card numbers, CVV, and expiry are never taken.

### Sale invoice

- One document for the counter and for wholesale. `sale type` is `retail` or `wholesale`.
- Retail defaults to GST inclusive. Wholesale defaults to GST exclusive. The user can switch the mode on that invoice before posting.
- Each line stores product, lot (physical only), qty, rate, line discount amount, HSN, GST %.
- Selling price is entered on the line. It is not copied from the lot cost.
- GST % is copied from the lot. The user may override it on the line. A service line uses the product default and may be overridden.
- HSN is copied from the lot for goods, and from the product for a service.
- Lots for a product that does not track batches are picked when the draft is saved. If another sale uses up a picked lot before this one posts, post moves the missing quantity to other lots only when HSN, GST %, tax split, and total stay the same. Otherwise post asks the user to save the draft again, which re-picks lots and shows the new figures. Post never moves quantity to a lot whose MRP is below the line's price; when only such lots are left, post answers 409 and the user reviews the rate.

### Purchase bill

- Each line creates its own lot and records the GST % charged on that bill.
- A line cannot expire before the bill date; expired stock is not bought. Opening stock may record expired stock already in the shop.
- The bill can be part-paid. The rest stays payable.

### Credit note and debit note

- A credit note points at one original sale line. Batch, expiry, HSN, rate, and GST % come from that line.
- Returned qty cannot exceed the qty of that line still out with the customer.
- A debit note points at one original purchase line and its lot.
- Returned qty cannot exceed the qty still on that lot.
- The same document covers a goods return and a price or tax cut. A price cut has qty 0, so stock does not move. Only a price cut carries an `amount`; a return is valued from the original line.
- Returns and price cuts on one original line together cannot exceed that line's value.
- A return takes back its part of the line discount and of the bill-discount share, so it refunds the price actually charged.
- A return of a free (rate 0) line moves stock at zero value. A price cut must carry value.
- A return after the invoice was fully paid leaves a credit on the customer (or supplier). That credit is adjusted on a later invoice. There is no cash-refund document in v1.

## Tax math

Line discount is an amount, taken off before tax. Round-off is on the invoice total, to the nearest rupee.

A sale invoice or purchase bill may also carry a bill discount (`discountAmount`), also taken off before tax. It cannot exceed the sum of line nets (qty × rate − line discount). It is split across lines in proportion to their nets, using rounded running totals, so the shares add up to the bill discount to the paisa and a free line gets none. Each line keeps its share (`billDiscountShare`).

- Net = qty × rate − line discount − bill-discount share.
- Exclusive: taxable = net. Tax = taxable × GST %.
- Inclusive: taxable = net / (1 + GST %). Tax = net − taxable.
- A purchase lot's cost is its taxable value per base unit, so it reflects the bill discount.
- Intra-state: CGST and SGST are each half of the tax.
- Inter-state: IGST is the full tax.

## Balances

- Customer = posted sale invoices − receipts − credit notes.
- Supplier = posted purchase bills − payments − debit notes.

## Reports

Added in v1.2 (`docs/v1.2-reports-api-plan.md`). All are read-only and count posted documents only.

- Sales: posted sale invoices in a date range, with paid, credit note and due amounts. Paid counts posted receipts and credit applied from earlier credit notes.
- Purchases: posted purchase bills in a date range, with paid, debit note and due amounts.
- Stock: current stock per product, valued at lot cost. Lots that expired before the as-of date count as expired, the rest as sellable.
- Expiry: lots with stock and an expiry date, marked expired, expiring soon (within 30 days by default) or valid.
- The summary covers every row that matches the filters, not just the current page.
- With one customer or supplier chosen, the sales or purchase report also shows that party's unapplied credit across all dates.
- The sales report splits what was paid on its invoices by mode (cash, UPI, card, bank) plus applied credit, whatever the payment date; the split adds up to the report's paid total. A report of cash collected by receipt date is a later item.
- Each report exports to Excel or PDF, up to 10,000 rows. Above that, the export asks the user to narrow the filters. The PDF prints Hindi (Devanagari) names and the `₹` sign.

## Screens in v1

- Products, customers, suppliers, staff, company settings.
- Purchase bill, payment, debit note.
- Sale invoice, receipt, credit note.
- Stock by product and by lot.
- Customer balance and the documents behind it. Supplier balance the same way.
- Print for sale invoice, credit note, purchase bill, and debit note. Print shows GSTIN, HSN, taxable value, and CGST, SGST, or IGST.

## Outside v1

Auto-renewal of the subscription, GST credit notes for subscription refunds, E-invoice, e-way bill, cess, serial numbers, multi-warehouse, joining a company, roles other than owner, accounts ledger, purchase of services, cash refund, barcode, local passwords.
