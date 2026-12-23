# mRetail v1 API test report

Living report. Updated after each module is tested. Each finding has an ID (`F-...`) so the coding agent can refer to it. Items marked **Decision needed** are product choices, not clear bugs.

## Test setup

- API: `http://localhost:4000/mretail/api`. Swagger: `/mretail/api/docs`.
- Test company: **Demo Medical Store 6660** (`e632bfc9-ee35-42c4-98ef-156251a5b8ab`). All module tests ran here only.
- Second company **Sharma Medical Store** (`444deab4-a36a-4172-b3b4-5459e9dbb63a`) is used only for read-only cross-company checks.
- Method: requests run with `fetch` from the Swagger page, using the logged-in session cookie. Each check compares the HTTP status and error message with the value expected from the code and `v1-requirements.md`.
- Test records use a `TEST <tag>` name prefix. Products and customers have no delete endpoint, so created records are listed under **Test records**.
- Dates: all test documents are dated `2026-12-01`. Seeded data is dated `2026-11-30`. Stock reconciliation uses only the `2026-12-01` documents.
- A pre-existing draft sale for **Anita Desai** (240, dated 2026-11-30) was not created by the tests and was left alone.
- Dev database: test data is kept for development (decision, Dec 2). Reset it before any shared or pilot use. Production starts from an empty database: run migrations, then create the first real shop through the app. Do not copy this database anywhere real. Posted test documents cannot be deleted through the API.

## Findings status (for the coding agent)

| ID | Summary | Status | What shipped / evidence |
|---|---|---|---|
| F-P1 | Product saved without HSN | **Verified** | HSN required on goods and services, 4, 6, or 8 digits, on create and patch. Opening-stock and purchase line HSN overrides follow the same rule. Re-test: rows 1 to 10 pass (see Re-test). |
| F-P2 | Swagger shows no field rules | **Verified** | All 24 request bodies have a schema with fields, types, required fields, and enums (checked in `/mretail/api/docs-json`). Swagger UI "Schema" tab checked by the coding agent on `POST /suppliers`: shows fields, required marks, and nested rules. |
| F-C1 | GSTIN state prefix differs from `stateCode` | **Verified** | Create and patch reject a GSTIN whose first two digits differ from `stateCode`, on customers and suppliers. A GSTIN without `stateCode` is rejected. Re-test: pass on customers and suppliers. |
| F-C2 | GSTIN checksum not validated | **Verified** | A changed check character is rejected on customers and suppliers. Re-test: pass on both. |
| F-C3 | Cash customer name, phone, GSTIN editable | **Verified** | Setting `gstin` or `stateCode` on the cash customer returns 400. Phone and address can be changed (checked and reverted). Name stays editable (same code path as other fields). |
| F-S1 | Sale and purchase drafts accept empty lines | **Verified (decision confirmed)** | Drafts may be saved without lines (work in progress). Post rejects an empty document. Confirmed by you. Row R2-12 passes ("Sale invoice needs a line"). |
| F-S2 | Receipts and payments over the due accepted as drafts | **Verified** | Receipt and payment create and patch reject an amount over the current due. Post checks again. Receipts, payments and debit notes against draft sales or bills are rejected at create. Rows R2-1 to R2-5 and R2-15 pass. |
| F-S3 | Credit note and debit note `amount` silently ignored when `qty > 0` | **Verified** | A line with `qty > 0` and `amount` returns 400 "amount is only for a price cut (qty 0); ...". Rows R2-6, R2-7 pass. |
| F-S4 | Every `/post` endpoint returns 201 | **Verified (decision confirmed)** | Posts return 200 and creates stay 201. Confirmed by you. All seven post routes returned 200 (row R2-8). |
| F-S5 | Unknown body fields silently ignored | **Verified** | Unknown fields return 400 "unknown field X", with the position for nested lines. Rows R2-9 to R2-11 pass (supplier create, product patch, sale line). Full sweep done in the gap pass: 24 of 24 bodies. |
| F-S6 | Batch and expiry are checked only at post | **Verified (decision confirmed)** | Batch and expiry are checked at draft save and again at post. Confirmed by you. Rows R2-13 and R2-14 pass on purchase bill create and opening-stock patch. |
| F-S7 | Receipts and payments have no print route | **Verified** | `GET /receipts/{id}/print` and `GET /payments/{id}/print` return a voucher. Re-test Dec 2: posted 200 with all fields, draft 400, unknown id 404. |
| F-A1 | Session ends when the access token expires | **Verified** | Refresh path added, `AUTH_REFRESH_COOKIE` in env. Re-test Dec 2: `/me` 200 at 10:35:36 UTC, 16 minutes after the last call, with a 15-minute token. |
| S-1 | Staff create schema lists `isActive`, but the route rejects it | **Fixed** (coding agent), re-tested Dec 4 | `POST /staff` now accepts `isActive`. `isActive: false` on create returns 201, inactive. See Staff section. |
| Optional | Company `stateCode: null` message differs from customers | Open, minor | Wording only. See the note under Re-test row 26e. |
| C-1 | Two sales posted at once on the same stock lot | **Verified** | Concurrency test, Dec 2: 3 of 3 rounds, one post 200 and one 400 "not enough stock", stock ends at 3. Also in the automated suite (`concurrency.test.ts`). |
| C-2 | Deadlock or serialization error returns 500 | **Fixed** | A global filter maps Postgres `40P01` and `40001` from any route to 409 "Another document changed the same records at the same time. Nothing was saved; try again." The automated suite forces a real deadlock on a sale post and checks 409, the draft still a draft, stock unchanged, and a successful retry. Not practical to re-test by hand. |
| C-3 | A non-batch sale line keeps its lot from draft time | **Fixed; re-test passes** (scenario A's expected result corrected, see C-4) | At post, if another post used up a lot the draft picked, lines of products that do not track batches move the missing quantity to other lots with the same HSN and GST %. The post goes through only if taxable value, CGST, SGST, IGST, round-off and grand total are unchanged. Otherwise 400 "stock on a lot picked for this draft has changed ...; save the draft again to re-pick lots and check the total". Saving the draft again re-picks lots and shows the new figures. If the product has too little stock in all lots, the message stays "not enough stock". Batch-tracked lines are never re-picked (the user chose the lot). See Open items. |
| C-4 | Paise change from a split line rejects a post | **Closed: working as intended** (decision, Dec 2) | The strict rule is kept. For inclusive GST retail, a change in tax figures is not acceptable even when the grand total is the same. The post asks for a re-save, which shows the new figures. The re-test expectation for scenario A was wrong. See C-4. |

Existing rows are not re-validated. On Dec 2 the two dev companies were given valid sample GSTINs (state 27 unchanged): Demo Medical Store `27AADCD4821M1ZI`, Sharma Medical Store `27AAJFS7356K1ZJ`. Documents posted before that keep the old GSTIN in their snapshot, as posted documents are immutable.

## How to reproduce

- Run from the Swagger page (`/mretail/api/docs`) in a browser logged in as a company owner. The checks use the session cookie, so no separate token is needed.
- Each check compares the HTTP status and error message. Expected values come from the code and `v1-requirements.md`.
- Rate limits: `RATE_LIMIT_POST_PER_MINUTE` (30) applies only to document posting, the `POST .../{id}/post` routes. Every other signed-in request, including creating products, customers, and purchase drafts, counts against `RATE_LIMIT_USER_PER_MINUTE` (300). No pause is needed except around posting.
- A GSTIN used in a check must have a valid check character. Valid examples: `27ABCDE1234F1Z0`, `27AAAPL1234C1ZE`, `29AABCK1234M1ZG`. To make a new one, change only the state digits and recompute the last character.
- Not a member of a company returns 404, not 403, by design: the API does not reveal that the company exists. This is not a mismatch.
- Test records use a `TEST <tag>` prefix. A new run uses a new tag, so runs don't collide.

## Module status

| Module | Status | Checks | Findings |
|---|---|---|---|
| Session (`/me`) | Tested manually by user | - | - |
| Company | Tested manually by user. Re-test rows run on a test company (rows 26a–26g) | 7 re-test | F-C1 (verified) |
| Units | Tested manually by user | - | - |
| Products | Done, re-test done | 54 + 10 re-test (rows 1 to 10) | F-P1 (verified), F-P2 (verified) |
| Customers | Done, re-test done | 57 + 10 re-test (rows 11 to 17, 23 to 25) | F-C1, F-C2, F-C3 (verified) |
| Customer balances | Done. Seeded balances rechecked at end: Ravi Traders 760, Bengaluru Clinic 448 | 8 + final check | - |
| Suppliers | Done, re-test done | Not counted | F-C1, F-C2 (verified on suppliers), F-S5 |
| Sales | Done | Not counted | F-S1, F-S5, F-S6 |
| Receipts | Done | Not counted | F-S2, F-S4 |
| Credit notes | Done | Not counted | F-S3, F-S4 |
| Purchase bills | Done | Not counted | F-S1, F-S6 |
| Payments | Done | Not counted | F-S2, F-S4 |
| Debit notes | Done | Not counted | F-S2, F-S3, F-S4 |
| Stock and lots | Done, reconciled | 4 products, 0 negative lots | - |

"Not counted" means per-check counts were not recorded during the run. Each section lists what was checked and the outcome. Counts can be re-run if needed.

---

## Products

**Result:** 54 checks, all as designed. "List under a company you are not a member of" returns 404 `Company not found`; 404 is the intended response for non-members.

| Area | Result |
|---|---|
| Create physical (batch and expiry on) and service | 201, fields saved correctly |
| Create with GST 0% | 201 |
| Validation: type, GST slab (7 and `"12"` rejected), name, SKU, HSN type, flags, UUID format, array body, malformed JSON | 400 with clear messages |
| Service with batch or expiry tracking | 400 |
| Unit from another company | 400, "product unit must be a base unit of the same company" |
| Derived unit (`strip of 10`) as product unit | 400, as the requirements say a product has one base unit |
| Duplicate SKU on create and on patch | 409 |
| Get by id: invalid id, unknown id, id under the other company | 400, 404, 404 |
| List: filters, search, `%` treated literally, limit and offset | Correct. Bad values return 400 |
| Patch: partial update, `isActive` on and off, type change to service, empty body | Correct |
| Type change to service while batch tracking is on | 400 |
| No cookie on GET and POST | 401 |

### F-P1: HSN is optional on products (Verified)

- Observed: a physical product created without `hsn` was saved with `hsn: ""` (201).
- Decision: HSN is required on goods and services (SAC for services), as 4, 6, or 8 digits.
- Also found in review: an `hsn` override on an opening-stock or purchase line accepted `""`.
- Shipped: shared `hsnValue()` in `src/common/gst.ts`.
- Verified: re-test below (rows 1 to 10 pass).

### F-P2: API docs show no field rules (applies to all modules) (Verified)

- Observed: in the OpenAPI JSON, each request body was `type: object` with one example.
- Decision: describe the bodies in `src/swagger.ts` instead of typed DTO classes. The services validate by hand.
- Shipped: all 24 request bodies have a field schema. Checked in `/mretail/api/docs-json`: `required`, `enum`, and types present on products, customers, suppliers, and opening stock.

### Not yet verified (Products)

- Once a product is on a sale, purchase, or opening-stock line, its type, unit, and batch or expiry tracking cannot change. Covered by the automated suite (`npm run test:e2e`, masters tests); a manual check during sales and purchases is optional.

---

## Customers

**Result:** 57 checks, all as designed after F-C1 was fixed (56 matched before, the one that didn't was F-C1).

| Area | Checks | Result |
|---|---|---|
| List: default, `isCash` and `isActive` filters, search by phone and by GSTIN (case-insensitive), paging, bad parameters | 11 | As expected. Cash customer appears only with `isCash=true` |
| Create: full, minimal (name only), GSTIN stored in uppercase, validation (name, `isCash`, state code, GSTIN length and symbols, phone type, array body), duplicate GSTIN | 14 | As expected |
| Get by id: invalid id, unknown id, id under the other company | 4 | 400, 404, 404 |
| Patch: phone, `isActive` on and off, state, clear GSTIN, restore | 6 | As expected |
| Cash customer: deactivate (400), `isCash` change (400), reactivate (200) | 3 | As expected |
| Patch errors: empty body, invalid and unknown id, duplicate GSTIN (409), state code, `isActive` type, blank name, phone type, `isCash` | 9 | As expected |
| Balances: new customer 0, cash customer 0, Ravi Traders 760, unknown id 404, supplier id used as customer 404, other company 404, `nonZero` filter, `limit=0` 400 | 8 | As expected. Ravi Traders and Bengaluru Clinic rechecked at end of testing: 760 and 448 |
| No cookie on GET and POST | 2 | 401 |

Notes:

- Duplicate GSTIN is blocked per company on create and on patch (409).
- The cash customer cannot be deactivated or changed to a non-cash customer.

### F-C1: GSTIN state prefix is not checked against the state code (Verified)

- Observed: POST with `stateCode: "27"` and GSTIN `29...` returned 201. PATCH setting `stateCode: "29"` on a `27...` customer returned 200.
- Decision: reject when the first two GSTIN digits differ from `stateCode`. Keep `stateCode` as its own field.
- Edge case decided: a GSTIN without `stateCode` is rejected. A registered business always has a state.
- Shipped: shared `assertGstinState()` in `src/common/gst.ts`, used by customers, suppliers, and the company.
- Verified: see Re-test.

### F-C2: GSTIN checksum is not validated (Verified)

- Decision: validate the check character on customers, suppliers, and the company.
- Shipped: `gstinValue()` in `src/common/gst.ts`. Error: "gstin check character is wrong; check the GSTIN for typos".
- Verified: see Re-test (customer and supplier).

### F-C3: Cash customer can be renamed and given phone or GSTIN (Verified)

- Decision: allow name, phone, and address. Block GSTIN and state.
- Shipped: patch on the cash customer with a non-null `gstin`, `stateCode`, or `stateName` returns 400 "cash customer has no GSTIN or state, so walk-in sales stay intra-state".
- Verified: see Re-test.

---

## Suppliers

**Result:** the F-C1 and F-C2 rules work on suppliers. One new finding (F-S5).

| Area | Result |
|---|---|
| Create with GSTIN prefix different from `stateCode` | 400 "gstin state code must match stateCode" |
| Create with GSTIN and no `stateCode` | 400 "stateCode is required when gstin is set" |
| Create with changed check character | 400 "gstin check character is wrong; check the GSTIN for typos" |
| Create with matching GSTIN and `stateCode` | 201 |
| Patch `stateCode` to `29` on a `27` GSTIN supplier | 400 "gstin state code must match stateCode" |
| Patch duplicate GSTIN | 409 (the first attempt used a fresh GSTIN and correctly returned 200; the second used an existing GSTIN and returned 409) |
| Seeded balances: Karnataka Hygiene Distributors and Pune Pharma Agency | 562 and 840, unchanged at end of testing |
| `TEST M16R2 Supplier` after payments | balance 419, unapplied 0 |

### F-S5: Unknown body fields are silently ignored (Verified)

- Observed (round 1): supplier POST with `bogusField` returned 201. The field was dropped.
- Shipped: unknown fields return 400 "unknown field X" (nested as `lines[1].disc`). Rows R2-9 to R2-11 pass. Swept across all 24 request bodies in the gap pass.

---

## Sales

**Result:** sale drafts, posting, stock moves, lot allocation, and cash rules behave as designed. Two findings (F-S1, F-S6), and the sale line checks from F-S5 apply.

| Area | Result |
|---|---|
| Posted sale invoices `INV/2026-27/0004` to `0016` (13 on `2026-12-01`) | Posted with the expected totals, round-off, and stock moves |
| Oversell (qty 100000) | 400 "not enough stock" at draft |
| Expired lot | 400 "this lot has expired" at draft |
| Lot allocation | Nearest expiry first, then oldest lot. A sale spanning lots makes one line per lot. Confirmed with lots `7da07f73` (cost 40) and `51a068ea` (cost 45) |
| Cash walk-in not fully paid | 400 "cash customer sale must be fully paid" |
| Tax | Retail is GST-inclusive by default, wholesale exclusive. Intra-state gives CGST and SGST, inter-state gives IGST. Round-off to the nearest rupee |
| GST override on a line | Dec 2. Draft with line `gstPercent: 0` on Basmati: line 0%. Control draft without override: line 5% (the lot's GST). Both drafts deleted |
| Empty-line draft | 201 (F-S1) |
| Batch-missing draft | 201, post fails (F-S6) |
| Counter exchange (service) | First run used retail (GST-inclusive), so the 590 service totalled 500. The 490 + 100 mismatch in my script was my arithmetic. The system is correct |

### F-S1: Drafts accept empty lines (Verified, decision confirmed)

- Observed: a sale draft with no lines returned 201. A purchase draft with no lines returned 201, and posting it returned 400 "Purchase bill needs a line".
- Decision (confirmed): drafts may be saved without lines. Post rejects an empty document.
- Round 2 (R2-12): empty sale draft 201, post 400 "Sale invoice needs a line".

### F-S6: Batch and expiry are checked only at post (Verified, decision confirmed)

- Observed (round 1): drafts with a missing batch or expiry returned 201. Posting returned 400 "batch number is required" or "expiry date is required".
- Shipped: checked at draft save and at post. Round 2: purchase bill create without `batchNo` returns 400 "batch number is required" (R2-13). Opening-stock patch without `expiryDate` returns 400 "expiry date is required" (R2-14). Both use Paracetamol, the only product tracking batch and expiry.
- Not checked this round: sale drafts (sale lines are allocated from lots, so batch does not come from the request).

---

## Receipts

**Result:** receipts post correctly and cannot change after posting. Over-due receipts are accepted as drafts (F-S2).

| Area | Result |
|---|---|
| Posted receipts `RCT/2026-27/0004` to `0006` | Posted, balance moves as expected |
| Receipt over the invoice due, as draft | 201 |
| Same receipt at post | 400 "receipt exceeds the invoice due" |
| Posted receipt PATCH and DELETE | 400 (posted documents are immutable) |
| Credit application to an invoice | Verified. Balance math matches the formula in `v1-db.md` |
| Unapplied credit | Verified on `TEST M2XP5 Credit27` |

### F-S2: Drafts over the due or against a draft are accepted, rejected only at post (Verified)

- Observed:
  - Receipt over the invoice due: draft 201, post 400 "receipt exceeds the invoice due".
  - Payment over the bill due: draft 201, post 400 "payment exceeds the bill due".
  - Payment against a draft bill: draft 201, post 400 "payment is against a posted purchase bill".
  - Debit note against a draft bill: draft 201, post 400 "debit note is against a posted purchase bill".
- Inconsistency: a debit note over the line value is rejected at draft ("debit exceeds the value left on the purchase line"). Receipts, payments, and debit notes against drafts are not checked at draft.
- Result: fixed. Create and patch are checked at draft, and post checks again. Rows R2-1 to R2-5 and R2-15 pass.

### F-S4: Every `/post` endpoint returns 201 (Verified, decision confirmed)

- Observed (round 1): sale, receipt, credit note, purchase bill, payment, and debit note posts all returned 201.
- Decision (confirmed): posts return 200, creates stay 201. Row R2-8: all seven post routes (opening stock, sale, receipt, credit note, purchase bill, payment, debit note) returned 200.

---

## Credit notes

**Result:** price cuts and returns post and move stock or balance correctly. Amounts on returns are silently dropped (F-S3).

| Area | Result |
|---|---|
| Return of a sale line (qty 1 of sanitizer) | Posted as `CN/2026-27/0001`, stock back by 1, customer balance reduced |
| Price cut (qty 0, amount 10) | Posted as `CN/2026-27/0002`, grand total 12 (GST applied) |
| Return on a line with `amount` 10000 (qty 1 of a 590 service) | Posted as `CN/2026-27/0003`, `amount` null, grand total 590 (F-S3) |
| Cash walk-in return (qty 1 of sanitizer) | Posted as `CN/2026-27/0004`, stock back by 1 (counted in stock reconciliation) |
| Posted CN PATCH and DELETE | 400, immutable |

### F-S3: Credit note `amount` is ignored when `qty > 0` (Verified)

- Observed (round 1): `CN/2026-27/0003` with qty 1 and amount 10000 on a 590 line posted with amount null and grand total 590, no error. Same on debit notes (`DN/2026-27/0003`).
- Requirement: a return or price cut cannot exceed the line value.
- Shipped: `qty > 0` with `amount` returns 400 "amount is only for a price cut (qty 0); a return is valued from the sale line" (credit note) or "... from the bill line" (debit note). Rows R2-6, R2-7 pass.

---

## Purchase bills

**Result:** bills post with correct tax and lots. Empty lines and missing batch or expiry are accepted as drafts (F-S1, F-S6). One test-script error (wrong unit) is noted and was not a system bug.

| Area | Result |
|---|---|
| `PB/2026-27/0003` | Posted 232, round-off −0.4, IGST (supplier state 29, company 27). The 231 I first expected was my arithmetic error |
| `PB/2026-27/0004` | Same batch `PCM-NEW1` at cost 2.5 creates a separate lot (lots are not merged by batch) |
| `PB/2026-27/0005` | Posted 269, round-off 0.2. Cough Syrup line |
| Draft bill with a unit that isn't the product's base unit | 400 "unit does not belong to the product base unit". My script used PIECE for Basmati (base unit kg). Correct behaviour |
| Draft with batch missing | 201, post 400 "batch number is required" (F-S6) |
| Draft with expiry missing | 201, post 400 "expiry date is required" (F-S6) |
| Draft with no lines | 201, post 400 "Purchase bill needs a line" (F-S1) |
| Re-run: Basmati with base unit kg, then payment and debit note drafts | Checked in the Payments and Debit notes sections below |

---

## Payments

**Result:** payments post correctly and are immutable. Over-due payments and payments against draft bills are accepted as drafts (F-S2).

| Area | Result |
|---|---|
| `PAY/2026-27/0003`, 10 on `PB/2026-27/0005` | Posted. Supplier balance now 419 (after the 100 cash payment and this 10) |
| Payment amount 0 | 400 |
| Unknown bill | 404 "Purchase bill not found" |
| Posted payment PATCH and DELETE | 400 "posted payment cannot be changed" |
| Payment 500 against a bill with due 159, as draft | 201 |
| Same payment at post | 400 "payment exceeds the bill due". Draft deleted |
| Payment against a draft bill | Draft 201, post 400 "payment is against a posted purchase bill" (F-S2). Draft deleted |

Supplier balance for `TEST M16R2 Supplier` at end of testing: 529 of posted bills, less 110 of payments, less 75 of debit notes, gives 344. The endpoint returned 344 (unapplied 0). Checked against the formula in `v1-db.md`.

---

## Debit notes

**Result:** debit notes post, reduce stock and balance, and cannot change after posting. A value check exists at draft, but the amount field is silently dropped when `qty > 0` (F-S3).

| Area | Result |
|---|---|
| Unknown `purchaseLineId` | 400 "debit note line must use a purchase line of this bill" |
| Against a draft bill | Draft 201, post 400 "debit note is against a posted purchase bill" (F-S2). Draft deleted |
| Qty 11 on a 10-unit purchase line | 400 at draft, "debit exceeds the value left on the purchase line" (rejected early, correct) |
| Price cut (qty 0, amount 5) | Posted `DN/2026-27/0001`, grand total 6 (GST applied). No stock change |
| Goods return (qty 1) on Paracetamol `PCM-NEW1` | Posted `DN/2026-27/0002`, grand total 2. Lot `PCM-NEW1` 10 → 9 |
| Qty 1 with `amount` 10000 on a Cough Syrup line (line 4 × 60, GST 12%) | Posted `DN/2026-27/0003` at grand total 67 (line 67.20). `amount` ignored (F-S3). Lot `SYR-N1` −1 |
| Posted DN PATCH and DELETE | 400 "posted debit note cannot be changed" |
| Print `DN/2026-27/0002` | 200 |

### Debit note findings

- **F-S3** (see Credit notes). The `amount` on `DN/2026-27/0003` was ignored and the return posted at full line value.
- **F-S2** (see Receipts): drafts against draft bills are accepted and fail at post.

---

## Stock and lots

**Result:** stock reconciles exactly for all four test products. No negative lots.

Round 1 reconciliation. Expected = opening stock + purchases − sales + returns − debit notes, using the round 1 posted documents dated `2026-12-01`. Rounds 2 and 3 are below the table.

| Product | Opening | Purchases | Sales | Returns (CN) | Debit notes | Expected | Actual | Match |
|---|---|---|---|---|---|---|---|---|
| Hand Sanitizer 500ml | 69 | 0 | 51 | +2 | 0 | 20 | 20 | Yes |
| Cough Syrup 100ml | 37 | 4 | 1 | 0 | −1 | 39 | 39 | Yes |
| Paracetamol 500mg | 200 | 20 | 0 | 0 | −1 | 219 | 219 | Yes |
| Basmati Rice | 80 | 5 | 0 | 0 | 0 | 85 | 85 | Yes |

Documents counted: 13 sales, 4 credit notes, 3 debit notes, 3 purchase bills (all posted, all dated `2026-12-01`).

| Check | Expected | Result |
|---|---|---|
| Negative lots | 0 | 0 |
| `GET /stock?limit=0` | 400 | 400 |
| `GET /stock/lots?limit=0` | 400 | 400 |

After round 2 (new documents dated 2026-12-01: sale `INV/2026-27/0017` took 1 sanitizer; opening stock `OS/2026-27/0002` and purchase `PB/2026-27/0006` each added 1 Paracetamol), stock is Sanitizer 19, Paracetamol 221, Cough Syrup 39, Basmati 85. All match the expected values. Lots are still non-negative.

Not yet checked: `limit=101` on stock and sales lists, and the default list size.

---

## Re-test after fixes

Each row was run on the dev server. Message is the value returned by the API.

| # | Check | Expected | Result | Actual message |
|---|---|---|---|---|
| 1 | POST physical product without `hsn` | 400 | PASS | "hsn must be 4, 6, or 8 digits" |
| 2 | POST physical product with `hsn: ""` | 400 | PASS | "hsn must be 4, 6, or 8 digits" |
| 3 | POST physical product with `hsn: "30041"` | 400 | PASS | "hsn must be 4, 6, or 8 digits" |
| 4 | POST service without `hsn` | 400 | PASS | "hsn must be 4, 6, or 8 digits" |
| 5 | POST product with `hsn` `3004` | 201 | PASS | Created `TEST M3RT Prod4` |
| 6 | POST product with `hsn` `300490` | 201 | PASS | Created `TEST M3RT Prod6` |
| 7 | POST product with `hsn` `30049099` | 201 | PASS | Created `TEST M3RT Prod8` |
| 8 | PATCH product `hsn: ""` | 400 | PASS | "hsn must be 4, 6, or 8 digits" |
| 9 | POST purchase bill with a line `hsn: ""` | 400 | PASS | "hsn must be 4, 6, or 8 digits" (nothing saved) |
| 10 | POST opening stock with a line `hsn: ""` | 400 | PASS | "hsn must be 4, 6, or 8 digits" (nothing saved) |
| 11 | POST customer `stateCode: "27"`, GSTIN starting `29` | 400 | PASS | "gstin state code must match stateCode" |
| 12 | POST customer with GSTIN and no `stateCode` | 400 | PASS | "stateCode is required when gstin is set" |
| 13 | POST customer with the last GSTIN character changed | 400 | PASS | "gstin check character is wrong; check the GSTIN for typos" |
| 14 | POST customer `stateCode: "27"` with valid `27` GSTIN | 201 | PASS | Created `TEST M3RT Cust27` |
| 15 | PATCH customer `stateCode: "29"` on a `27...` customer | 400 | PASS | "gstin state code must match stateCode" |
| 16 | PATCH customer `stateCode: null` on a customer with a GSTIN | 400 | PASS | "stateCode is required when gstin is set" |
| 17 | PATCH customer `gstin`, `stateCode`, `stateName` together, matching | 200 | PASS | Created `TEST M3RT Cust29`, state 29 |
| 18 | POST supplier `stateCode: "27"` with GSTIN `29...` | 400 | PASS | "gstin state code must match stateCode" |
| 19 | POST supplier with GSTIN and no `stateCode` | 400 | PASS | "stateCode is required when gstin is set" |
| 20 | POST supplier with the last GSTIN character changed | 400 | PASS | "gstin check character is wrong; check the GSTIN for typos" |
| 21 | POST supplier with valid `27` GSTIN and `stateCode` | 201 | PASS | Created `TEST M3RT Sup27` |
| 22 | PATCH supplier `stateCode: "29"` on a `27...` supplier | 400 | PASS | "gstin state code must match stateCode" |
| 23 | PATCH cash customer `gstin` (non-null) | 400 | PASS | "cash customer has no GSTIN or state, so walk-in sales stay intra-state" |
| 24 | PATCH cash customer `stateCode` (non-null) | 400 | PASS | "cash customer has no GSTIN or state, so walk-in sales stay intra-state" |
| 25 | PATCH cash customer `phone` and `address` | 200 | PASS | Set, then reverted to empty (200) |
| 26a | Company POST with `stateCode` 27 and GSTIN `29...` | 400 | PASS | "gstin state code must match stateCode" (nothing created) |
| 26b | Company POST with a changed check character | 400 | PASS | "gstin check character is wrong; check the GSTIN for typos" (nothing created) |
| 26c | Company POST with valid `27` GSTIN | 201 | PASS | Created `TEST M3RT Company` (test record, see below) |
| 26d | PATCH company `stateCode: "29"` alone, on the test company | 400 | PASS | "gstin state code must match stateCode" |
| 26e | PATCH company `stateCode: null` | 400 | PASS | "stateCode must be a 2-digit GST state code" (different text from customers, see note) |
| 26f | PATCH company `gstin`, `stateCode`, `stateName` together, matching | 200 | PASS | Test company now state 29, GSTIN `29JRLCP5017VXZA` |
| 26g | Demo and Sharma GSTIN and state after the above | Unchanged | PASS | Demo `27DEMO8F2DCB4A4` / 27, Sharma `27ABCDE1234F1Z5` / 27 |
| 27 | Swagger: open any POST or PATCH body and switch to **Schema** | Fields, types, required, allowed values shown | PASS | All 24 bodies have a schema in `docs-json` (checked by me). The UI "Schema" tab was checked on `POST /suppliers` by the coding agent, not by me |

**Note on rows 26a–26g (company):** run against a new test company, `TEST M3RT Company` (`fcf8dd2e-79ef-4725-8cbf-c31f097406fe`), not against Demo or Sharma. A PATCH on Demo that wrongly succeeded would have changed its state, which you asked me not to do. Demo and Sharma GSTIN and state were checked before and after: unchanged.

**Note on row 26e:** the company returns "stateCode must be a 2-digit GST state code" for `stateCode: null`, while a customer with a GSTIN returns "stateCode is required when gstin is set". Both reject the request. Consider aligning the text (minor).

**Note on row 25:** the cash customer's name, phone, and address were changed and then reverted to their original empty values. The cash customer's GSTIN and state were not touched.

---

## Test records

Records created by tests. Names and IDs are copied from the dev database. None of them is on a posted document except as noted.

Products (cannot be deleted through the API):

| Name | SKU | ID |
|---|---|---|
| `TEST M0JDO Prod` | - | from the products run |
| `TEST M0JDO Svc8` | - | from the products run |
| `TEST M3RT Prod4` | `M3RT-P4` | `e203c6b9-6631-415d-ac20-d79ad12ce523` |
| `TEST M3RT Prod6` | `M3RT-P6` | `bf161e58-0877-4c5e-b260-bf333227ef86` |
| `TEST M3RT Prod8` | `M3RT-P8` | `8268b244-1da4-4ab4-99a2-b04cd0e15e48` |
| `TEST M5RC Soap 1` (TEST M3RT Company) | `M5RC-S1` | `fc1b9ac5-46e0-4ddd-85b6-d12e1d28ea1a` |
| `TEST M5RC Soap 2` (TEST M3RT Company) | `M5RC-S2` | `df32dd8c-a1ba-4508-9bec-8f8af0991481` |
| `TEST M5RC Soap 3` (TEST M3RT Company) | `M5RC-S3` | `7a596a50-6a3d-405f-ba14-234cf12311f2` |

Customers:

| Name | ID |
|---|---|
| `TEST M2XP5 Credit27` | `e8f0923e-...` (on posted sales and receipts) |
| `TEST M2XP5 Inter29` | `2eb66224-...` (on posted sales) |
| `TEST M3RT Cust27` | `9ef82d88-f805-49c6-848f-ee87d6a5c1de` |
| `TEST M3RT Cust29` | `f2028d75-4c31-43a4-9eec-f6727c3c99d4` |
| `TEST M5RC Cust` (TEST M3RT Company) | `604819aa-070d-4322-90ce-75f908bf25d5` |

Companies (created through the API, cannot be deleted through it):

| Name | ID |
|---|---|
| `TEST M3RT Company` (GSTIN `29JRLCP5017VXZA`, state 29 after the company re-test) | `fcf8dd2e-79ef-4725-8cbf-c31f097406fe` |

Suppliers:

| Name | ID |
|---|---|
| `TEST M16R2 Supplier` | `586c86a7-0c50-4c3d-af73-096818defe1e` (on posted bills, payments, and debit notes) |
| `TEST M3RT Sup27` | `b17592eb-8ea1-45e4-b944-d8c9b93e1ef5` |

Documents (all dated `2026-12-01`, all posted):

- Sales: `INV/2026-27/0004` to `0016` (13), including walk-in cash sales and a counter exchange.
- Receipts: `RCT/2026-27/0004` to `0006`.
- Credit notes: `CN/2026-27/0001` to `0004`.
- Debit notes: `DN/2026-27/0001` to `0003`.
- Purchase bills: `PB/2026-27/0003` to `0005`.
- Uninvited-user flow (Dec 2, second account `tanmoy.duke@gmail.com`, user id `f73217f4-1c81-4e2e-bc9e-70ee35d1b1e5`): company `TEST M4UN Shop` `1a426b1e-526a-4080-8283-ca20623e8cb6` (GSTIN `27AABCT1234M1ZB`, owner), product `TEST M4UN Soap` `ccc29409-140c-43a2-a15b-e687a94649c6` (SKU `M4UN-SOAP`), opening stock `OS/2026-27/0001` (posted, 5 pieces). Document numbers are per company.
- Round 3 documents (all posted, dated `2026-12-01`, Dec 2 lot GST check): opening stock `OS/2026-27/0003` (Sanitizer +1, lot at GST 5; the back-out sale took an older GST 18 lot by FIFO, so this GST 5 unit is still on hand as a leftover lot) and `OS/2026-27/0004` (Paracetamol +1, batch `TST-GST5-DEC26`, expiry `2028-12-31`, GST 5); sales `INV/2026-27/0018` (Paracetamol 1 from that batch, grand 50) and `INV/2026-27/0019` (Sanitizer 1, grand 100). Both sales are on `TEST M3RT Cust27`. Each product's on-hand count nets to its pre-check value (Sanitizer 19, Paracetamol 221).
- Round 2 documents (all posted, dated `2026-12-01`): sale `INV/2026-27/0017` (on `TEST M3RT Cust27`), receipt `RCT/2026-27/0008`, credit note `CN/2026-27/0005`, opening stock `OS/2026-27/0002`, purchase bill `PB/2026-27/0006` (on `TEST M3RT Sup27`), payment `PAY/2026-27/0004`, debit note `DN/2026-27/0004`.
- Payments: `PAY/2026-27/0003`, plus the earlier payments on `TEST M16R2 Supplier` that total 100 (numbers not recorded).

Cleaned up during testing (deleted, not on any posted document):

- Three draft counter-exchange sales (500 each) that failed at post.
- One draft sale for `TEST M2XP5 Credit27` (590).
- Three purchase drafts with batch missing, expiry missing, and no lines (rejected at post).
- A draft Basmati purchase bill and its draft payment and debit note from the payment and debit note checks.
- Two draft Basmati sales from the GST override check (Dec 2), deleted after the check.
- C-3 re-test (Dec 2 evening, `TEST M3RT Company`): products `TEST M5RC C3 Expiry A` (`b3fda6e2-dec7-4ff7-b60e-5545cd288318`), `TEST M5RC C3 Gst B` (`45350bf3-6b94-46b3-b97f-ee8bf757a1ff`), `TEST M5RC C3 Single` (`5e77cdff-7b2f-4803-baed-020d1de9c330`). Opening stock `OS/2026-27/0004` (A), `0005` (B), `0006` (C). Posted sales `INV/2026-27/0004` and `0005` (A), `0006` and `0007` (B), `0008` (C). One draft from C is still open: the second 7-piece draft, rejected at post. Customer `TEST M5RC Cust` (`604819aa-070d-4322-90ce-75f908bf25d5`).
- Concurrency test (Dec 2, `TEST M3RT Company`): opening stock `OS/2026-27/0001` to `0003` (10 pieces each of `TEST M5RC Soap 1` to `3`); posted sales `INV/2026-27/0001` (`e003473e-6ded-4586-b200-d9873c192baf`), `INV/2026-27/0002` (`482fb0a6-3508-4198-a2c3-28f7af8433ca`), `INV/2026-27/0003` (`fb031183-a696-43cd-b880-756d951117df`), 7 pieces each. The rejected second drafts were kept as drafts: `2ec15594-c436-4598-b4a5-290d8dd5856a`, `56cf8294-b0bb-4606-957f-378770af6e70`, `dbc4ef11-0956-4f62-930d-b9bf7abbe823`.

Earlier `TEST C0S4C`, `TEST C108R`, and `TEST CB5AM` records were deleted from the dev database in an earlier round.

---

## Re-test round 2 (F-S fixes)

Run on the dev server on 2026-12-01, after the API restart at 6:50 PM (it was serving the new code). Demo company only. Test records: customer `TEST M3RT Cust27`, supplier `TEST M3RT Sup27`. Result and Actual message are what the API returned. All 15 rows pass.

| # | Check | Expected | Result | Actual message |
|---|---|---|---|---|
| R2-1 | POST receipt with amount over the invoice due | 400 "receipt exceeds the invoice due" | PASS | "receipt exceeds the invoice due" |
| R2-2 | POST receipt within the due, then PATCH its amount over the due | 201, then 400 "receipt exceeds the invoice due" | PASS | 201 for amount 10 (draft). PATCH to over-due: "receipt exceeds the invoice due". Draft deleted |
| R2-3 | Two draft receipts that each fit the due but not together: post the first, then the second | 200, then 400 "receipt exceeds the invoice due" | PASS | Both drafts 201. Post first: 200 (`RCT/2026-27/0008`). Post second: "receipt exceeds the invoice due". Second draft deleted |
| R2-4 | POST payment with amount over the bill due | 400 "payment exceeds the bill due" | PASS | "payment exceeds the bill due" |
| R2-5 | POST payment within the due, then PATCH its amount over the due | 201, then 400 "payment exceeds the bill due" | PASS | 201 for amount 10 (draft). PATCH to over-due: "payment exceeds the bill due". Draft deleted |
| R2-6 | POST credit note line `qty: 1, amount: 1` | 400 "amount is only for a price cut (qty 0); ..." | PASS | "amount is only for a price cut (qty 0); a return is valued from the sale line" |
| R2-7 | POST debit note line `qty: 1, amount: 1` | 400 "amount is only for a price cut (qty 0); ..." | PASS | "amount is only for a price cut (qty 0); a return is valued from the bill line" |
| R2-8 | POST `.../{id}/post` on each document type | 200 (create still 201) | PASS | All seven returned 200: opening stock `OS/2026-27/0002`, sale `INV/2026-27/0017`, receipt `RCT/2026-27/0008`, credit note `CN/2026-27/0005`, purchase bill `PB/2026-27/0006`, payment `PAY/2026-27/0004`, debit note `DN/2026-27/0004`. Their creates returned 201 |
| R2-9 | POST supplier with `bogusField` | 400 "unknown field bogusField" | PASS | "unknown field bogusField" |
| R2-10 | PATCH product with `gst: 5` (should be `gstPercent`) | 400 "unknown field gst" | PASS | "unknown field gst" |
| R2-11 | POST sale with a second line containing `disc: 5` | 400 "unknown field lines[1].disc" | PASS | "unknown field lines[1].disc" |
| R2-12 | POST sale draft with no lines, then post it | 201, then 400 "... needs a line" (F-S1) | PASS | Draft 201. Post: "Sale invoice needs a line". Draft deleted |
| R2-13 | POST purchase bill with a batch-tracked product and no `batchNo` | 400 "batch number is required" | PASS | "batch number is required" (Paracetamol, batch and expiry tracked) |
| R2-14 | PATCH a draft opening stock with an expiry-tracked line and no `expiryDate` | 400 "expiry date is required" | PASS | "expiry date is required" (Paracetamol). The same draft then posted, see R2-8 |
| R2-15 | POST receipt against a draft sale; POST payment and debit note against a draft bill | 400 "... is against a posted sale invoice / purchase bill" | PASS | Receipt: "receipt is against a posted sale invoice". Payment: "payment is against a posted purchase bill". Debit note: "debit note is against a posted purchase bill". All three rejected at create |

**Round 2 notes:**

- Products used: Sanitizer and Basmati are not batch or expiry tracked, so R2-13 and R2-14 used Paracetamol, the only product tracking both.
- **Correction to my earlier F-S2 note.** The coding agent's note guessed the earlier "draft 201, post 400" came from a payment inside the bill's `payments` list. That isn't what happened. My earlier test posted a standalone `POST /payments` with `purchaseBillId` set to a draft bill, and the create was accepted. Round 2 shows the standalone create is now rejected (R2-15). The fix is confirmed by the test, not by the note.
- Test records for round 2 are listed under **Test records**.

## Gap pass (after round 2)

Run on 2026-12-01, Demo company, using the existing test records. Each row is the value the API returned.

| Area | Checks | Result |
|---|---|---|
| Print: sale, credit note, purchase bill, debit note | 4 | 200 each, JSON with `kind` |
| Print: unknown sale id | 1 | 404 "Sale Invoice not found" |
| Print: receipts, payments | 2 | 404 at the time. Routes added later, see F-S7 |
| No cookie: 15 list routes, 1 sale by id, POST sale, purchase bill, receipt | 19 | 401 "Unauthorized" each |
| Cross-company: Demo sale, purchase bill and receipt ids under Sharma | 3 | 404 "Sale invoice not found", "Purchase bill not found", "Receipt not found" |
| Non-member company: sale list and stock | 2 | 404 "Company not found" (by design) |
| List parameters: `limit=0`, `limit=101`, `offset=-1` on 13 list endpoints | 39 | 400 "limit must be an integer from 1 to 100" or "offset must be an integer of 0 or more" each |
| Default list (no parameters) on the same 13 endpoints | 13 | Returns data. Counts recorded in the transcript only |
| Draft PATCH: purchase bill qty 1 to 2 | 1 | 200. Grand total 42 to 84 |
| Draft PATCH: sale rate 100 to 120 | 1 | 200. Grand total 100 to 120 |
| Draft PATCH: receipt amount 5 to 10 | 1 | 200 |
| Posted PATCH: sale, purchase bill, receipt, credit note, debit note, payment | 6 | 400 "posted ... cannot be changed" each |
| Unknown-field sweep: every POST and PATCH body in OpenAPI except `POST /companies` | 23 | 400 "unknown field bogusField" each. Covers all bodies except one |

Finished after re-login (same day, 7:50 PM):

| Area | Checks | Result |
|---|---|---|
| Company create with `bogusField` | 1 | 400 "unknown field bogusField". No company created. Completes the unknown-field sweep (all 24 bodies) |
| Rate limit on `POST .../{id}/post` | 35 | Attempts 1 to 30 return 404 (unknown id). Attempts 31 to 35 return 429 "Too many requests". Limit is 30 per minute, as configured |
| Session after the 429s | 1 | `/me` still 200. The post limit does not end the session |

**Session ended during the pass.** About a minute after the 429s, the session cookie was rejected (`/me` returned 401), and the Swagger page now shows the Authorize button. The 429 limit was in effect when this happened. I can't tell from here whether the limiter or a session timeout ended the session. If the rate limiter ends sessions, that is a bug, so the coding agent should check. **Resolved:** the cause was access-token expiry with no refresh, not the limiter. See F-A1.

## Concurrency test (Dec 2)

Run on `TEST M3RT Company` (`fcf8dd2e-79ef-4725-8cbf-c31f097406fe`), not Demo. Question: when two posts take the same stock lot at the same time, does stock stay correct?

- Setup: three new products, each with one lot of 10 pieces. For each product, two sale drafts of 7 pieces (14 needed, 10 on hand). Both drafts saved the same `lotId` on their line.
- The two posts for each product were sent together from one browser (`Promise.all`).

| Product | Post A | Post B | Stock after | Result |
|---|---|---|---|---|
| `TEST M5RC Soap 1` | 400 "not enough stock" | 200 `INV/2026-27/0001` | 3 | Pass |
| `TEST M5RC Soap 2` | 200 `INV/2026-27/0002` | 400 "not enough stock" | 3 | Pass |
| `TEST M5RC Soap 3` | 200 `INV/2026-27/0003` | 400 "not enough stock" | 3 | Pass |

Result: in all three rounds exactly one post was accepted, the other was rejected, and stock ended at 3. It never went negative. The check that matters is in the code: the stock check runs after the lot lock, so a second post sees the first post's committed quantity.

Limits of this test:
- Overlap is not measured. The two requests were sent together, but I can't see the server's timing. The result is consistent with the posts being serialized by the lock, and it would have failed if both posts had succeeded or stock had gone negative.
- Only one pattern was tested: two sales on one lot. Not tested: sale against credit note on the same lot (the deadlock path, C-2), two receipts on one sale against the same due, two payments on one bill, and document numbering under concurrency.
- The rejected drafts stay as drafts with the lot saved on the line. That is the C-3 behaviour.

## Open items for the coding agent

### C-2: Deadlock and serialization errors return 500 (Fixed)

- Fix: `src/common/database-conflict.filter.ts`, registered globally in `main.ts`, so it covers all seven document services and any future route. 409 tells the client the request can be sent again unchanged.
- Test: `test/e2e/concurrency.test.ts` holds the stock lot in a separate database session, waits until the sale post is blocked on it, then locks the invoice the post already holds. Postgres aborts the post; the API returns 409, nothing is saved, and the retry posts.

Original finding:

- The sale post locks the customer's posted invoices, then the lots. A credit note post locks its invoice, then the lots. If two such flows interleave, Postgres aborts one with `40P01` (deadlock) or `40001` (serialization).
- The sale service's `mapError` handles only validation codes. These fall through to a generic error, so the user sees 500 "Sale invoice save failed". No data is corrupted. The user sees an error and may retry blindly.
- Suggested fix: map `40P01` and `40001` to 409 "try again", or retry the transaction once inside the service. The sale service was checked. The other six services have the same `mapError` function, which I did not read line by line.
- Test to add: sale post and credit note post on the same lot at the same time.

### C-3: A non-batch sale line keeps its lot from draft time (Fixed; re-test passes)

- Decision (you, Dec 2): re-pick lots at post only when the invoice would be identical; otherwise ask the user to save the draft again.
- Re-test steps from the coding agent, run on Dec 2 evening against `TEST M3RT Company` (`fcf8dd2e-79ef-4725-8cbf-c31f097406fe`). Products do not track batches but track expiry, so lots can differ by expiry. Each step is the value the API returned.

| Scenario | Step | Expected | Result |
|---|---|---|---|
| A. Two lots at GST 12 (early 5 pcs, later 10 pcs) | Two drafts of 4 pcs | Both pick the early lot | Pass. Both drafts saved the early lot, grand 400 |
| | Post 1 | 200 | Pass. 200, `INV/2026-27/0004` |
| | Post 2 | 400 "save the draft again" (the tax figures change on a split, so the rule rejects it) | Pass. 400 "stock on a lot picked for this draft has changed and the other lots would change the GST or the total". The steps' original expected 200 was wrong, see C-4 |
| | Save again, then post | 200 | Pass. Save 200, post 200, `INV/2026-27/0005`, grand 400 |
| B. Early lot GST 12 (5 pcs), later lot GST 5 (10 pcs) | Post 2 | 400 "... save the draft again ...", still a draft | Pass. 400 with that message, draft status `draft` |
| | Save again | Figures change | Pass. Taxable 375, CGST 12.51, SGST 12.49, grand 400 (unchanged). Lines split 1 at GST 12 + 3 at GST 5 |
| | Post after save | 200 | Pass. 200, `INV/2026-27/0007`. Lots end at early 0, later 7 |
| C. Single lot of 10 | Two drafts of 7, post 2 | 400 "not enough stock" | Pass. 400, and the lot stays at 3 |

Not re-read: lot quantities for scenario A after its final post. The coding agent's automated suite, `test/e2e/concurrency.test.ts`, was not run or read for this re-test.

Original decision context: the point of re-picking is to keep the invoice unchanged. Scenario B shows the rule working: the tax split changes and the user is asked to save again. Scenario A shows the rule working as intended: a paise change in the tax figures is caught, and the user re-saves before posting (see C-4).

### C-4: Paise change from a split line rejects a post (Closed: working as intended)

- Observed (scenario A): one draft of 4 pcs at 100 inclusive, GST 12, on a single lot. Re-pick split it into 1 pc (early lot) and 3 pcs (later lot), both at GST 12. Each line rounds to paise separately, so taxable value went from 357.14 to 357.15 and SGST from 21.43 to 21.42. CGST stayed at 21.43. The grand total stayed at 400.
- The strict check compares taxable value, CGST, SGST, IGST, round-off and grand total, so it rejected the post with 400. Re-saving the draft fixed it (`INV/2026-27/0005`).
- Decision (you, Dec 2): keep the strict rule. For inclusive GST retail, a change in tax figures is not acceptable even when the grand total stays the same. So the rejection is correct, and the paise change is shown to the user on re-save before posting.
- Correction to the re-test steps: scenario A's expected result for the second post is 400 "save the draft again", not 200. The steps should be updated to match. The "would change the GST or the total" wording is accurate under this rule, because the tax figures do change.

Original finding:

- Observed: the draft saves a `lotId` on each line, so a second sale on the same product is tied to the same lot. When that lot runs out, the post fails with "not enough stock", even when another lot of the same product has stock.
- Options: (a) re-allocate lots at post for products that don't track batches, so the sale uses whatever lots have stock; (b) keep the pin, and the user re-drafts after the failure. Option (a) is better for shops. This is a product choice, so I haven't decided it.

### F-S7: Receipts and payments have no print route (Verified)

- Observed: `GET /receipts/{id}/print` and `GET /payments/{id}/print` return 404. Sale, credit note, purchase bill and debit note have print routes.
- Decision (you, 2026-12-01): add print routes for receipts and payments, so they can be used when needed.
- Shipped: both routes return a voucher: `kind` (`receipt` or `payment`), `docNo`, `docDate`, `mode`, `amount`, `note`, `sourceDocNo`, `sourceDocDate`, `sourceGrandTotal` (the invoice or bill), `company`, and `party`. Company and party come from the invoice or bill snapshot, like the other prints. A draft returns 400 "Only a posted receipt can be printed" (or "Only a posted payment can be printed"). An unknown id returns 404.
- Re-test (Dec 2, 2026, API restarted 3:42 PM): posted receipt `RCT/2026-27/0008` and posted payment `PAY/2026-27/0004` return 200 with all twelve fields. A draft receipt and a draft payment return 400. Unknown ids return 404.

### F-A1: Session ends when the access token expires (Verified)

- Cause: the auth service gives the access cookie the same lifetime as the access token (`maxAge = JWT_EXPIRES_IN`). When the token expires, the browser deletes the access cookie and sends only the refresh cookie. The API tried a refresh only when an expired access cookie arrived, so it never refreshed and returned 401. This is why the session ended twice during the gap pass. The rate limiter was not involved: it never touches cookies, and `/auth/verify` on the auth service has no rate limit.
- Fix: a request with the refresh cookie and no access cookie now goes to `/auth/refresh-token`. The new access cookie is forwarded to the browser. New env `AUTH_REFRESH_COOKIE` (the auth service's `JWT_REFRESH_COOKIE_NAME`).
- Re-test: after setting `AUTH_REFRESH_COOKIE` in `.env` and restarting the API, stay logged in past the access-token lifetime, then call `/me`. Expected 200, and a new access cookie appears in the browser.
- Re-test (Dec 2, 2026, API restarted 3:42 PM, access-token lifetime 15 minutes per the user): `/me` returned 200 at T0 = 10:19:30 UTC. No calls were made for 16 minutes. `/me` returned 200 at T1 = 10:35:36 UTC, and an immediate second call also returned 200. The access token was issued at or before T0, so it had expired by T1. A 200 at T1 therefore means the refresh path ran. Verified.
- Caveat: the browser does not expose the new access cookie to JavaScript, so the refresh itself is inferred from the 200, not seen directly.

### Optional: company `stateCode: null` message (Open, minor)

- The company returns "stateCode must be a 2-digit GST state code" for `stateCode: null`. A customer with a GSTIN returns "stateCode is required when gstin is set". Both reject the request. Align the wording if you want.

## Staff

**Result:** staff records and the staff pick on sale invoices behave as the requirements say, with one contract mismatch (S-1). Tested Dec 4, 2026 on `TEST M3RT Company` (`fcf8dd2e-79ef-4725-8cbf-c31f097406fe`), not Demo.

**Setup fix before testing:** every staff route returned 500 "Internal server error" because the `staff` table did not exist. The API log said `relation "staff" does not exist`. Migration `db/migrations/007_staff.sql` was in the repo but not applied. Applied with `npm run db:migrate` (output: `applied 007_staff.sql`). It only adds the table, two nullable columns on `sale_invoices` and their constraint, an index, and a company-check trigger. It changes no existing rows. The dev API was also down at the start of this run; restarted with `npm run start:dev`.

### Staff records

| # | Check | Expected | Result | Actual |
|---|---|---|---|---|
| S1 | POST `name` and `phone` | 201, active | Pass | 201, `isActive: true` |
| S2 | POST duplicate active name | 409 | Pass | 409 "An active staff member with this name already exists" |
| S3 | POST same name, different case | 409 (case-insensitive) | Pass | 409, same message |
| S4 | POST empty name | 400 | Pass | 400 "name is required" |
| S5 | POST without name | 400 | Pass | 400 "name is required" |
| S6 | POST unknown field | 400 | Pass | 400 "unknown field bogusField" |
| S7 | POST with `isActive: false` | 201 inactive (per Swagger) | Pass (after S-1 fix) | 201, `isActive: false` |
| S8 | POST active name that an inactive record used | 201 | Pass | 201 |
| L1 | GET list | 200 | Pass | 200 |
| L2 | `?isActive=true` | active only | Pass | Only active records |
| L3 | `?isActive=maybe` | 400 | Pass | 400 "isActive must be true or false" |
| L4 | `?search=` | 200 | Pass | 200 |
| L5 / L6 | `limit=0` and `limit=101` | 400 | Pass | 400 "limit must be an integer from 1 to 100" |
| G1 | GET by id | 200 | Pass | 200 |
| G2 | GET invalid id | 400 | Pass | 400 "Invalid staff id" |
| G3 | GET unknown id | 404 | Pass | 404 "Staff not found" |
| G4 | No cookie | 401 | Pass | 401 |
| P1 | PATCH rename | 200 | Pass | 200 |
| P2 | PATCH unknown field | 400 | Pass | 400 "unknown field bogus" |
| P3 | PATCH empty body | 400 | Pass | 400 "No fields to update" |
| P4 | PATCH inactive record onto an active name | 409 | Pass | 409 "An active staff member with this name already exists" |
| P5 | PATCH `isActive: false` | 200 | Pass | 200 |
| P6 | PATCH `isActive: "no"` | 400 | Pass | 400 "isActive must be true or false" |
| P7 | Rename a record to the name of an inactive one | 200 | Pass | 200 |
| D1 | DELETE | No route | Pass | 404 "Cannot DELETE" (no delete route) |

### Staff on sale invoices

| # | Check | Expected | Result | Actual |
|---|---|---|---|---|
| T1 | Draft with active staff | 201, staff set | Pass | 201, `staffName` "TEST M7ST Asha Rao" |
| T2 | Draft with inactive staff | 400 | Pass | 400 "staff member is inactive; pick another or clear the staff" |
| T3 | Draft with a UUID that is not in this shop | 404 or 400 | Pass (400) | 400 "staff must be a staff member of this shop". Cross-shop staff tested, see Cross-shop staff below |
| T4 | Draft with `staffId: "abc"` | 400 | Pass | 400 "staffId must be an id" |
| T5 | PATCH draft to inactive staff | 400 | Pass | 400, same message |
| T6 | PATCH draft to another active staff member | 200 | Pass | 200 |
| T7 | PATCH draft `staffId: null` | 200, cleared | Pass | 200, `staffId: null` |
| T8 | PATCH draft set staff again | 200 | Pass | 200 |
| T9 | Post draft with staff | 200, name copied | Pass | 200 `INV/2026-27/0009`, `staffName` "TEST M7ST Asha Rao" |
| T10 | Rename staff after posting | Posted invoice keeps old name | Pass | Still "TEST M7ST Asha Rao" |
| T11 | PATCH posted invoice staff | 400 | Pass | 400 "posted sale invoice cannot be changed" |
| T12 | Deactivate staff after posting | Posted invoice keeps staff | Pass | Still on `INV/2026-27/0009` |
| T13 | Post draft whose staff was deactivated after the draft | 400, pick another or clear | Pass | 400 "staff member is inactive; pick another or clear the staff" |
| T14 | Clear staff, then post | 200, no staff name | Pass | 200 `INV/2026-27/0010`, `staffName: null` |
| F1 | `?staffId=` on sale list | Includes the posted invoice | Pass | Count 1, includes `INV/2026-27/0009` |
| F2 | `?staffId=abc` | 400 | Pass | 400 "staffId must be an id" |
| F3 | `?staffId=` unknown UUID | 200 empty | Pass | 200, empty |

Staff and invoice rules checked here: draft pick only for active staff, post refused after deactivation, name copied at post, rename and deactivation do not change posted invoices, no retagging after post.

### Cross-shop staff (Dec 4)

Second test shop created under the same owner account, so no Demo or Sharma data was touched: `TEST M8XS Shop2` (`91127f37-c0cb-49e1-ad4e-5d4d1e520cb8`, GSTIN `27AABCX1234M1Z7`, state 27). Its staff `TEST M8XS Other` (`abd85239-8185-49b6-b97e-5672fe9d0fba`).

| # | Check | Expected | Result | Actual |
|---|---|---|---|---|
| X1 | Set a staff member of Shop2 on a draft in `TEST M3RT Company` (PATCH) | 400 | Pass | 400 "staff must be a staff member of this shop" |
| X2 | Create a draft in `TEST M3RT Company` with a Shop2 staff member | 400 | Pass | 400, same message |
| X3 | Create a draft in Shop2 with an active `TEST M3RT Company` staff member | 400 | Pass | 400, same message |
| X4 | `GET ?staffId=` on sales in `TEST M3RT Company` with a Shop2 staff ID | Empty list | Pass | 200, count 0 |
| X5 | `GET /staff/{id}` of a Shop2 staff member through `TEST M3RT Company` | 404 | Pass | 404 "Staff not found" |

Leftover from this run: a draft in `TEST M3RT Company` created with no staff (`45b97df9-7de3-4bc1-9489-2c6a29f938a2`). The rejected staff picks left nothing behind. The staff member `TEST M8XS Inactive Create` (created with `isActive: false` for the S-1 re-test) is in `TEST M3RT Company`.

### Findings

**S-1: Staff create schema lists `isActive`, but the route rejected it (Fixed, re-tested Dec 4)**

- Observed: the Swagger create body shows `name`, `phone`, and `isActive`. `POST /staff` with `isActive: false` returns 400 "unknown field isActive". The route accepts only `name` and `phone`.
- The requirements don't say whether a staff member can be created inactive. The route and the Swagger schema disagree.
- Fix (coding agent): `POST /staff` accepts `isActive`, and the create path reads it. Re-test S7: 201 with `isActive: false`.

### Records from this run

- Staff: `TEST M7ST Asha Rao` (`1c53738f-0fa6-4db6-9807-89905250cf17`, deactivated), `TEST M7ST Ravi` (`3e63828e-7270-4cd5-9c78-c2d5e9454773`, deactivated), `TEST M7ST Meera` (`027936cf-f1b2-4bd2-bbee-fa94947f8561`, inactive). One active record named `TEST M7ST Meera` was created as `TEST M7ST Conf` and renamed. Its ID was not recorded.
- Sales on `TEST M3RT Company`, customer `TEST M5RC Cust`, product `TEST M5RC Soap 2` (2 pieces): `INV/2026-27/0009` (staff `TEST M7ST Asha Rao`, kept after rename and deactivation) and `INV/2026-27/0010` (staff cleared after the deactivation refusal).

## Client endpoints (Neon audit, Dec 4) — tested

The coding agent built the seven items in `client/docs-client/03-required-backend-endpoints.md`. No migration is needed: restart the dev API and test. The e2e suite covers them (`test/e2e/client-endpoints.test.ts`, 72 of 72 pass). Use a TEST shop, not Demo or Sharma, especially for the document series, because a prefix change is permanent once a document posts.

**Defaults decided by the coding agent** (tell the user if any looks wrong):

- "Today" is the date in India (IST), not UTC. Every route that judges expiry takes `asOfDate` (YYYY-MM-DD) to override it.
- "Expiring soon" means an expiry from `asOfDate` up to `asOfDate + expiringWithinDays`. The default is 30; the allowed range is 1 to 365. "Expired" means before `asOfDate`. "Valid" means no expiry, or later than the window.
- Dashboard GST for the period: output tax = posted sales − posted credit notes; input tax = posted purchase bills − posted debit notes; `netLiability` = output − input. It can be negative, meaning input credit exceeds output.
- Dashboard balances (receivables, payables, unapplied credit) are current totals, not limited to the period.
- `due` on list rows is `null` for drafts.
- Document series prefix: 1 to 3 letters, digits or hyphens, saved in capitals. This is because GST caps an invoice number at 16 characters and `PREFIX/2026-27/0001` already uses 13 without the prefix.

### What to test

| # | Area | Check | Expected | Result |
|---|---|---|---|---|
| N1 | Dashboard | `GET /companies/{id}/dashboard` | 200 with `asOfDate`, `period` "today", `fromDate`, `toDate`, `kpis`, `gstSummary`, `series` (14 days, last = today), `lotAlerts`, `draftCounts`, `recentDocuments` (up to 10 posted documents of any type, newest first) | Pass. 200 with all keys. 14-day series ends today. 10 newest posted documents of mixed types |
| N2 | Dashboard | `?period=7d&asOfDate=X` and `?period=month&asOfDate=X` | `fromDate` = X − 6 days, and the 1st of X's month | Pass. period=7d gives fromDate 2026-11-28. period=month gives 2026-12-01 |
| N3 | Dashboard | Post a sale and a purchase on one day, then `?asOfDate=` that day | `salesPostedTotal`, the retail/wholesale split, `receiptsTotal`, `purchasesPostedTotal` and the GST figures match the posted documents | Pass. Today: sales 512 (retail 400, wholesale 112), receipts 160, purchases 1215, output tax 44.14, input tax 105.20, net -61.06. All match the posted documents |
| N4 | Dashboard | `kpis.customerReceivablesTotal` / `supplierPayablesTotal` | Equal the sum of `balance` in `/customer-balances` and `/supplier-balances` for parties that owe (no unapplied credit in the shop) | Pass. Receivables 3862 equal the sum of positive customer balances. Payables 1215 equal the supplier balance. Cash credit (-60) is excluded and shown as unapplied credit (see notes) |
| N5 | Dashboard | `lotAlerts` | Counts only lots with stock. Items are expired first, then expiring soon, at most 10 | Pass. Default 30 days: 1 expired and 1 expiring soon, expired listed first. expiringWithinDays=10 drops the 16-day lot. The 10-item cap was not exercised |
| N6 | Dashboard | `period=year`, `chartDays=31`, `chartDays=6`, another user's shop | 400, 400, 400, 404 | Pass. period=year 400, chartDays=31 400, chartDays=6 400, another user's shop 404 |
| N7 | Products | `GET /products/{id}` of a product on any line (a draft counts) | `usedOnDocs: true`; a new product shows `false` | Pass for posted lines: true for products on posted or opening documents, false for a new product. Draft-only case not isolatable (see notes) |
| N8 | Products | Physical product with lots | `qtyOnHand`, `sellableQty` (stock in lots not expired on `asOfDate`), `lotCount` (all lots, as on `/stock`), `hasExpiredLot`, `hasExpiringSoonLot` (stock left only) | Pass. Expiry A product: qtyOnHand 14, sellableQty 12, lotCount 4 (as /stock), hasExpiredLot and hasExpiringSoonLot true |
| N9 | Products | Service product | The five stock fields are `null` | Pass. Service product: all five stock fields null |
| N10 | Products | `?search=` part of an HSN; `?gstPercent=5`; `?gstPercent=7` | Matches by HSN; only 5% products; 400 | Pass. HSN 3401 gives 7 products. gstPercent=5 gives only the 5% product. gstPercent=7 gives 400 |
| N11 | Products | POST / PATCH response | Also carries `usedOnDocs` and the stock fields | Pass. POST 201 and PATCH 200 carry usedOnDocs and the stock fields |
| N12 | Cash credit | Cash sale, then a credit note on it the same day, then `GET /customer-balances/{cashId}?asOfDate=` that day | `sameDayCreditAvailable` = the credit note total; next day 0 | Pass. Same-day credit 100 after a cash sale and its credit note. Next day 0 |
| N13 | Cash credit | Use part of it on another cash sale (`creditToApply`) the same day | `sameDayCreditAvailable` drops by that amount | Pass. 100 drops to 60 after 40 is applied on another cash sale the same day |
| N14 | Cash credit | Named customer | `sameDayCreditAvailable: null`; `asOfDate=30-11-2026` gives 400 | Pass. Named customer gives null. asOfDate=30-11-2026 gives 400 |
| N15 | Sales list | `search` (part of a doc number or customer name), `saleType`, `fromDate`, `toDate` | Filters apply, and `total` matches | Pass. search 0011 gives 1. Customer name gives 16 (Cash excluded). saleType=wholesale gives 1. Date range 2026-12-04 gives 4. Totals match rows |
| N16 | Sales list | Rows | `due` (posted: what is left after receipts, credit notes and applied credit; draft: `null`) and `supplyType` | Pass. Posted due: 0 (paid) and 200 (open). Draft due null. supplyType intra |
| N17 | Sales list | `fromDate` after `toDate`; `saleType=bulk`; `fromDate=2026-02-30` | 400 each | Pass. 400 each: fromDate after toDate, saleType=bulk, fromDate=2026-02-30 |
| N18 | Purchase list | `supplierId`, `search` (doc number or supplier name), `fromDate`, `toDate` | Filters apply | Pass. supplierId gives 2 rows. Search by document part 2. Search by supplier name 2. Date range 2. Unknown supplier 0 |
| N19 | Purchase list | Rows | `due` and `supplyType` as for sales | Pass. Due 235 and 980 (unpaid). supplyType intra |
| N20 | Stock lots | Rows | `expiryStatus`, `sourceType` (`purchase_bill` or `opening_stock`), `sourceId`, `sourceDocNo`, `sourceDocDate` | Pass. expiryStatus, sourceType (purchase_bill and opening_stock), sourceId, sourceDocNo, sourceDocDate present |
| N21 | Stock lots | `?expiryStatus=expired`, `expiring_soon`, `valid`, with `asOfDate` and `expiringWithinDays` | Filters by the rules above; `expiryStatus=old` and `expiringWithinDays=0` give 400 | Pass. expiryStatus=old 400. expiringWithinDays=0 400. Expired as of 2027-01-15 gives 2 lots. Expiring soon as of 2026-12-01 with 30 days gives 1. A 5-day window gives 0 |
| N22 | Series | `GET /companies/{id}/document-series` | 7 rows for the current FY: `docType`, `fy`, `prefix`, `nextNumber`, `nextDocNo`, `editable` (true until the first document of that type posts in that FY) | Pass. 7 rows for 2026-27 with all fields. editable true |
| N23 | Series | `PATCH /document-series/sale_invoice` `{ "prefix": "bil" }` in a TEST shop with no invoice posted this FY, then post an invoice | 200 with prefix `BIL`; the invoice number is `BIL/2026-27/0001` | Pass. PATCH 200 with prefix BIL. First posted invoice BIL/2026-27/0001 (TEST M9DB Series Shop) |
| N24 | Series | PATCH again after that post | 400 "... already posted in 2026-27; its prefix cannot change" | Pass. 400 'a sale_invoice is already posted in 2026-27; its prefix cannot change' |
| N25 | Series | Prefix `TOOLONG`, `A/B`; another type's prefix (`RCT`); docType `invoice`; `fy: "2026-28"`; unknown field | 400, 400, 409, 400, 400, 400 | Pass. TOOLONG 400. A/B 400. RCT 409 'prefix RCT is already used by receipt in 2026-27'. docType invoice 400. fy 2026-28 400 (wording, see CL-1). Unknown field 400. Prefix unchanged |
| N26 | Series | `GET ?fy=2027-28` after N23 | `sale_invoice` shows `BIL` (a new year inherits the latest earlier prefix), `nextNumber` 1 | Pass. fy=2027-28: sale_invoice BIL, nextNumber 1, nextDocNo BIL/2027-28/0001. All seven types listed |
| N27 | Series | Non-owner or another user's shop | 404 | Pass. GET and PATCH on TEST M4UN Shop (another user's) give 404 'Company not found' |
| N28 | Swagger | New query parameters and the document-series body | Shown on each route | Pass. Spec lists dashboard period, chartDays, asOfDate, expiringWithinDays; document-series fy; PATCH prefix and fy with descriptions; lot filters; product and list query parameters |

## Client endpoints results (Dec 4)

Tested on Dec 4, 2026 against the dev API restarted by the user. All 28 checks pass, with the notes below. Two TEST shops were used. `TEST M3RT Company` (`fcf8dd2e-79ef-4725-8cbf-c31f097406fe`) carries the main checks. `TEST M9DB Series Shop` (`d1725176-fb96-4ae3-a6de-eb2d4d785f68`, GSTIN `27ABCDE1234F1Z0`, state 27) was created for the document series, because a prefix change is permanent once an invoice of that type posts in the year. Demo and Sharma were not changed. The e2e suite was not re-run here; these results come from calling the API directly.

### Data left in the TEST shops

- `TEST M3RT Company`: supplier `TEST M9DB Supplier`. Products `TEST M9DB Fresh` (HSN 3401, 12%), `TEST M9DB Five` (HSN 1905, 5%; renamed and back), `TEST M9DB Service` (service, HSN 998314, 18%), `TEST M9DB Draft Only` (opening stock `OS/2026-27/0007`, 5 pieces). Expiry lots on `TEST M5RC C3 Expiry A`: `M9DB-SOON` (expires 2026-12-20, 5 pieces) and `M9DB-OLD` (expired 2026-11-30, 2 pieces). Purchase bills `PB/2026-27/0001` (980) and `PB/2026-27/0002` (235). Sales `INV/2026-27/0011` (200, open), `INV/2026-27/0012` (cash 100), `INV/2026-27/0013` (cash 60 plus 40 credit), `INV/2026-27/0014` (wholesale 112, open). Credit note `CN/2026-27/0001` (100, Cash customer, same day). Receipts `RCT/2026-27/0001` and `RCT/2026-27/0002`.
- `TEST M9DB Series Shop` (new): sale prefix `BIL` is now fixed for 2026-27 (`BIL/2026-27/0001` posted, cash 100). Opening stock `OS/2026-27/0001` for `TEST M9DB Series Item` (10 pieces).

### Findings and decisions

- **CL-1 (Verified Dec 4).** `PATCH /document-series/sale_invoice` with `"fy": "2026-28"` returns 400 "fy must look like 2026-27". The refusal is right, because a financial year runs from 2026-27 to 2027-28, but the message reads as if the format were fine. Suggested wording: "fy must be one financial year, like 2026-27".
  - Fix (coding agent): the message is now "fy must be one financial year, like 2026-27". Re-test Dec 4: passed. The same request returns 400 with that text.
- **CL-2 (Verified Dec 4).** Re-test Dec 4 on `TEST M3RT Company`: (1) draft with expiry 2026-11-30 and `docDate` 2026-12-04 gives 400 with the message below; (2) draft with expiry equal to `docDate` gives 201, moving `docDate` to 2026-12-05 gives 400, and the unchanged draft posts with 200 as `PB/2026-27/0003`; (3) opening stock with expiry 2026-11-30 posts with 200 as `OS/2026-27/0008`. Left in the shop: `PB/2026-27/0003` (3 pieces, lot expiry 2026-12-04, batch `RT-EQ`) and `OS/2026-27/0008` (2 pieces, expired lot, batch `RT-OPEN-PAST`). Fix (coding agent): a purchase line whose expiry date is before the bill date is refused at draft create, at draft update (including a change to only `docDate`), and at post, with 400 "lines[N] (product name): expiry date is before the bill date; expired stock cannot be bought". `N` counts from 0. An expiry on the bill date itself is accepted. Opening stock is not changed: a shop going live may still hold expired stock that it must record and return. Lots already posted, such as `M9DB-OLD`, stay as they are. Re-test: (1) a draft with an expiry before `docDate` gives 400; (2) a draft with expiry equal to `docDate` gives 201, moving `docDate` one day later gives 400, and the unchanged draft posts with 200; (3) opening stock with a past expiry still posts. Original finding: A purchase line accepts an expiry date earlier than the bill date and posts it. The purchase form has no check on expiry, while sales refuse an expired lot. Example: bill dated 2026-12-04 with `M9DB-OLD` expiry 2026-11-30 posted with 200 (the lot is held, never sold, and shows in the expired alerts). `M9DB-OLD` (expired 2026-11-30) was posted on Dec 4 and is held as an expired lot. It is never sold, and it appears in the expired alerts. `v1-requirements.md` does not say whether expired stock can be bought. Options: (a) keep it allowed, for stock that is returned or written off; (b) refuse it at purchase, as the sale side refuses expired lots.

### Notes that are not failures

- N4: receivables equal the sum of positive customer balances (3862). The Cash customer's −60 credit is excluded from that sum and shown separately as unapplied credit (60). This matches the stated definition ("parties that owe").
- N5: the "at most 10" cap was not exercised, because only two lots were in alert.
- N7: the draft-only case cannot be isolated. A draft needs stock (creating one on a product with no stock returns 400 "not enough stock"), and stock only comes from posted documents, which already count as use. The posted-line case passes.
- N6, N12 to N14: the dashboard and balance endpoints use IST for "today", as the coding agent described.

## v1.1 MRP, service price, and bill discount (Dec 8) — ready to test

The coding agent built `docs/v1.1-mrp-and-service-price-api-plan.md`. **Migration `008_mrp_service_price_bill_discount.sql` must be run on the dev DB first** (`npm run db:migrate`), then restart the dev API. The e2e suite covers it (`test/e2e/mrp.test.ts`; the whole suite passes 81 of 81). Use a TEST shop. Lots posted before the migration have `mrp: null` and are not capped.

**Decisions made by the coding agent** (tell the user if any looks wrong):

- Error lines are numbered from 1, as the plan words them ("Line 1 (...)"). On a sale, a line that spans lots is stored as one line per lot, so the number counts stored lines, not typed lines.
- The draft-time auto pick (products without batch tracking) still picks by expiry and does not skip low-MRP lots. If the earliest lot's MRP is below the rate, the draft save gives the MRP 400. Only the re-pick at post skips such lots, as the plan asks.
- Products still refuse a field named `mrp`; MRP lives on lots only.

### What to test

| # | Area | Check | Expected | Result |
|---|---|---|---|---|
| M1 | Product | Create a service with `servicePrice: 250`; GET it and list `?type=service` | 201 and `servicePrice: 250` everywhere; `nextLotMrp: null` | Pass. 201 with servicePrice 250 on GET by id and on `?type=service` list; nextLotMrp null. |
| M2 | Product | `servicePrice` on a physical product (create and PATCH); `servicePrice: 1.234`; `-1` | 400 "servicePrice is only allowed on service products"; 400 "at most 2 decimal places"; 400 "zero or greater" | Pass. Physical create and PATCH: 400 "servicePrice is only allowed on service products". 1.234: 400 "servicePrice supports at most 2 decimal places". -1: 400 "servicePrice must be zero or greater". Wording is close to the plan text but the same rule. |
| M3 | Product | Sell the service, then PATCH `servicePrice: 300` and then `null` | 200 each, `usedOnDocs: true` | Pass. Service sold and posted (200). PATCH 300: 200, usedOnDocs true. PATCH null: 200, servicePrice null. |
| M4 | Product | PATCH an unused service with `servicePrice` to `{ "type": "physical" }` | 200, `servicePrice: null` | Pass. Unused service (usedOnDocs false) with servicePrice 100, PATCH type physical: 200, servicePrice null. |
| M5 | Opening stock | Line with `unitCost: 60, mrp: 50` | 400 "Line 1 (name): unit cost (60.00) exceeds MRP (50.00)" | Pass. 400 "Line 1 (TEST MRP Item A): unit cost (60.00) exceeds MRP (50.00)". |
| M6 | Opening stock | Make a derived unit of 12 pieces. Post 1 box at `unitCost: 80, mrp: 100`, plus a line with `mrp: null` | 200. `lines[0].mrp` 100, its lot `mrp` 8.3333; the other line and lot `mrp` null | Pass. Box of 12 pieces at unitCost 80, mrp 100: posted 200; line mrp 100; lot qty 12, mrp 8.3333. The no-MRP line has mrp null on line and lot. |
| M7 | Stock / product | `GET /stock/lots` for that product; `GET /products/{id}?asOfDate=` | Lot `mrp: 8.3333`; product `nextLotMrp: 8.3333` (the next lot a sale would pick, per base unit, same 4 decimals as the lot) | Pass. Lot mrp 8.3333. Product nextLotMrp 8.33 (asOfDate 2026-12-09). Changed Dec 9 at the product manager's request: `nextLotMrp` now returns 8.3333, so a cart preview of 8.3333 × 12 shows 100.00, not 99.96. Re-test: pass. Product `nextLotMrp` returns 8.3333, the same as the lot. |
| M8 | Sale MRP | Retail (inclusive) sale of 1 box at 100.00; then at 100.01 | 201 with `lines[0].mrp` 100 and `lineTotal` 100; 400 "Line 1 (name): selling total including GST (100.01) exceeds MRP cap (100.00, MRP 100.00/unit)" | Pass. 100.00: 201, lineTotal 100, line mrp 100. 100.01: 400 "Line 1 (TEST MRP Box Item): selling total including GST (100.01) exceeds MRP cap (100.00, MRP 100.00/unit)". |
| M9 | Sale MRP | PATCH the 100.00 draft to `taxMode: exclusive`, then to `saleType: wholesale` (no lines sent) | 400 each (total 112.00 over the cap) | Pass. taxMode exclusive: 400, total 112.00 over cap 100.00. saleType wholesale (no lines sent): 400 with the same message. |
| M10 | Sale MRP | Wholesale at rate 89 (99.68), then at 90 (100.80) | 201; 400 | Pass. Wholesale at 89: 201, taxMode exclusive (default), lineTotal 99.68. At 90: 400 with 100.80 over cap 100.00. |
| M11 | Sale MRP | Rate 110 with `discountAmount: 10`; then PATCH `discountAmount: 5` | 201, `lineTotal` 100; 400 (105.00 over the cap) | Pass. Rate 110 with line discountAmount 10: 201, lineTotal 100. PATCH discountAmount 5: 400 "Line 1 (TEST MRP Box Item): selling total including GST (105.00) exceeds MRP cap (100.00, MRP 100.00/unit)". |
| M12 | Sale MRP | Sell a lot with no MRP at any rate | 201, `lines[0].mrp: null` | Pass. 201, lines[0].mrp null. |
| M13 | Purchase MRP | Exclusive bill, 10 at 100, 12% GST, `mrp: 110` | 400 "Line 1 (name): purchase total including GST (1120.00) exceeds MRP cap (1100.00, MRP 110.00/unit)". `mrp: 112` and `mrp: null` give 201 | Pass. Exclusive 10 at 100, mrp 110: 400 "Line 1 (TEST MRP Item A): purchase total including GST (1120.00) exceeds MRP cap (1100.00, MRP 110.00/unit)". mrp 112: 201 (lineTotal 1120). mrp null: 201. |
| M14 | Purchase MRP | Inclusive bill, 10 at 110, `mrp: 110`; PATCH `taxMode: exclusive` | 201; 400 | Pass. Inclusive 10 at 110, mrp 110: 201, lineTotal 1100. PATCH taxMode exclusive: 400 "... purchase total including GST (1232.00) exceeds MRP cap (1100.00, MRP 110.00/unit)". |
| M15 | Purchase MRP | Exclusive, 10 at 100, `mrp: 110`, `discountAmount: 30`; PATCH `discountAmount: 10`; PATCH `50` and post | 201 with `lineTotal` 1086.40; 400; 200, lot `mrp` 110 and `unitCost` 95 | Pass. Line discountAmount 30: 201, lineTotal 1086.40. PATCH discountAmount 10: 400 (1108.80 over cap). PATCH discountAmount 50: 200 (1064.00). Posted 200; lot mrp 110, unitCost 95. |
| M16 | Re-pick | Product without batch tracking: lot A (1 piece, MRP 200, earlier expiry) and lot B (5 pieces, MRP 50). Two drafts each sell 1 at 150 (both pick lot A). Post the first, then the second | First 200; second 409 "... remaining lots have a lower MRP ..." and stays a draft. With lot B at MRP 200, the second posts from lot B | Pass. Both drafts picked lot A (mrp 200). First post 200. Second post 409: "stock on a lot picked for this draft has changed and the remaining lots have a lower MRP than this line's selling price; review the rate and save the draft again". Second draft stayed draft. Part 2 (second product, lot B at mrp 200): second post 200 from lot B. |
| M17 | Bill discount | Exclusive purchase, lines at 100, 0 (free), 100, 100, `discountAmount: 100` | `billDiscountShare` 33.33, 0, 33.34, 33.33 (sum 100). Header totals equal the sum of the lines | Pass. Exclusive bill, lines 100 / 0 / 100 / 100, discountAmount 100: billDiscountShare 33.33 / 0 / 33.34 / 33.33 (sum 100). Header taxableTotal 200, grandTotal 224 (equals sum of line totals). |
| M18 | Bill discount | `discountAmount: 301` on that bill; PATCH `discountAmount: 400`; PATCH lines down to one line at 50 | 400 "bill discountAmount (301.00) cannot exceed subtotal after line discounts (300.00)"; 400; 400 | Pass. discountAmount 301: 400 "bill discountAmount (301.00) cannot exceed subtotal after line discounts (300.00)". PATCH 400: 400 "bill discountAmount (400.00) cannot exceed subtotal after line discounts (300.00)". PATCH lines down to one line at 50: 400 "bill discountAmount (100.00) cannot exceed subtotal after line discounts (50.00)". |
| M19 | Bill discount | Post M17 | Lot `unitCost` 66.67, 0, 66.66, 66.67 (after the discount) | Pass. Posted 200. Line taxable values 66.67 / 0 / 66.66 / 66.67, and the lots have unitCost 66.66, 0, 66.67, 66.67 (same set; lots are linked by purchaseLineId). |
| M20 | Bill discount | Retail sale: 5% item at 105 and 18% item at 118, `discountAmount: 22.30` | Shares 10.50 and 11.80; taxable 90 and 90; totals 94.50 and 106.20; grand 201, round-off 0.30 | Pass. Shares 10.50 and 11.80 (sum 22.30). Taxable 90 and 90. lineTotal 94.50 and 106.20. Header taxableTotal 180, CGST 10.35, SGST 10.35, grandTotal 201, roundOff 0.30. |
| M21 | Bill discount | Wholesale: both at 100, `discountAmount: 20`; then PATCH `discountAmount: 0` | Shares 10 and 10, taxable 90 each; then shares 0, taxable total 200 | Pass. Wholesale (default exclusive), discountAmount 20: shares 10 and 10, taxable 90 each, grandTotal 201. PATCH discountAmount 0: shares 0, taxableTotal 200. |
| M22 | Returns | Purchase 3 at 100 with `discountAmount: 10`, post. Debit note qty 1, then qty 2 | Taxable 96.67, then 193.33 (sum 290, the bill line's taxable). No "exceeds the value left" | Pass. Purchase 3 at 100, discountAmount 10: taxableTotal 290. Debit note qty 1: taxableValue 96.67. Debit note qty 2: taxableValue 193.33. Both posted. No "value left" error. |
| M23 | Returns | Retail sale 3 at 100 with `discountAmount: 10`, post. Credit note qty 1, then qty 2 | Line totals 96.67, then 193.33 (sum 290). No "exceeds the value left" | Pass. Retail sale 3 at 100 (mrp 150, discountAmount 10): lineTotal 290, billDiscountShare 10. Credit note qty 1: lineTotal 96.67. Credit note qty 2: lineTotal 193.33. Both posted. |
| M24 | Print | Prints of M19, M23's sale, a credit note, and a debit note | Header `discountAmount` (0 on notes). Lines `billDiscountShare` (0 on notes) and `mrp` per line unit (sale and credit note from the lot; purchase from the line; debit note from the purchase line) | Pass. Purchase print (M17 bill): discountAmount 100; billDiscountShare 33.33 / 0 / 33.34 / 33.33; mrp null (purchase lines had no mrp). Sale print: discountAmount 10; billDiscountShare 10; mrp 150. Credit note: discountAmount 0; billDiscountShare 0; mrp 150. Debit note: discountAmount 0; billDiscountShare 0; mrp null (its purchase line had no mrp, so this is a weak check). |
| M25 | Swagger | Product, opening stock, purchase bill, and sale bodies | Show `servicePrice`, `lines[].mrp`, and header `discountAmount` | Partial. Swagger request schemas show servicePrice (products), lines[].mrp (opening stock and purchase bill), and header discountAmount (purchase and sale). The sale request has no line mrp (it comes from the lot), and the sale invoice GET response has only a description, so lines[].mrp on a sale is not visible in Swagger. Re-test: pass. The 200 schema for `GET /sale-invoices/{id}` lists `lines[].mrp` and `billDiscountShare`. |

## v1.1 MRP results (Dec 9)

Test shop: `TEST M11MRP Shop` (company `e9425d76-35cc-41a7-b449-3086dda8c966`, GSTIN built from base `27ABCDE5678G1Z`, state 27). Created fresh for this round. Demo, Sharma and the other TEST shops were not touched. Migration 008 was already applied and the API was restarted, as the user said.

Result: 24 of 25 pass; M25 is partial (see its row). No code bug found in the MRP, service price, or bill discount rules.

Notes for the reader:

- M2 wording: the API says "servicePrice supports at most 2 decimal places" and "servicePrice must be zero or greater". The plan's shorter phrases are contained in those messages. Fine, but if the client shows these, use the API text.
- M21: the first attempt was sent with taxMode inclusive by mistake (test error, not an API error). It was redone with the wholesale default (exclusive), and the result above is from the redo.
- M24 debit note: the purchase bill used for M22 had no MRP on its lines, so the debit note shows mrp null. Prints for purchase lines with MRP are not covered by this run.
- Left as drafts on purpose: the M8 to M14 drafts, M20 and M21 extra drafts, and M16 draft after the 409. Delete them if the shop is reused.
- Swagger gap: sale-invoices GET documents only a description for its 200 response, so response fields (including lines[].mrp) are not visible in Swagger. Request bodies are documented correctly.
  - Fix (coding agent, Dec 9): Swagger now shows response schemas for products (get, list, create, update), `GET /stock/lots`, the five stock documents (get, create, update, post) and the four item prints, including `mrp`, `billDiscountShare`, `discountAmount`, `servicePrice` and `nextLotMrp` with their units. Re-test M25: open `/mretail/api/docs`, expand `GET /sale-invoices/{id}`, and check that the 200 schema lists `lines[].mrp` and `billDiscountShare`.

## v1.1.1 Card mode and payment details (Dec 9) — tested, 15 of 15 pass

The coding agent built `docs/v1.1.1-card-upi-payment-details-api-plan.md`. **Migration `009_card_upi_payment_details.sql` must be run on the dev DB first** (`npm run db:migrate`), then restart the dev API. The e2e suite covers it (`test/e2e/payment-details.test.ts`; the whole suite passes 85 of 85). Use a TEST shop.

Rules: `mode` is `cash`, `upi`, `card`, or `bank`. Optional `referenceNo` (any mode but cash, up to 100 characters), `upiId` (upi only, `name@bank`), `cardLast4` (card only, 4 digits) and `cardNetwork` (card only: visa, mastercard, rupay, amex, other; any case, saved in lower case). `""` or `null` means none. Receipts and payments made before the migration show all four as `null`.

**Decisions made by the coding agent** (tell the user if any looks wrong):

- On a draft PATCH, details not sent stay when they still fit the mode, and are cleared when they do not. Example: a card draft with `referenceNo` switched to `upi` keeps `referenceNo` and drops `cardLast4` and `cardNetwork`. A field sent in the same request that does not fit the mode gives 400.
- Sending `""` for one detail on PATCH clears just that one.
- Any other field, like `cardNumber` or `cvv`, is refused as an unknown field (400).
- Inline receipts on a sale (or payments on a purchase bill) saved together have no fixed order in the response; sort by mode or id if order matters.

### What to test

| # | Area | Check | Expected | Result |
|---|---|---|---|---|
| P1 | Receipt | Card receipt on a posted credit sale with `cardLast4: "4242"`, `cardNetwork: "VISA"`, `referenceNo: "RRN123456"`; post it | 201 then 200; `mode: card`, `cardNetwork: "visa"`, other details as sent, `upiId: null` | Pass. Card receipt create 201 (cardLast4 4242, cardNetwork VISA stored as visa, referenceNo RRN123456, upiId null). Post 200. GET shows the same values. |
| P2 | Receipt | Card receipt with all four details `null` | 201, all four `null` | Pass. Card receipt with all four details null: 201, all four null. |
| P3 | Payment | UPI payment with `referenceNo: "UTR432198765432"`, `upiId: "supplier@okaxis"`; another with both `""` | 201; second has both `null` | Pass. UPI payment with referenceNo UTR432198765432 and upiId supplier@okaxis: 201, details kept. UPI payment with both empty strings: 201, both null. |
| P4 | Payment | Bank payment with `referenceNo: "NEFT998877"`; card payment with `cardLast4: "0005"`, `cardNetwork: "rupay"` | 201 each, details as sent | Pass. Bank payment with referenceNo NEFT998877: 201. Card payment with cardLast4 0005 and cardNetwork rupay: 201, details kept. |
| P5 | Validation | `cardLast4` `"123"`, `"12345"`, `"12ab"`, number `4242`; `cardNetwork: "diners"`; `upiId: "not-a-vpa"` and `"ravi kumar@okhdfc"`; `referenceNo` of 101 characters; `mode: "cheque"` | 400 each with a message naming the field | Pass. All 9 cases 400 naming the field: cardLast4 "123", "12345", "12ab" -> "cardLast4 must be 4 digits"; cardLast4 number 4242 -> "cardLast4 must be a string"; cardNetwork diners -> "cardNetwork must be visa, mastercard, rupay, amex, or other"; upiId not-a-vpa and "ravi kumar@okhdfc" -> "upiId must be a UPI ID like name@bank, at most 100 characters"; referenceNo of 101 characters -> "referenceNo must be at most 100 characters"; mode cheque -> "mode must be cash, upi, card, or bank". |
| P6 | Mode fit | `cardLast4` on upi; `upiId` on card; `referenceNo` on cash; `upiId` on bank; `cardNetwork` on bank | 400 "... is only allowed for card mode" / "upi mode" / "... is not allowed for cash mode" | Pass. cardLast4 on upi: "cardLast4 is only allowed for card mode". upiId on card: "upiId is only allowed for upi mode". referenceNo on cash: "referenceNo is not allowed for cash mode". upiId on bank: "upiId is only allowed for upi mode". cardNetwork on bank: "cardNetwork is only allowed for card mode". All 400. |
| P7 | Draft switch | Card draft receipt (`4242`, `visa`, `RRN1`) PATCH `{ mode: "upi" }` | 200, `referenceNo: "RRN1"`, card fields `null` | Pass. Card draft (4242, visa, RRN1) PATCH mode upi: 200. referenceNo RRN1 kept; cardLast4 and cardNetwork null. |
| P8 | Draft switch | Then PATCH `{ mode: "cash", referenceNo: "ABC" }`; then `{ mode: "cash" }` | 400; then 200 with all four `null` | Pass. PATCH mode cash with referenceNo ABC: 400 "referenceNo is not allowed for cash mode". PATCH mode cash alone: 200, all four null. |
| P9 | Posted | PATCH a posted receipt or payment with any detail | 400 "posted ... cannot be changed" | Pass. PATCH posted receipt: 400 "posted receipt cannot be changed". PATCH posted payment: 400 "posted payment cannot be changed". |
| P10 | POS split | Cash customer sale of 300 with receipts cash 100, card 100 (`4242`, `Mastercard`, `RRN777`), upi 100 (`walkin@ybl`, `UTR777`); post; GET it | All three posted with details intact; `cardNetwork: "mastercard"` | Pass. Cash customer sale of 300 (retail inclusive) with cash 100, card 100 (4242, Mastercard stored as mastercard, RRN777), upi 100 (walkin@ybl, UTR777). Posted 200; GET shows all three posted with details. Receipts come back in a different order from the input, which the plan allows. |
| P11 | Purchase | Purchase bill with inline card (`1234`, `rupay`) and upi (`supplier@okaxis`, `UTR888`) payments; post; GET it | Both posted with details intact | Pass. Purchase bill with inline card (1234, rupay) and upi (supplier@okaxis, UTR888) payments: draft 201, post 200, details intact on GET. Order differs from input (allowed). |
| P12 | Read | `GET /receipts?saleInvoiceId=`, `GET /payments/{id}` | Details on each row | Pass. GET /receipts?saleInvoiceId= 200: each row has mode and the four fields. GET /payments/{id} 200 with details (card 0005, rupay). |
| P13 | Print | `GET /receipts/{id}/print` and `GET /payments/{id}/print` for card ones | `mode: "card"` and all four detail fields | Pass. Receipt print: mode card, referenceNo RRN123456, cardLast4 4242, cardNetwork visa. Payment print (card 0005 rupay): all four fields present. |
| P14 | Ledger | `GET /customer-balances/{id}` and `GET /supplier-balances/{id}` | `receipts[]` / `payments[]` rows carry the four details | Pass. Customer balance receipts[] (card, RRN123456, 4242, visa) and supplier balance payments[] (UPI, bank, card rows) carry the four fields. |
| P15 | Swagger | `/mretail/api/docs`: receipt and payment bodies, inline `receipts[]` / `payments[]`, and responses for receipts, payments, and their prints | `mode` enum has `card`; the four detail fields show on requests and responses | Pass. Swagger: payment and receipt mode enum is cash, upi, card, bank. The four fields are in POST/PATCH bodies and in GET responses for receipts and payments, and in both prints. Inline receipts[] (sale GET) and payments[] (purchase GET) list the four fields in both request and response items. |

## v1.1.1 results (Dec 9)

Result: 15 of 15 pass. No code bug found.

Setup and notes for the reader:

- Migration 009 was not applied on the dev DB at the start. Every receipt and payment create returned 500, and the API log said `column "reference_no" of relation "receipts" doesnot exist`. The report said to run the migration first, so the first test run hit this. I ran `npm run db:migrate` (it applied `009_card_upi_payment_details.sql`). The dev server reloads on file change, so the API came back on its own. Put the migration step ahead of any future test round.
- Test shop: `TEST V111 Shop` (company `82c2e607-75b1-453e-9c98-7db1a35cda74`, GSTIN `27ABCDE5691G1ZD`, state 27). Created fresh. Uses the built-in Cash customer (`isCash` true) for P10. Demo, Sharma, and the other TEST shops were not touched.
- Left as drafts on purpose: P2 card receipt (100) and the P7 receipt (cash, 10, after the P8 switch). Delete them if the shop is reused.
- Order of inline receipts[] and payments[] in responses differs from the request order (P10, P11). The plan says this is allowed.
- Review (coding agent, Dec 9): results match the code. Migration 009 checked on dev after this run: each of `payments` and `receipts` has one `mode` check (cash, upi, card, bank) plus the details-to-mode check, the old `001` checks are gone, and older rows have null details. Not covered by this run but covered by the e2e suite: clearing one detail with `""` on PATCH, refusing `cardNumber`, and a mode mismatch in a sale's inline `receipts[]`. Process note: dev migrations are run by the user; a tester should stop and ask rather than run `db:migrate`.

## v1.2 Reports (Dec 10) — tested, 13 of 15 pass; R5 and R11 closed on review

The coding agent built `docs/v1.2-reports-api-plan.md`. **No migration.** The API has two new npm packages (`exceljs`, `pdfkit`), already installed; restart the dev API if it did not reload on its own. The e2e suite covers it (`test/e2e/reports.test.ts`; the whole suite passes 91 of 91). Use a TEST shop with a few posted sales, purchases, receipts, payments, credit and debit notes, and lots with near and past expiry dates. Do not run `db:migrate`.

Routes, all `GET` under `/companies/{companyId}/reports`: `sales`, `purchases`, `stock`, `expiry`, and each with `/export?format=xlsx|pdf` (same filters, no `limit`/`offset`). JSON shape: `{ meta, summary, items, total, limit, offset }`. `limit` defaults to 50, at most 100.

**Decisions made by the coding agent** (tell the user if any looks wrong):

- Another company's reports return 404 "Company not found", like every other route, not the 403 the plan mentions.
- An unknown or other-shop `customerId`, `staffId` or `supplierId` gives 400 "... is not a customer / staff member / supplier of this shop", rather than an empty report.
- Stock quantities are current stock. `asOfDate` only decides which lots count as expired.
- The PDF uses the built-in Helvetica font, which only covers Latin characters. `₹` prints as "Rs." and Hindi or other non-Latin text prints as "?". The Excel file keeps the original text. (Changed Dec 10: the PDF now prints Hindi and `₹`; see "v1.2 follow-ups".)

### What to test

| # | Area | Check | Expected | Result |
|---|---|---|---|---|
| R1 | Sales | `GET .../reports/sales` with no filters | 200; dates default to the 1st of this month to today (IST); only posted invoices; `summary.invoiceCount` equals `total` | Pass. 200. Dates default to 2026-12-01 to 2026-12-10 (IST). invoiceCount 5 equals total 5. Draft invoice INV draft (SE) is not in the list. |
| R2 | Sales | `fromDate`/`toDate`, `saleType`, `supplyType`, `customerId`, `staffId`, `paymentStatus=paid|due` | Rows and summary follow each filter; `meta.filters` echoes them with customer and staff names | Pass. saleType=wholesale: 1 row (INV/0004). supplyType=inter: same row. customerId: 3 rows, meta.filters.customerName set. staffId: 2 rows, staffName set. paymentStatus=paid: 1 row (INV/0002, due 0). paymentStatus=due: 4 rows, each due above 0. |
| R3 | Sales | An invoice with a partial receipt and a posted credit note | `paidAmount`, `creditNoteAmount` and `dueAmount` match the customer balance; due never below 0 | Pass. INV/0003 (grand 200, receipt 50, credit note 100): paidAmount 50, creditNoteAmount 100, dueAmount 50. All dueAmount values are 0 or more. Sum of customer dues (300 + 50 + 100) equals customer-balances balance 450. |
| R4 | Sales | `limit=2&offset=2` | 2 items; `summary` and `total` still cover every matching row | Pass. limit=2&offset=2: 2 items (INV/0003, INV/0004), total 5, limit 2, offset 2. summary is identical to the unpaged call. |
| R5 | Purchases | Same as R1 to R4 with `supplierId` and debit notes | `summary.billCount`, paid, debit note and due match the supplier balance | Partial (finding). supplierId, supplyType=inter, paymentStatus=paid and the summary paging all work: billCount 2, paid 650, debit notes 112, supplierId filter OK, PB/0003 is the only inter bill, paid lists PB/0002 and PB/0003 (due 0). But summary.dueTotal is 110 and supplier-balances balance is 22. The 88 gap is the unapplied credit on supplier-balances (unappliedCredit 88). PB/0002 has grand 224, payments 200 and debit note 112, so its due is clipped to 0 and the 88 excess is not in the purchase report. 110 minus 88 equals 22. The rule is by design, but "due matches the supplier balance" fails as written. Decision needed (see notes). |
| R6 | Stock | Default call; then `stockStatus=zero_stock|all`, `isActive=false|all`, `search`, `gstPercent` | Default shows active products with stock; `avgUnitCost`, values at cost and `nextLotMrp` match the lots | Pass. Default (in_stock, active): V111-A qty 99 and V12-EXP qty 27 (avg 40, value 1080). zero_stock: V12-ZERO only. all: 3 active physical products, service excluded. isActive=false: V12-OLD only. isActive=all with stockStatus=all: 4 products. search=v12-exp: V12-EXP only. gstPercent=18: V12-EXP only. nextLotMrp is null because no lot has an MRP. |
| R7 | Stock | `asOfDate` after a lot's expiry date | That lot's qty moves from `sellableQty` to `expiredQty` | Pass. V12-EXP at asOfDate 2026-12-10 (today): sellable 22, expired 5 (value 200). At asOfDate 2026-12-12: sellable 12 (480), expired 15 (600). The 10 pieces of B-TODAY (expiry 2026-12-10) moved from sellable to expired, and qtyOnHand stayed 27. |
| R8 | Expiry | Default call; then `status=expired|expiring_soon|valid|all`, `withinDays=7`, `search` by batch | Default (`at_risk`) shows expired and expiring soon; `daysToExpiry` is negative for expired, 0 on the day | Pass. Default at_risk: B-EXP-1 (expired, daysToExpiry -20), B-TODAY (expiring_soon, 0), B-SOON-1 (expiring_soon, 5). B-VALID-1 (valid, 202) is excluded. Summary: lotCount 3, expiredQty 5, expiringSoonQty 14, totalValueAtCost 760. status=expired: B-EXP-1 only. expiring_soon: B-TODAY and B-SOON-1. valid: B-VALID-1. all: 4 lots. withinDays=7 and default 30 give the same list here. withinDays=3 drops B-SOON-1 (5 days), so the window applies. search=B-SOON: B-SOON-1 only. |
| R9 | Validation | `fromDate` after `toDate`; `saleType=x`; `paymentStatus=x`; `gstPercent=7`; `withinDays=0` and `366`; `limit=101`; `customerId=abc`; a customer id from another shop | 400 each with a message naming the field | Pass. 400 for each: "fromDate cannot be after toDate"; saleType=x "saleType must be retail or wholesale"; paymentStatus=x "paymentStatus must be all, paid, or due"; gstPercent=7 "gstPercent must be 0, 5, 12, 18, or 28"; withinDays=0 and 366 "withinDays must be an integer from 1 to 365"; limit=101 "limit must be an integer from 1 to 100"; customerId=abc "customerId must be an id"; a customer from TEST M11MRP Shop "customerId is not a customer of this shop". Also supplyType=x and stockStatus=x are refused with messages that name the field. |
| R10 | Export | `format=xlsx` and `format=pdf` for each report | 200; `Content-Type` is the Excel or PDF type; `Content-Disposition: attachment; filename="sales-<from>-to-<to>.xlsx"` (stock and expiry use `<report>-<asOfDate>`) | Pass. All 8 exports return 200. xlsx Content-Type is spreadsheetml.sheet and pdf is application/pdf. Filenames: sales-2026-12-01-to-2026-12-10.xlsx, purchases-2026-12-01-to-2026-12-10.pdf, stock-2026-12-10.xlsx, expiry-2026-12-10.pdf. Magic bytes PK and %PDF- are correct. Stock with asOfDate=2020-01-01 is named stock-2020-01-01.xlsx. |
| R11 | Export | Open the files | Excel: shop name, filters, table header in row 5, totals row at the end. PDF: landscape, KPI boxes, header repeats on each page, totals row, "Page X of Y" | Partial. Excel (sales, read in the browser): sheet "Sales Report", row 1 shop name, row 2 GSTIN and address, row 3 period and filters, header in row 5 with pane frozen at row 5, 5 invoice rows, totals row 11 "Total (5 invoices)" with grand 1324, paid 550, credit notes 100 and due 674, which match the rows. PDF: valid, 1 page, but its text could not be read from here, so header, KPI boxes, repeated headers and "Page X of Y" still need a visual check by you. |
| R12 | Export | `format=csv` or none; filters that match nothing | 400 "format must be xlsx or pdf"; an empty match still downloads a file with a header and a zero totals row | Pass. format=csv: 400 "format must be xlsx or pdf". No format: 400 with the same message. Empty match (2020-01-01 to 2020-01-02): 200 for both xlsx (7149 bytes) and pdf (2118 bytes), each with a valid header. |
| R13 | CORS | Export request with `Origin: http://localhost:5173` | `Access-Control-Expose-Headers` includes `Content-Disposition` | Pass. The export response (checked with curl on a request that had no session, so 401) has Access-Control-Allow-Origin http://localhost:5173, Allow-Credentials true, and Access-Control-Expose-Headers Content-Disposition. The same CORS middleware runs on successful exports. |
| R14 | Access | Any report on a company the user is not a member of | 404 "Company not found" | Pass. A shop owned by another user (TEST M4UN Shop, 1a426b1e-...) and a random UUID both return 404 "Company not found" on sales, purchases, stock, expiry and the sales export. The two responses are identical. |
| R15 | Swagger | `/mretail/api/docs`, Reports routes | Filters listed per route; JSON routes show the response schema; export routes show `format` and a file response | Pass. Swagger lists all 8 routes. JSON routes list their filters and the response schema (meta, summary, items, total, limit, offset). Export routes list format and both file content types (spreadsheetml.sheet and application/pdf). |

Not easy to test by hand: the 10,000-row export limit (400 "Export is limited to 10,000 rows; narrow the filters and try again"). It is not covered by the e2e suite either.

## v1.2 results (Dec 10)

Result: 13 of 15 pass. R5 is a finding (see below). R11 is partial: the Excel file is checked, the PDF needs a visual check. No code bug found in the report math.

Data and setup:

- Test shop: `TEST V111 Shop` (company `82c2e607-75b1-453e-9c98-7db1a35cda74`). No migration was needed. The API was already running with the new packages.
- Added for this round: staff `TEST V12 Staff Asha`; customer `TEST V12 Inter Cust` and supplier `TEST V12 Inter Supplier` (state 29, inter-state); products `V12-EXP` (trackExpiry, GST 18, 4 lots: expired 2026-11-20, expiring today, expiring 2026-12-15, valid 2027-06-30), `V12-ZERO` (no stock), `V12-OLD` (deactivated), `V12-SVC` (service).
- Added sales: INV/0003 (partial receipt 50 and credit note 100), INV/0004 (wholesale, inter-state, staff), INV/0005 (credit sale, staff); one draft sale left out on purpose. Added purchase PB/0003 (inter-state, paid by bank 112) and a debit note of 112 on PB/0002.

Notes for the reader:

- R5 finding: the purchase report dueTotal (110) and the supplier balance (22) differ by the unapplied credit of 88 on PB/0002. Choices: (a) keep the per-bill clip and show an unappliedCreditTotal in the purchase summary, or (b) let a bill due go negative so the totals match the balance. The plan does not say which. The sales side has the same clip but cannot overshoot today, so it did not show. Check with the coding agent before the client relies on dueTotal.
- R11: the PDF text could not be read, so the layout is not verified. Please open one sales PDF and check the KPI boxes, the repeated header, the totals row and "Page 1 of 1".
- R13 was checked on an unauthenticated response. A signed-in export should carry the same header, but it was not read on a 200.
- R14 uses the other user shop from the Dec 2 test and a random UUID. Both return the same 404.
- Left as drafts: the SE sale draft (`41f438b9-...`, used for R1) and the earlier V111 drafts.
- Review (coding agent, Dec 10):
  - R5 is working as intended; the "matches the supplier balance" wording in the check was wrong. The plan sets each row's due to `GREATEST(0, grand - paid - notes)`, the same rule as `balance.service.ts`. A report row describes one document, while the balance describes the party. Excess from an over-settled bill becomes supplier credit (`unappliedCredit`), and when that credit is applied to a later bill it counts as paid on that bill. A negative due on the first bill would count it twice. So `dueTotal` = supplier balance + unapplied credit (110 = 22 + 88). The client should take the party balance from `/supplier-balances` and `/customer-balances`, not from the report. No change.
  - The sales side can overshoot too. A credit note is capped by the value left on the sale line, not by the invoice due, so a credit note on a paid invoice creates customer credit, and the same clip applies.
  - R11: the coding agent checked the PDF layout on a 75-row, 3-page sample sales PDF from the same code. Page 1 shows the shop header, filter lines, KPI boxes, Indian grouping, and long names cut with "...". The text of all pages shows the repeated table header, the totals row and "Page X of Y". The user then opened a 3-page sales PDF on Dec 10 and confirmed the layout.

## v1.2 follow-ups (Dec 10) — tested, 3 of 3 pass (PDF gaps closed on review)

The user decided on Dec 10 to add Hindi names to the PDF and an unapplied credit total; both are built (`docs/v1.2-reports-api-plan.md`, section 7, "Decisions"). No migration and no new npm packages; the font files are in `backend/assets/fonts/`. Restart the dev API if it did not reload. The e2e suite passes 91 of 91. Use `TEST V111 Shop`.

| # | Area | Check | Expected | Result |
|---|---|---|---|---|
| R16 | PDF Hindi | Create a customer named `श्री गणेश मेडिकल` and a product with a Hindi name; post a sale; export the sales and stock PDFs | Hindi names print as written, with joined letters (श्री, क्ष), not "?" or boxes; KPI money shows `₹`; long names end with "..." | Pass for Hindi names (user visual check, Dec 10: Hindi renders correctly). Test data on `TEST V111 Shop`: customer `श्री गणेश मेडिकल`, product `क्षमता टैबलेट` (SKU `V12-HI`, opening stock 5 pcs), and a posted sale of 1 pc at 20 to the customer. The PDFs were fetched (sales 24,144 bytes, stock 25,635 bytes; `Content-Disposition` is attachment). Opening them in a browser tab was blocked, and in-page text extraction could not read the Hindi glyphs. The `₹` character does appear in the sales PDF text. The "..." cut and the `₹` on the KPIs were not checked separately. |
| R17 | Unapplied credit | `GET .../reports/purchases?supplierId=<TEST V12 Inter Supplier or the PB/0002 supplier>` covering all its bills; same without `supplierId`; sales with and without `customerId` | With the party: `summary.unappliedCreditTotal` equals `unappliedCredit` on `/supplier-balances/{id}` (88 in the R5 data), and balance = `dueTotal` − `unappliedCreditTotal`. Without: `null` | Pass. With `supplierId`, `summary.unappliedCreditTotal` is 88, and `/supplier-balances/{id}` shows `unappliedCredit` 88 and `balance` 22 (`dueTotal` 110 − 88). Without a supplier, the value is `null`. Sales: `unappliedCreditTotal` 0 with the Hindi customer and `null` without a customer. |
| R18 | Export line | Export the R17 purchase report as xlsx and pdf | Row 3 (Excel) and the PDF header carry "Unapplied credit (all dates): ₹ 88.00"; no such line without a supplier | Pass for Excel. Row 3 of the purchase report filtered by the supplier reads "Unapplied credit (all dates): ₹ 88.00". The filter-less export has no such text. PDF header not checked; see R16. |

Review (coding agent, Dec 10):

- Results match the code. The three PDF items left open in R16 and R18 were checked on the coding agent's sample sales PDF from the same code (Hindi company, customer and filter names, a party filter, and a long Hindi name). Its text layer shows the KPI boxes as "₹ 5,000.00" and so on, the header line "Unapplied credit (all dates): ₹ 88.00", and the long name cut as "प्रकाश द्विवेदी और संस बहुत लंबा नाम प्राइ ...". The user's visual check covers the letter joining.
- Not a failure, but worth knowing: copying Hindi text out of the PDF, or searching for it in a PDF viewer, gives letters in drawing order (for example the vowel sign ि before its consonant), so a search for a Hindi name inside the PDF may not match. The printed page is correct. English text and numbers copy normally. Excel and JSON keep the exact text.
- Test data from this round on `TEST V111 Shop`: customer `श्री गणेश मेडिकल`, product `क्षमता टैबलेट` (`V12-HI`) and one posted sale.

## v1.3 Service series, logo, payments by mode (Dec 16) — tested, 12 of 14 pass, V12 and V14 verified by the coding agent

The coding agent built `docs/v1.3-series-logo-sales-payments-api-plan.md`; read its section 7 for the decisions. **Migration `010_service_series_and_company_logo.sql` must be run on the dev DB by the user first** (`npm run db:migrate`); do not run it yourself, ask if it is missing. Then restart the dev API. Version is `1.3.0` (`/health`). The e2e suite passes 97 of 97 (`test/e2e/service-series-logo.test.ts`). Use a fresh TEST shop with one physical product in stock, one service, and a credit customer. You need a real PNG and a real JPEG under 512 KB, and one image wider than 2048 pixels.

| # | Area | Check | Expected | Result |
|---|---|---|---|---|
| V1 | Series off | New shop: `GET /companies/{id}`; `GET .../document-series`; post a goods sale, a service sale, and a mixed sale | `separateServiceSeries: false`; series lists 8 types with `service_sale_invoice` prefix `SRV`, editable; all three posts are `INV/2026-27/0001` to `0003` | Pass (Dec 16, `TEST V13 Shop`, `923169b3-9a4b-4a9c-ab47-946331c52aa7`). `separateServiceSeries: false`. Series lists 8 types; `service_sale_invoice` prefix `SRV`, `editable: true`. Goods, service and mixed sales posted as `INV/2026-27/0001`, `0002`, `0003`. The mixed draft was posted here and a second one was saved for V2 and V3. |
| V2 | Series on | Save a mixed draft first; `PATCH /companies/{id}` `{ separateServiceSeries: true }`; then `"yes"` | 200 with `true`; `"yes"` gives 400 "separateServiceSeries must be a boolean" | Pass. Mixed draft saved while the switch was off. PATCH `true` gives 200. PATCH `"yes"` gives 400 "separateServiceSeries must be a boolean". |
| V3 | Mixed refused | Create a mixed draft; PATCH a goods draft to mixed lines; post the mixed draft saved before V2 | 400 each: "separate service series is on; put physical products and services on separate invoices" | Pass. Mixed create 400. Goods draft PATCHed to mixed lines 400. The mixed draft saved before V2 refused at post 400. All three give the "is on" message. |
| V4 | Numbering | Post a service sale, then a goods sale, then another service sale | `SRV/2026-27/0001`, `INV/.../0004` (continues the INV count), `SRV/.../0002`. The SRV prefix can be changed before the first SRV post and is locked after | Pass. Service sale `SRV/2026-27/0001`, goods `INV/2026-27/0004`, service `SRV/2026-27/0002`. After the first SRV post, changing the `service_sale_invoice` prefix gives 400 "a service_sale_invoice is already posted in 2026-27; its prefix cannot change". |
| V5 | After posting | Credit note on the SRV invoice; receipt on it; prints of both | Post cleanly; credit note print `sourceDocNo` is the SRV number; receipts stay `RCT/...` | Pass. Receipt `RCT/2026-27/0001` (cash 100). Credit note `CN/2026-27/0001` posted; its print `sourceDocNo` is `SRV/2026-27/0001`. Receipt print carries `hasLogo`. |
| V6 | Prefix clash | Another fresh shop with the switch off: set `sale_invoice` prefix to `SRV`; turn the switch on; then change `service_sale_invoice` to `SV` and turn it on | 200 for the `SRV` prefix; switch gives 409 "prefix SRV is already used by sale_invoice in 2026-27; change the service_sale_invoice prefix before turning on separateServiceSeries"; after the change, 200 | Pass (`TEST V13 Clash Shop`). `sale_invoice` set to `SRV` gives 200. Switch on gives 409 "prefix SRV is already used by sale_invoice in 2026-27; change the service_sale_invoice prefix before turning on separateServiceSeries". After `service_sale_invoice` is set to `SV`, switch on gives 200. |
| V7 | Switch off | Turn the switch off; post a mixed sale and a service sale | Both `INV/...`; earlier SRV invoices keep their numbers | Pass. Switch off. Mixed sale `INV/2026-27/0005` and service sale `INV/2026-27/0006`. `SRV/2026-27/0001` unchanged. |
| V8 | Logo upload | `PUT /companies/{id}/logo`, body = the PNG file, `Content-Type: image/png` | 200; company with `hasLogo: true` and `logoUpdatedAt`; `GET /companies` shows the same | Pass. PNG PUT 200 with `hasLogo: true` and `logoUpdatedAt`. `GET /companies` shows the same values. |
| V9 | Logo read | `GET .../logo`; again with `If-None-Match: <ETag>` | 200, `Content-Type: image/png`, `ETag`, `X-Content-Type-Options: nosniff`, same bytes; then 304 | Pass. GET 200, `image/png`, ETag, `X-Content-Type-Options: nosniff`, same bytes. `Cache-Control: private, no-cache`. `If-None-Match` gives 304. |
| V10 | Logo replace and delete | Upload the JPEG; then `DELETE .../logo`; then `GET .../logo` | JPEG: 200, new `logoUpdatedAt`, GET returns `image/jpeg`. Delete: 200 with `hasLogo: false`, `logoUpdatedAt: null`; GET 404 "Company has no logo" | Pass. JPEG replaces the PNG (new `logoUpdatedAt`, GET `image/jpeg`). DELETE 200 with `hasLogo: false`, `logoUpdatedAt: null`. GET 404 "Company has no logo". The PNG was re-uploaded for V12. |
| V11 | Logo refused | Empty body; an SVG or text file sent as `image/png`; a GIF; a file over 512 KB; the image wider than 2048 px; upload or read on a shop you are not a member of | 400 "Logo image (PNG or JPEG) is required" / "must be a valid PNG or JPEG image" / "must be 512 KB or smaller" (JSON, not HTML) / "must be at most 2048 by 2048 pixels"; stranger 404 | Pass. Empty body, SVG sent as `image/png`, GIF, a 1,004,432-byte PNG and a 2100 px wide PNG each give a JSON 400 with the expected message. Stranger shop `TEST M4UN Shop`: PUT and GET both 404 "Company not found". Own logo still PNG. |
| V12 | Logo elsewhere | With a logo: invoice, credit note and receipt prints; sales PDF export (open it) | Prints have `company.hasLogo: true` and `logoUpdatedAt`; the PDF shows the logo top right of page 1, not overlapping the shop name | Partial. Invoice, credit note and receipt prints all show `hasLogo: true` with `logoUpdatedAt`. Sales PDF is 25,620 bytes with the logo and 20,720 without, so the logo is embedded. Position (top right, not overlapping the name) not checked: visual check needed. |
| V13 | Payments by mode | Sales with split receipts (cash, UPI, card, bank), a later receipt dated next month on one of them, a draft receipt, credit applied from a credit note; `GET .../reports/sales` for the month, with and without `customerId`, `paymentStatus=due`, and an empty range | `paymentBreakdown.byMode` is cash, upi, card, bank with counts and amounts; the next-month receipt is included, the draft is not; `totalSettled` equals `summary.paidTotal` every time; empty range gives four zero rows; purchases report has no `paymentBreakdown` | Pass. Cash 3 receipts / 228, UPI 2 / 38 (includes the 8 receipt dated 2027-01-05), Card 1 / 20, Bank 1 / 10, credit applied 1 / 40. `totalSettled` 336 equals `paidTotal` 336. The draft receipts are excluded. The cash customer and empty range give four zero rows. Purchases have no breakdown. |
| V14 | Exports and Swagger | Sales xlsx and pdf exports; Swagger | Both files end with "Payments against these invoices" and a "Total paid" row equal to `paidTotal`. Swagger shows `separateServiceSeries`, the three logo routes (PUT with an image body), `hasLogo` on prints, and `paymentBreakdown` on the sales report | Partial. Excel passes: the "Payments against these invoices" block ends with "Total paid" 336, equal to `paidTotal`. PDF not checked (its text cannot be read in-page): visual check needed. Swagger passes: `separateServiceSeries` on the company and document-series paths, the logo routes with PNG and JPEG bodies, `hasLogo` on the prints, and `paymentBreakdown` on the sales report. |

### Review (coding agent, Dec 17)

All 14 results agree with the code, and nothing needs a fix.

- **Dev database.** Migration 010 is applied. The `company_logos` table exists with its size, type and cascade rules. `separate_service_series` is a non-null boolean that defaults to false. The series type check lists the 8 types. After the round, the database matches the table above. `TEST V13 Shop` has the switch off (V7) and an 8,881-byte PNG logo (re-uploaded in V10). `TEST V13 Clash Shop` has the switch on (V6). The only service-numbered invoices are `SRV/2026-27/0001` and `0002` (V4).
- **Numbering (V1, V4, V7).** The INV count runs 0001 to 0003, 0004, then 0005 and 0006 with no gaps. This is expected because service invoices draw from their own counter only while the switch is on.
- **Payments by mode (V13).** The figures add up: cash 228, UPI 38, card 20 and bank 10 make 296 in receipts, and 40 of applied credit brings the total to 336, which equals `paidTotal`. The receipt dated 2027-01-05 is counted because the breakdown follows the invoices in the period, not the receipt date. That is the agreed "Payments against these invoices" rule.
- **V12 logo position.** The code draws the logo in a 110 by 40 point box at the top right of page 1. The shop name and GSTIN line are limited to the page width minus 122 points, so they stop 12 points before the logo. Long names are cut short with an ellipsis rather than running under it. The report title starts just above the bottom of the logo box, but it is short and left-aligned, so it cannot reach the logo. Every line after the title starts below the logo. A sample rendered with the shop's real logo from dev contains the image. Treat V12 as a pass. A final look by eye is optional.
- **V14 PDF.** The same sample's text ends with "Payments against these invoices", the Cash, UPI, Card, Bank and "Credit applied" rows, and "Total paid 336.00". The Excel half was already checked. Treat V14 as a pass.

## v1.4 Paywall, trial, offers, billing (Dec 18) — tested, 15 of 16 pass, B16 closed on review

The coding agent built `docs/v1.4-paywall-billing-api-plan.md`; read "Review decisions" and section 11 first.

**Setup (ask the user; do not do these yourself):**
- the user runs migration `011_billing_paywall.sql` on dev;
- sets `PLATFORM_ADMIN_USER_IDS` to the main account's user id;
- for B15 only, sets the Razorpay test keys and webhook secret;
- restarts the API.

`BILLING_ENFORCED` stays `false` until B6, when the user sets it to `true` and restarts. Version is `1.4.0`. The e2e suite passes 106 of 106 (`test/e2e/billing.test.ts`).

**Shops and accounts.** Admin routes are `/api/admin/billing/*`, signed in as the main account. For the owner checks, use a second account (`tanmoy.duke@gmail.com`) and new TEST shops. In the "Expected" column, amounts are paise unless shown in ₹.

| # | Area | Check | Expected | Result |
|---|---|---|---|---|
| B1 | Rollout | After the migration: `GET /companies` on the main account; `GET /api/admin/billing/companies` | Every existing shop has `billing.status: "trialing"`, `daysRemaining` 14, `readOnly: false`; the admin list shows all shops with owner and billing | Pass (Dec 21, main account). `GET /companies` shows all 10 existing shops `trialing`, `daysRemaining` 14, `readOnly: false`. After `PLATFORM_ADMIN_USER_IDS` was set, the admin list (`/mretail/api/admin/billing/companies`) returns all 13 shops with owner and billing, including the second account's `TEST M4UN Shop`. The route is under `/mretail/api`, not `/api` as written in the check. |
| B2 | Admin access | `GET /api/admin/billing/settings` as the second account; then as the main account | 403 "Platform admin access required"; main account gets 200: trial on, 14 days, grace 0, SAC `998314`, seller state 19, `defaultPlan.amountPaise` 1200000 | Pass. Main account: `GET /admin/billing/settings` 200 with trial on, 14 days, grace 0, SAC `998314`, seller state 19, `defaultPlan.amountPaise` 1200000. `tanmoy.duke@gmail.com`: `GET` and `PATCH /admin/billing/settings` both 403 "Platform admin access required". |
| B3 | Seller details | `PATCH .../settings` with `sellerGstin` from another state; then a valid state-19 GSTIN, `sellerAddress` | 400 "gstin state code must match"; then 200 with the values | Pass. A state-29 GSTIN with state 19 gives 400 "gstin state code must match stateCode". A valid state-19 GSTIN (`19AAGCM1234K1ZE`) and the seller address save with 200. |
| B4 | Trial | Second account: create a new shop (its first ever, so it should trial), then a second new shop | First: `trialing`, 14 days. Second: `none`, `readOnly: true` | Pass, run on the main account instead of the second account. The rule is one trial per user (plan section 3.2), so the main account's first new shop is the trial. `TEST V14 State19 Shop` (`70f7a23e-f5f9-49f5-b5b9-2a6f0e7a9a21`) got `trialing`, 14 days. `TEST V14 None Shop` (`e2a07f35-4b80-4b31-8e05-c1465d6d7433`), created next, got `none`, `readOnly: true`. The second account `tanmoy.duke@gmail.com` (his only shop is `TEST M4UN Shop`, created before rollout) then created `TEST B4 Tanmoy Shop 1` (`trialing`, 14 days) and `TEST B4 Tanmoy Shop 2` (`none`, `readOnly: true`). Pass for both accounts. |
| B5 | Trial setting | Admin `PATCH` `trialEnabled: false`, a third account (or ask the user) creates a shop; then `trialEnabled: true, trialDays: 7` | Off: `none`. 7 days: `trialing`, `daysRemaining` 7. Set it back to 14 afterwards | Pass. Main account set `trialEnabled: false` (200). Third account `gauravsingh.8026@hotmail.com` created `TEST B5 Third Shop 1` (`8c8743ab-d8b4-4961-ba39-ca8e46888f62`): `none`, `readOnly: true`. Main account set `trialEnabled: true, trialDays: 7` (200). Third account created `TEST B5 Third Shop 2` (`8f81cce0-726b-4ca5-a18b-d5a3f006ef69`, GSTIN `27AAGCT9753K1ZM`): `trialing`, `daysRemaining` 7, `readOnly: false`. Main account set `trialDays` back to 14; readback `trialEnabled: true`, `trialDays: 14`. |
| B6 | Paywall | User sets `BILLING_ENFORCED=true` and restarts. On the `none` shop from B4: GET products, reports, a sales PDF export, `GET .../billing/status`, `PATCH /companies/{id}` phone; then POST a product, a sale draft, PUT a logo | All GETs and the PATCH 200. Each write 402 with `code: "SUBSCRIPTION_REQUIRED"`, `billingStatus: "none"` and the "has no subscription" message. The main account POSTing to that shop gets 404 "Company not found", not 402 | Pass (Dec 21, enforcement on). On `TEST V14 None Shop` (`e2a07f35-4b80-4b31-8e05-c1465d6d7433`): products, sales report, sales PDF and `billing/status` return 200, and the phone PATCH returns 200. POST product, POST sale draft and PUT logo each return 402 `SUBSCRIPTION_REQUIRED`, `billingStatus: "none"`, "This business has no subscription, so it is read-only…". The main account's POST to tanmoy's `TEST M4UN Shop` returns 404 "Company not found". The check's "that shop" meant a shop the main account doesn't own, since the main account cannot be a non-member of its own `none` shop. |
| B7 | Quote | Owner `POST .../billing/quote` `{}` on the `none` shop (state 27) and on a state-19 shop | State 27: taxable 1200000, IGST 216000, total 1416000 (₹14,160). State 19: CGST 108000 + SGST 108000, IGST 0 | Pass. Quote on `Glow Beauty Parlor Demo` (state 27): IGST 216000, total 1416000 (₹14,160). Quote on `TEST V14 State19 Shop`: CGST 108000 and SGST 108000, IGST 0, total 1416000. |
| B8 | Seasonal | Admin `POST .../offers` seasonal 10%; quote again | `seasonalDiscountPaise` 120000, taxable 1080000, total 1274400; `billing/status` `quote` shows the same | Pass for the quote: seasonal 120000, taxable 1080000, total 1274400, IGST 194400. The `billing/status` copy was not compared separately. Offer `11424e92-0676-40d8-b52c-5437841a70f9` is left active for B9. |
| B9 | Coupons | Coupons: flat 250000, flat 50000, percent 10 stackable; quote with each (lower case and spaces in the code too) | Flat ₹2,500 replaces the seasonal (taxable 950000). Flat ₹500 keeps the seasonal with the "Seasonal offer saves more" notice and `couponOffer: null`. Stackable: 120000 + 108000 off, taxable 972000 | Pass. Flat ₹2,500: seasonal 0, coupon 250000, taxable 950000, total 1121000. Flat ₹500: seasonal kept, `couponOffer` null, notice "Seasonal offer saves more (₹1,200) than coupon FLAT500 (₹500), so the seasonal discount is applied". TEN10 typed as `  ten10 ` is accepted: seasonal 120000 + coupon 108000, taxable 972000. |
| B10 | Coupon refusals | Unknown code; an expired one; one starting next year; a disabled one | 400 "Invalid coupon code" / "has expired" / "has not started yet" / "is no longer active" | Pass. Unknown: "Invalid coupon code". Expired: "This coupon has expired". Not yet started: "This coupon has not started yet". Disabled: "This coupon is no longer active". |
| B11 | 100% coupon | Coupon 100%, max 1 per business; owner `POST .../billing/checkout` with it on the `none` shop; then POST a product; `GET .../invoice.pdf` for that order; quote the same coupon again | `mode: "free_activated"`, order `paid`, `paymentMethod: "free_coupon"`, `invoiceNo: null`, billing `active` for a year; product 201; invoice 404 "Invoice not found"; quote 400 "already used this coupon". Admin offers list shows `redemptionCount` 1; changing its `discountPercent` gives 400 "has been redeemed" | Pass. Coupon `FREE100` (100%, max 1 per business) on `TEST V14 None Shop`: checkout `free_activated`, order `paid`, `paymentMethod` `free_coupon`, `invoiceNo` null, billing `active`, 365 days. Product POST 201. Invoice PDF 404 "Invoice not found". Quote again 400 "This business has already used this coupon". `redemptionCount` 1. PATCH `discountPercent` 400 "This offer has been redeemed, so discountPercent cannot change…". |
| B12 | Manual paid | Admin `activate` on a state-19 TEST shop with `amountPaidPaise` 1416000, `manualReference` "UTR TEST1"; download `/api/admin/billing/orders/{id}/invoice.pdf` (open it) | Taxable 1200000, CGST 108000, SGST 108000, invoice `MRB/2026-27/000N`. The PDF shows the seller and buyer GST details, SAC 998314, the period, CGST and SGST at 9%, total ₹14,160.00 and "Manual, ref UTR TEST1" | Partial. On `TEST V14 State19 Shop` (`70f7a23e-f5f9-49f5-b5b9-2a6f0e7a9a21`), order `887d8073-27d0-4def-be86-f92df37412b0` has invoice `MRB/2026-27/0001`: taxable 1200000, CGST 108000, SGST 108000, total 1416000, SAC `998314`, `manualReference` "UTR TEST1", seller and buyer GST details filled. The PDF is `application/pdf`, 20,091 bytes, with a `%PDF-` header. Its layout (the "Manual, ref" line and ₹14,160.00) checked by eye (Dec 21, user): the PDF is correct. Pass. |
| B13 | Comp, renew, cancel | Admin `activate` `waivePayment: true, durationDays: 30` on a `none` shop; again with `waivePayment: true`; then `cancel` | First: no invoice, `daysRemaining` 30. Second: the new year starts at the first end (`periodStartsAt` = previous `endsAt`). Cancel: `cancelled` 2, `status: "none"`, writes 402 again | Partial. `TEST V14 None Shop 2` (a second `none` shop, kept apart from `TEST V14 None Shop`, which is for B6 and B11). Comp: `active`, `daysRemaining` 30, no invoice. Renew with waive: `periodStartsAt` equals the previous `endsAt` (2027-01-20) and the period ends 2027-02-19 (60 days). Cancel: `cancelled` 2, status `none`, `readOnly: true`. With enforcement on, the cancelled shop refuses a product POST with 402 `SUBSCRIPTION_REQUIRED` and `billingStatus: "none"`. Pass. |
| B14 | Grace | Admin `gracePeriodDays: 3`; check an expired shop if one exists (ask the user), else check only the settings response | Expired shop: `inGracePeriod: true`, `readOnly: false`. Set it back to 0 | Partial. `gracePeriodDays` set to 3, read back as 3, then reset to 0. Dec 22: no shop had expired, so the user chose to backdate the trial period of `TEST B5 Third Shop 2` (`8f81cce0-726b-4ca5-a18b-d5a3f006ef69`, owner third account) in the database to start 2026-12-13 and end 2026-12-20 (test shop only). With grace 3 the admin list shows `billing.status` `expired`, `inGracePeriod: true`, `readOnly: false`. With grace 0 it shows `expired`, `inGracePeriod: false`, `readOnly: true`. Grace reset to 0. Write after grace (grace 0), signed in as the third account: product POST returns 402 `SUBSCRIPTION_REQUIRED`, `billingStatus: "expired"`, `endsAt` 2026-12-20, "The subscription for this business has ended, so it is read-only. Renew to create or edit records." Pass for the after-grace write. Write during grace (Dec 22): main account set grace 3 (read back `inGracePeriod: true`, `readOnly: false`); then, signed in as the third account, product POST returned 201 (`B14 Grace Write Check`, id `c3482967-75fb-4055-be9f-252141e38a81`). Pass. The product has no delete route, so it was set to `isActive: false` (PATCH 200) while grace was still open. Grace reset to 0 by the main account (read back `inGracePeriod: false`, `readOnly: true`). Pass for B14. |
| B15 | Razorpay (needs test keys) | Owner `checkout` `{}` on a `none` shop; pay in Razorpay Checkout with a test card; send its fields to `verify`; send `verify` again; check the order in `/api/admin/billing/orders` and the webhook delivery in the Razorpay dashboard | `mode: "razorpay"` with `razorpayOrderId`, `keyId`, `amountPaise` 1416000. Verify 200: order `paid` with an MRB invoice, billing `active`. The second verify changes nothing. The webhook is delivered with 200 and the period is not added twice. A bad `razorpaySignature` gives 400 "Invalid payment signature" | Partial. Set up: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` in `.env`; webhook at `https://dev-wfh.mchatbot.ai/mretail/api/webhooks/razorpay` through Cloudflare (health 200). Checkout on `TEST V14 None Shop 2` (`4fdb9954-7132-446a-8458-55a322951912`, owner main account): `mode: razorpay`, `orderId` `8740fb4c-9de6-46fc-88c7-79198ee818cd`, `razorpayOrderId` `order_UEk0ub59P0YPAQ`, `keyId` `rzp_test_TZDDTt25UgOHcG`, `amountPaise` 1274400 (the report's 1416000 predates the seasonal 10% offer; the current total with seasonal is 1274400). The user paid with a Razorpay test card (payment `pay_UEkB9IOuoEohv6`, captured). Webhook: `payment.captured` and `order.paid` both received and processed (`billing_webhook_events`), and the order became `paid` with `paymentMethod` `razorpay`, invoice `MRB/2026-27/0002`, billing `active` for 365 days. Only one activation (no double period). Verify: the card payment redirected the page to Razorpay's callback, so the Checkout handler's signature was not captured; the success verify and the second verify were NOT run. Bad `razorpaySignature` on that order gives 400 "Invalid payment signature"; wrong `razorpayOrderId` gives 400 "This payment is not for this order". Both changed nothing. Second attempt (Dec 22): new order `924265c2-29e4-4928-a837-8d5e494edc66` / `order_UF0jGc6mjqqBmW` for 1416000 (the seasonal offer has `maxPerCompany` 1 and is already used, so no discount). A UPI-only modal showed only a QR code. A card payment (`pay_UF0mOZEl3DnPrg`) redirected to Razorpay's callback again, so the handler still did not fire. The webhook `payment.captured` and `order.paid` were processed (07:34 UTC), so this renewal was activated by the webhook. Third attempt (Dec 22, normal Chrome, console script from the docs page; the script created its own order `e6229bba-617f-49f3-ad4e-bb0e88b20ea0` / `order_UF2kVIER987wRc`, payment `pay_UF2kku6Rvf9wEv`, invoice `MRB/2026-27/0004`). The Checkout handler fired and returned the signature. Verify 1 and verify 2 both returned 200 with the order `paid`, and `endsAt` was unchanged by either verify. The webhook had already marked the order paid (`payment.captured` and `order.paid` at 09:30 UTC), so verify 1 was a repeat call; the verify success path was still exercised with a real signature. Database: one `company_subscriptions` row for the order, so no double period. Pass. Note: the test shop's period is now stacked from three paid renewals, with `endsAt` 2029-12-21. |
| B16 | Swagger | Swagger tags "billing", "admin billing", "webhooks" | Routes have examples and response schemas; `company.billing` is on company responses; the invoice routes show a PDF response | Partial. Tags `billing`, `webhooks` and `admin billing` are present. Every billing and admin route has a response schema. `company.billing` is documented on the company responses. The invoice PDF route declares `application/pdf`. The quote body has an example. Not checked: an example on every route. Dec 22 check of `/mretail/api/docs-json` (16 billing, admin billing and webhook operations): every 200/201/404 has a response schema or none where the route has no body; every request body that is JSON has an example (quote, checkout, verify, PATCH settings, POST and PATCH offers, activate, cancel). No response has an example (`examples` or `example`), on any of the 16. The webhook route `POST /webhooks/razorpay` declares no request body at all, so the Razorpay payload is undocumented. Partial: request examples on all JSON-body routes and response schemas pass; response examples and the webhook body are missing. |

### Review (coding agent, Dec 22)

Checked against the dev database after the round. Nothing to fix in the billing logic.

- **B13 renewal length.** Both admin activations sent `durationDays: 30`, so each order has `duration_days` 30 and the renewal added 30 days, not a year. The second period starts at the end of the first, so stacking is correct. The Razorpay periods on `TEST V14 None Shop 2` start at the payment time because cancelled rows are excluded from the stacking base.
- **Invoices.** `MRB/2026-27/0001` to `0004`, sequential with no gaps. ₹0 orders (100% coupon, waived) have no invoice number, as designed.
- **Orders and periods.** 7 orders are `paid`, none left `created`; each paid order has exactly one `company_subscriptions` row.
- **Webhooks (B15).** 3 `payment.captured` and 3 `order.paid` events are stored, one of each per payment; no order got a second period. When Checkout redirects instead of calling the handler, the browser never calls `verify`; the webhook activates the order anyway. Client guidance (plan 11.3) now says to poll `GET .../billing/status` after Checkout closes.
- **B16.** The webhook request body is now documented in Swagger (an example `payment.captured` event and a schema of the fields the API reads), with an e2e assertion; the suite passes 106 of 106. Response examples are not added: every route has a response schema, which is what the client generates from. B16 is closed.
- **B1 wording.** `/api/...` in the checks means `/mretail/api/...` on dev.
- **Test data left on dev.** The tester's offers are still active: the 10% seasonal offer, `FLAT2500`, `FLAT500`, `TEN10`, `EXPIRED1`, `FUTURE1`, `FREE100`. The seasonal offer discounts every new quote, so deactivate them (`PATCH /admin/billing/offers/{id}` `{ "isActive": false }`). `TEST V14 None Shop 2` is paid up to 2029-12-21 from the stacked test payments; this is test data only.
- **Product question.** Both offer kinds default to `maxPerCompany` 1, so a business gets a seasonal offer once, not on every renewal. Set `maxPerCompany` higher (up to 1000) on a seasonal offer if renewals should get it too.

## v1.4.1 Admin console (Dec 22) — tested, 15 of 16 pass, A13 closed on review

Setup: restart the API. Nothing to migrate. Optional: set `ADMIN_SIGNIN_URL` to the Auth UI URL if the console should offer a Sign in link. For that link to return to the console, the API host must be allowed as a redirect target in auth-services. That change is not part of this build.

Open `/mretail/api/admin/console`. The main account is the platform admin. The second account is not.

| # | Check | Expected | Result |
|---|---|---|---|
| A1 | Open `/mretail/api/admin/console` signed in as the main account (admin) | Console loads on Companies; header shows the email | Pass (Dec 22). Signed in as `gaurav.singh@mahiruho.com`. Console opened on Companies (`#companies`). Header shows the email and version 1.4.1. Health reports 1.4.1. |
| A2 | Open it in a private window (not signed in) | "You are not signed in" with a Sign in link (if `ADMIN_SIGNIN_URL` set) or the reload hint; no data | Pass. `ADMIN_SIGNIN_URL` is empty. In a private window the user saw "You are not signed in" and the reload hint, with no data. Without a cookie, `GET /admin/billing/settings` returns 401. |
| A3 | Open it as the second account (not admin) | "This account is not a platform admin"; no data | Pass. The user signed in as the second account and saw "This account is not a platform admin", with no data. |
| A4 | Settings: change grace to 3, save; reload | Shows 3; set back to 0 | Pass. Grace set to 3, saved, reload shows 3, API readback 3. Set back to 0 and saved; API readback 0. |
| A5 | Settings: Save with nothing changed | Save is disabled | Pass. Save is disabled on load and after a successful save. |
| A6 | Offers: create coupon `ADMINUI10`, 10%, max ₹1,000, 1 use per business | Appears as `active`, used 0 / ∞ | Pass. Row: `Admin UI test 10`, Coupon, `ADMINUI10`, `10% max ₹1,000.00`, always, `0 / ∞`, per business 1, `active`. |
| A7 | Offers: create the same code again | Red banner "A coupon with this code already exists" | Pass. Red banner "A coupon with this code already exists". Still one `ADMINUI10` offer. |
| A8 | Offers: disable `ADMINUI10`, then disable the leftover test offers (`FLAT2500`, `FLAT500`, `TEN10`, `EXPIRED1`, `FUTURE1`, `FREE100`, the 10% seasonal) | All show `disabled` | Pass. All eight show `disabled` with an Enable button. `FREE100` and the seasonal offer asked for confirmation because they have redemptions. |
| A9 | Offers: edit an offer with `redemptionCount > 0` | Code and discount fields locked with the explanation | Pass. Editing `FREE100`: code, discount type, percent and amount are disabled, with "This offer has been used, so its code and discount are locked. Disable it and create a new one to change them." |
| A10 | Companies: search by part of a TEST shop name, then by owner email; filter Expired | Matching rows; paging text correct | Pass. Search `B5 Third`: `1–2 of 2` (Third Shop 1 and 2). Search `tanmoy.duke`: `1–3 of 3` (Tanmoy Shop 1, Tanmoy Shop 2, M4UN). Filter Expired: `1–1 of 1`, `TEST B5 Third Shop 2`. |
| A11 | Companies: Activate a TEST shop, Paid ₹14,160, 30 days, reference "UTR UI1" | Success with an `MRB/...` invoice and PDF link; row ends-at moves 30 days | Pass. `TEST B5 Third Shop 1` (was `none`). Amount prefilled ₹14,160. Banner "Activated. Invoice MRB/2026-27/0005" with a PDF link. Row became `active`, ends 21 Jan 2027, 30 days, paid orders 1. |
| A12 | Companies: Activate a TEST shop, Complimentary, 30 days | Success, no invoice | Pass. `TEST B4 Tanmoy Shop 2` (was `none`). Banner "Activated." with no invoice number. Row became `active`, 30 days. |
| A13 | Companies: Cancel that TEST shop | "Cancelled N period(s)", status becomes expired or none, read-only | Partial. Cancel on `TEST B4 Tanmoy Shop 2` set the row to `none`, read only. The success text "Cancelled N period(s)" was not on the page when checked about a second later (the banner is set to disappear after 4 seconds, so this may be a timing miss). Dec 23 review: the API result was correct; success banners now stay until the next action. Closed. |
| A14 | Orders: filter manual + paid, search "UTR UI1", open PDF | One row; PDF opens in a new tab and shows "Manual, ref UTR UI1" | Partial. Filter manual + paid and search `UTR UI1` shows `1–1 of 1`: `MRB/2026-27/0005`, `TEST B5 Third Shop 1`, manual, paid, ₹14,160.00, reference `UTR UI1`, PDF link. The PDF URL returns 200 `application/pdf`. The user opened the PDF and confirmed it shows "Manual, ref UTR UI1". Pass. |
| A15 | Orders opened from a company's Actions → Orders | Only that company's orders; chip removable | Pass, with a note. Actions → Orders on `TEST B4 Tanmoy Shop 2` opened Orders with the chip "company: TEST B4 Tanmoy Shop 2". The earlier A14 filters (paid, manual, `UTR UI1`) were still set, so the list first showed `0–0 of 0`. After clearing those filters, the chip showed only that company's one order (`1–1 of 1`). Removing the chip showed `1–9 of 9`. |
| A16 | Enter a bad GSTIN in settings | API message shown as is; nothing saved | Pass. GSTIN `19AAGCM1234K1Z0` (bad check character): red banner "gstin check character is wrong; check the GSTIN for typos". Saved GSTIN stayed `19AAGCM1234K1ZE`. |

## Client readiness (backend)

Checked on Dec 2, 2026 against the API restarted at 3:42 PM. These map to the "Rate limits", "API" and "Done when" sections of `v1-steps.md`.

| Requirement | Check | Result |
|---|---|---|
| CORS with credentials for the client origin | `OPTIONS` from `http://localhost:5173` | 204. `Access-Control-Allow-Origin: http://localhost:5173`, `Allow-Credentials: true` |
| CORS refuses other origins | `GET /health` from `http://evil.example` | No `Access-Control-Allow-Origin` header |
| No session: 60 requests a minute per IP | 70 requests with no cookie, one minute | 58 × 401, then 429 from the 59th. The two CORS requests in the same minute counted toward the 60 |
| A request with a session from an IP over the no-session limit gets 429 before auth | `GET /me` with the session cookie, same minute | 429 "Too many requests" |
| Signed in: 300 requests a minute per user | Gap pass, Dec 1 | 429 once exceeded |
| Post routes: 30 a minute per user | 35 posts to `/sale-invoices/{id}/post` | Attempts 1 to 30 pass the limit (404, unknown id). Attempts 31 to 35 return 429 |
| Print for receipts and payments (F-S7) | See F-S7 | 200 with all fields, draft 400, unknown 404 |
| Cash customer cannot leave a due | Sales section: cash sale must be fully paid | 400 "cash customer sale must be fully paid" |
| Posted purchase increases a lot; posted sale decreases it; receipt and payment change only the due; credit and debit notes move stock only when qty is above 0 | Stock reconciliation, receipt and payment balances, credit and debit note checks | Verified |
| Sale charges the lot's GST percent unless the line overrides it | Dec 2: opening lot of Paracetamol at GST 5 (product default 12), batch `TST-GST5-DEC26`, sold by `lotId` with no GST override. Sale line `gstPercent` 5, grand 50 (`INV/2026-27/0018`). A non-batch product rejects `lotId` with "this product allocates a lot automatically" (Sanitizer, 400). Line override `gstPercent: 0` gave 0% against the control's 5% (drafts deleted) | Verified |
| Session survives access-token expiry (F-A1) | See F-A1: `/me` 200 at 10:35:36 UTC, 16 minutes after the last call (15-minute lifetime) | Verified |
| Uninvited Mahiruho user can sign in, create a shop as owner, and post in it | Dec 2: `tanmoy.duke@gmail.com` (not a member of any company) signed in. `GET /companies` returned `[]`. `POST /companies` returned 201 with `role: "owner"` (`TEST M4UN Shop`). Product 201, opening stock draft 201, post 200 (`OS/2026-27/0001`), stock row shows 5 on hand. `GET` on Demo Medical Store returned 404 "Company not found" (by design) | Verified |

## Next steps

Updated Dec 9: v1.1 (MRP, service price, bill discount; migration 008) and v1.1.1 (card mode and payment details; migration 009) are built, applied on dev, and tested (24 of 25 then the Swagger fix, and 15 of 15). The e2e suite passes 85 of 85. The client contracts are section 5 of each plan, with notes for the product manager in section 6 of each.

Updated Dec 10: v1.2 reports are built and tested (no migration). The e2e suite passes 91 of 91. A report's `dueTotal` is a sum of per-document dues and can be higher than the party balance by the unapplied credit; see the v1.2 results review. The follow-ups (Hindi names in PDFs, `summary.unappliedCreditTotal`) are built and tested, 3 of 3.

Updated Dec 16: v1.3 (service series, logo, payments by mode; migration 010) is built and passes the e2e suite, 97 of 97. Migration 010 is applied on dev (company responses carry `separateServiceSeries` and `hasLogo`). The manual round, V1 to V14 above, was run on Dec 16 on `TEST V13 Shop`: 12 pass, V12 and V14 partial until the logo position and the PDF are checked by eye. The coding agent's Dec 17 review checked both of those (logo geometry and the PDF text) and found nothing to fix, so v1.3 is done.

Updated Dec 18: v1.4 (paywall, trial, offers, Razorpay, GST invoices, admin JSON API; migration 011) is built and passes the e2e suite, 106 of 106. The manual round is B1 to B16 above. The HTML admin console is v1.4.1.

Run Dec 21 to 22 (B1 to B16): 15 pass (B1, B2, B3, B4, B5, B6, B7, B8, B9, B10, B11, B12, B13, B14, B15). Partial: B16 (request examples and response schemas are present on all billing and admin routes; response examples and the webhook body are missing). B14 passes (Dec 22: expired shop made by backdating a test trial; grace 3 and 0 checked; write during grace 201; write after grace 402). Setup done by the user: migration 011, `PLATFORM_ADMIN_USER_IDS`, `BILLING_ENFORCED=true`, and the second-account sign-in for tanmoy.

Updated Dec 22: the coding agent's review (see "Review (coding agent, Dec 22)" under v1.4) found the dev data consistent and closed B16 by documenting the webhook body in Swagger. v1.4 is done; the e2e suite passes 106 of 106. Before the client ships: deactivate the test offers on dev, and turn on `BILLING_ENFORCED` in other environments only once the client handles 402 and the billing screens.

Updated Dec 22: v1.4.1 admin console is built. The e2e suite passes 111 of 111. Run Dec 22 (A1 to A16): 15 pass (A1, A2, A3, A4, A5, A6, A7, A8, A9, A10, A11, A12, A14, A15, A16). Partial: A13 (cancel set the shop to none and read-only; the "Cancelled N period(s)" text was not seen). A2, A3 and the A14 PDF text were confirmed by the user.

Updated Dec 23: the coding agent reviewed v1.4.1 (see "Review (coding agent, Dec 23)" in `docs/v1.4.1-admin-console-plan.md`). It made four small fixes in `console.js`: the search box keeps focus while typing; Orders opened from a company clears the other filters; success banners stay; and Cancel on the note prompt aborts. The e2e suite passes 111 of 111. v1.4.1 is done. The message for the product manager is at the end of that plan.

The items below are from the Dec 2 v1 round.

1. Backend is ready for the client. Every "Done when" item in `v1-steps.md` now has evidence in this report; the line GST override was the last gap, checked on Dec 2. Not explicitly tested: supplier credit applied on a later purchase (an API step, not a Done-when item). The cash customer on `TEST M4UN Shop` was not checked either. Checked from the main account (`gaurav.singh@mahiruho.com`) on Dec 2: `GET /companies/{TEST M4UN Shop}` and its stock return 404 "Company not found". Demo returns 200. The main account's company list is Demo, Sharma and `TEST M3RT Company`, with no M4UN shop.
2. The Swagger UI "Schema" tab was checked by the coding agent, not by me. I checked the schemas in `docs-json` (all 24 bodies).
