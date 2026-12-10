# mretail v1 database

PostgreSQL. A company is a shop. Redis is for rate limits only and has no tables here.

Balances and unapplied credit are queries. The only quantity that changes after post is `stock_lots.qty_on_hand`, and only inside the post transaction.

## Conventions

- Primary keys are `uuid`, default `gen_random_uuid()`, except `app_users.id`. `company_members` uses `(company_id, user_id)`.
- Money and rates: `numeric(14,2)`. Quantities: `numeric(14,3)`. GST percent: `numeric(4,2)` and one of 0, 5, 12, 18, 28.
- Timestamps are `timestamptz`. Document dates are `date`.
- `status` is `draft` or `posted`.
- Draft headers and their lines can be updated or deleted. Posted headers and their lines cannot. A trigger blocks `UPDATE` and `DELETE` when the existing status is `posted`, and blocks line changes when the parent is `posted`. The post itself updates the header while its status is still `draft`, then sets `posted`.
- Official `doc_no` is null on a draft and unique per company once set.
- Shop data carries `company_id`: units, products, customers, suppliers, document series, stock lots, and every document header. Lines and credit applications stay under that header and do not repeat `company_id`. A supplier, customer, product, unit, or lot on a document must belong to that document's company. A request names one company, and the caller must be a member.
- Party and company columns on a header are null on a draft and copied at post.
- Line product name, SKU, and unit are copied when the line is saved.
- Tax amounts are stored on the line. CGST is half the line tax, rounded half up to paise. SGST is the line tax minus CGST. Inter-state stores the whole tax as IGST and zeroes CGST and SGST.
- `line_total` is taxable + tax when the document is exclusive, and the gross after discount when it is inclusive.
- Header totals are the sums of the lines. `round_off` makes `grand_total` the nearest rupee and may be negative.
- Master rows used by a document are not deleted. Set `is_active` false.

## app_users

Not an allowlist. The API inserts the row on the first authenticated request and refreshes `email`, `full_name`, and `last_seen_at` from auth. `last_seen_at` is written at most once every five minutes. A failed auth check never reads this table. Deleting the person in auth does not delete the row.

| Column | Type | Rule |
|---|---|---|
| id | uuid | Auth `user_id`. No default. |
| email | text | Not null, default `''`. Not unique. |
| full_name | text | Not null, default `''`. |
| first_seen_at | timestamptz | Not null. |
| last_seen_at | timestamptz | Not null. |

No password, role, Firebase id, or token.

## company

Many rows. Created when a user opens a shop. GSTIN is unique.

| Column | Type | Rule |
|---|---|---|
| id | uuid | |
| legal_name | text | Not null. |
| address | text | Not null, default `''`. |
| state_code | char(2) | Not null. GST state code. |
| state_name | text | Not null. |
| gstin | varchar(15) | Not null. 15-character GSTIN. The API checks the check character and that the first two digits equal `state_code`. |
| phone | text | Not null, default `''`. |
| retail_tax_mode | text | `inclusive` or `exclusive`. Default `inclusive`. |
| wholesale_tax_mode | text | `inclusive` or `exclusive`. Default `exclusive`. |
| updated_at | timestamptz | Not null. |

## company_members

One row per user per company. v1 inserts `owner` only. A later role is another value on this row, not a new table.

| Column | Type | Rule |
|---|---|---|
| company_id | uuid | Not null. Primary key with `user_id`. |
| user_id | uuid | Not null. References `app_users`. |
| role | text | Not null. v1 allows `owner` only. |
| created_at | timestamptz | Not null. |

## units

A base unit has no parent and factor 1. A derived unit points at a base unit and stores the factor. `12 piece box` is factor 12 of `piece`. A derived unit cannot point at another derived unit.

| Column | Type | Rule |
|---|---|---|
| id | uuid | |
| company_id | uuid | Not null. |
| name | text | Not null. Unique per company. |
| code | text | Not null. Unique per company. Short print code. |
| base_unit_id | uuid | Null for a base unit. Otherwise a base unit. |
| factor | numeric(14,3) | 1 for a base unit. Greater than 0 for a derived unit. |
| is_active | boolean | Not null, default true. |

Creating a company inserts base units `piece`, `kg`, and `ltr` for that company. Pack units such as `6 piece box` are added later. A derived unit must use a base unit of the same company.

## products

| Column | Type | Rule |
|---|---|---|
| id | uuid | |
| company_id | uuid | Not null. |
| type | text | `physical` or `service`. |
| name | text | Not null. |
| sku | text | Not null. Unique per company. The unit must be a base unit of this company. |
| unit_id | uuid | Not null. Must be a base unit. |
| hsn | text | Not null, default `''`. Default HSN or SAC. The API requires 4, 6, or 8 digits. |
| gst_percent | numeric(4,2) | Not null. |
| track_batch | boolean | Not null, default false. |
| track_expiry | boolean | Not null, default false. |
| service_price | numeric(14,2) | Null allowed, zero or greater. Default line rate for a service; stays editable after use. |
| is_active | boolean | Not null, default true. |
| created_at | timestamptz | Not null. |
| updated_at | timestamptz | Not null. |

Check: a service has `track_batch` and `track_expiry` false. Only a service has `service_price`.

Once a product is on any opening-stock, purchase, or sale line, draft or posted, `type` and `unit_id` cannot change and `track_batch` and `track_expiry` cannot be turned on. They can be turned off.

## customers

| Column | Type | Rule |
|---|---|---|
| id | uuid | |
| company_id | uuid | Not null. |
| name | text | Not null. |
| phone | text | Not null, default `''`. |
| address | text | Not null, default `''`. |
| state_code | char(2) | Null allowed. |
| state_name | text | Null allowed. |
| gstin | varchar(15) | Null allowed. Unique per company when set. When set, the API requires `state_code` with the same first two digits and a valid check character. Always null on the cash customer, as is `state_code`. |
| is_cash | boolean | Not null, default false. |
| is_active | boolean | Not null, default true. |
| created_at | timestamptz | Not null. |
| updated_at | timestamptz | Not null. |

Creating a company inserts one `Cash` customer with `is_cash` true. A partial unique index allows one such row per company. A credit sale cannot use it.

## suppliers

Same columns as customers, without `is_cash`. GSTIN unique per company when set.

## staff

| Column | Type | Rule |
|---|---|---|
| id | uuid | |
| company_id | uuid | Not null. |
| name | text | Not null, not blank. Unique per company, ignoring case, among active rows. |
| phone | text | Not null, default `''`. |
| is_active | boolean | Not null, default true. |
| created_at | timestamptz | Not null. |
| updated_at | timestamptz | Not null. |

No delete. A deactivated row stays on the sale invoices that reference it.

## document_series

| Column | Type | Rule |
|---|---|---|
| id | uuid | |
| company_id | uuid | Not null. |
| doc_type | text | `opening_stock`, `purchase_bill`, `payment`, `debit_note`, `sale_invoice`, `receipt`, `credit_note`. |
| fy | text | Not null. April–March label, such as `2026-27`. |
| prefix | text | Not null. |
| next_number | integer | Not null, default 1. |

Unique `(company_id, doc_type, fy)`. The post transaction locks the row and assigns `{prefix}/{fy}/{next_number}` padded to 4 digits, then increments. The FY row is inserted in that same transaction if it is missing, with the prefix of the latest earlier FY row for that type, or the default (`OS`, `PB`, `PAY`, `DN`, `INV`, `RCT`, `CN`).

The owner can set `prefix` for a type and FY while `next_number` is 1: 1 to 3 letters, digits, or hyphens, in capitals, so the number stays within the 16 characters GST allows. Two types cannot share a prefix in one FY.

Default prefixes: `OS`, `PB`, `PAY`, `DN`, `INV`, `RCT`, `CN`.

## opening_stocks

| Column | Type | Rule |
|---|---|---|
| id | uuid | |
| company_id | uuid | Not null. |
| status | text | Not null, default `draft`. |
| doc_no | text | Unique per company when set. |
| doc_date | date | Not null. |
| fy | text | Set at post. |
| note | text | Not null, default `''`. |
| created_by | uuid | Not null, references `app_users`. |
| posted_by | uuid | Set at post, references `app_users`. |
| posted_at | timestamptz | Set at post. |
| created_at | timestamptz | Not null. |
| updated_at | timestamptz | Not null. |

Check: posted rows have `doc_no`, `fy`, `posted_by`, and `posted_at`.

## opening_stock_lines

Deleted with a draft header.

| Column | Type | Rule |
|---|---|---|
| id | uuid | |
| opening_stock_id | uuid | Not null. |
| product_id | uuid | Not null. Physical products only, checked at post. |
| batch_no | text | Null allowed. Required at post when the product tracks batches. |
| expiry_date | date | Null allowed. Required at post when the product tracks expiry. |
| unit_id | uuid | Not null. The product base unit, or a derived unit of it. |
| unit_name | text | Not null. Copied from the unit. |
| factor | numeric(14,3) | Not null. Copied from the unit. |
| qty | numeric(14,3) | Not null, greater than 0. Quantity in `unit_id`. |
| base_qty | numeric(14,3) | Not null. `round(qty * factor, 3)`. Stock quantity. |
| unit_cost | numeric(14,2) | Not null, zero or greater. Cost per entered unit. The API requires it to be at most `mrp`. |
| mrp | numeric(14,2) | Null allowed, zero or greater. GST-inclusive MRP per entered unit. |
| hsn | text | Not null. |
| gst_percent | numeric(4,2) | Not null. |
| sort_order | integer | Not null. |

## stock_lots

| Column | Type | Rule |
|---|---|---|
| id | uuid | |
| company_id | uuid | Not null. |
| product_id | uuid | Not null. |
| purchase_line_id | uuid | Unique when set. |
| opening_stock_line_id | uuid | Unique when set. |
| batch_no | text | Null allowed. |
| expiry_date | date | Null allowed. |
| qty_on_hand | numeric(14,3) | Not null, zero or greater. |
| unit_cost | numeric(14,2) | Not null, zero or greater. Cost per base unit. |
| mrp | numeric(14,4) | Null allowed, zero or greater. MRP per base unit: source line `round(mrp / factor, 4)`. A sale line from this lot cannot total more than `round(base_qty * mrp, 2)`. |
| hsn | text | Not null. |
| gst_percent | numeric(4,2) | Not null. The rate copied onto a sale unless the sale line overrides it. |
| created_at | timestamptz | Not null. |

Check: exactly one of `purchase_line_id` and `opening_stock_line_id` is set. Lots are never merged and never deleted. A trigger lets only `qty_on_hand` change.

Index `(product_id, expiry_date, created_at)` for allocation. A missing expiry sorts after a present expiry, then oldest `created_at` first. A lot with `expiry_date` before the sale `doc_date` is not allocated and cannot be on a posted sale line.

`qty_on_hand` is always the product base unit. It starts as the source line `base_qty`. A sale decreases it by the sale line `base_qty`. A credit note increases it by `base_qty` when goods come back. A debit note decreases it by `base_qty`.

## purchase_bills

| Column | Type | Rule |
|---|---|---|
| id | uuid | |
| company_id | uuid | Not null. |
| supplier_id | uuid | Not null. Same company as the bill. |
| status | text | Not null, default `draft`. |
| doc_no | text | Unique per company when set. |
| doc_date | date | Not null. |
| fy | text | Set at post. |
| tax_mode | text | `inclusive` or `exclusive`. Default `exclusive`. |
| supply_type | text | `intra` or `inter`, set at post. |
| note | text | Not null, default `''`. |
| discount_amount | numeric(14,2) | Not null, default 0, zero or greater. Bill discount before tax; the API caps it at the sum of line nets and splits it into `bill_discount_share`. |
| credit_to_apply | numeric(14,2) | Not null, default 0, zero or greater. |
| supplier_name, supplier_gstin, supplier_address, supplier_state_code, supplier_state_name | text | Snapshot at post. GSTIN and state code nullable. |
| company_legal_name, company_address, company_state_code, company_gstin | text | Snapshot at post. |
| taxable_total, cgst_total, sgst_total, igst_total | numeric(14,2) | Not null, default 0. |
| round_off, grand_total | numeric(14,2) | Not null, default 0. |
| created_by | uuid | Not null. |
| posted_by | uuid | Set at post. |
| posted_at | timestamptz | Set at post. |
| created_at, updated_at | timestamptz | Not null. |

A missing supplier state posts as intra-state. Posted rows require the document number, FY, supply type, snapshots, and poster.

## purchase_lines

Deleted with a draft bill. Each posted line creates one lot. `qty` and `rate` are in the unit typed on the line. `unit_cost` on that lot is `taxable_value / base_qty`, rounded half up to paise. Opening-stock lot cost is the line `unit_cost / factor`, rounded the same way.

| Column | Type | Rule |
|---|---|---|
| id | uuid | |
| purchase_bill_id | uuid | Not null. |
| product_id | uuid | Not null. Physical only. |
| batch_no | text | Same requirement as opening stock. |
| expiry_date | date | Same requirement as opening stock. |
| unit_id, unit_name, factor, qty, base_qty | | Same rules as opening stock. |
| rate | numeric(14,2) | Not null, zero or greater. Per entered unit. |
| discount_amount | numeric(14,2) | Not null, default 0. Cannot exceed `qty * rate`. |
| bill_discount_share | numeric(14,2) | Not null, default 0. This line's part of the header `discount_amount`, in proportion to its net `round(qty * rate - discount_amount, 2)`, by rounded running totals in `sort_order`. Shares add up to the header discount exactly. |
| mrp | numeric(14,2) | Null allowed, zero or greater. GST-inclusive MRP per entered unit. The API requires `line_total <= round(qty * mrp, 2)`. |
| hsn | text | Not null. |
| gst_percent | numeric(4,2) | Not null. |
| product_name, sku | text | Not null. |
| taxable_value, cgst_amount, sgst_amount, igst_amount, line_total | numeric(14,2) | Not null, default 0. Computed from the net after `discount_amount` and `bill_discount_share`. |
| sort_order | integer | Not null. |

## payments

A payment belongs to one purchase bill. Draft payments of a draft bill post in the same transaction as that bill. A later payment is posted on its own. Deleting a draft bill deletes its draft payments.

| Column | Type | Rule |
|---|---|---|
| id | uuid | |
| company_id | uuid | Not null. |
| purchase_bill_id | uuid | Not null. |
| status | text | Not null, default `draft`. |
| doc_no | text | Unique per company when set. |
| doc_date | date | Not null. |
| fy | text | Set at post. |
| mode | text | `cash`, `upi`, `card`, or `bank`. |
| amount | numeric(14,2) | Not null, greater than 0. |
| note | text | Not null, default `''`. |
| reference_no | text | Optional UTR, RRN, auth code, or bank reference, 1 to 100 characters. Null for `cash`. |
| upi_id | text | Optional UPI ID like `name@bank`, 3 to 100 characters. `upi` only. |
| card_last4 | char(4) | Optional last 4 card digits. `card` only. |
| card_network | text | Optional `visa`, `mastercard`, `rupay`, `amex`, or `other`. `card` only. |
| created_by | uuid | Not null. |
| posted_by | uuid | Set at post. |
| posted_at | timestamptz | Set at post. |
| created_at | timestamptz | Not null. |

A check constraint keeps the detail columns in line with `mode` (`009`). Full card numbers, CVV, and expiry are never stored.

Posted amount cannot exceed the bill due at that moment. Due is grand total minus posted payments, minus posted debit notes on that bill, minus posted purchase credit applications, and it is never below zero.

## debit_notes

One note, one purchase bill. Header columns match `purchase_bills` except there is no `credit_to_apply` and no `tax_mode` of its own: tax mode and supply type are copied from the purchase bill at post.

## debit_note_lines

| Column | Type | Rule |
|---|---|---|
| id | uuid | |
| debit_note_id | uuid | Not null. |
| purchase_line_id | uuid | Not null. Must belong to the note’s bill. |
| unit_id, unit_name, factor | | Copied from the purchase line. |
| qty | numeric(14,3) | Not null, zero or greater. In that same unit. |
| base_qty | numeric(14,3) | Not null. `round(qty * factor, 3)`. |
| rate, discount_amount | numeric(14,2) | Rate copied from the purchase line. When qty is above 0, the discount is the purchase line's `discount_amount + bill_discount_share` in proportion to qty. |
| hsn, gst_percent | | Copied from the purchase line. |
| product_name, sku | text | Copied from the purchase line. |
| taxable_value, cgst_amount, sgst_amount, igst_amount, line_total | numeric(14,2) | Not null. `taxable_value` zero or greater, and greater than 0 when `qty` is 0. |
| sort_order | integer | Not null. |

Returned `qty` cannot exceed the purchase line `qty` still out. Returned `base_qty` cannot exceed qty still on that lot. Qty 0 is a price or tax cut and does not change the lot. The posted notes on one purchase line, returns and price cuts together, cannot reverse more than that line's value: `taxable_value` on an exclusive bill, `line_total` on an inclusive one, with one paisa of rounding allowed per note line. The reversed amounts are stored here; they are not recomputed from the purchase line later.

## purchase_credit_applications

Inserted at post of a purchase bill when `credit_to_apply` is above 0. Insert-only.

| Column | Type | Rule |
|---|---|---|
| id | uuid | |
| purchase_bill_id | uuid | Not null, unique. One application per bill. |
| amount | numeric(14,2) | Not null, greater than 0. |
| created_at | timestamptz | Not null. |

The amount cannot exceed unapplied supplier credit, or the bill total after payments and debit notes.

## sale_invoices

Same shape as `purchase_bills`, with these differences:

| Column | Type | Rule |
|---|---|---|
| customer_id | uuid | Not null, instead of supplier. |
| sale_type | text | `retail` or `wholesale`. |
| tax_mode | text | Chosen on the draft. Retail starts from `company.retail_tax_mode`, wholesale from `company.wholesale_tax_mode`. |
| customer_name, customer_gstin, customer_address, customer_state_code, customer_state_name | text | Snapshot at post. |
| staff_id | uuid | Null allowed. Same company as the invoice. Set on the draft only; the API requires an active staff member at draft save and at post. |
| staff_name | text | Snapshot at post. A posted row has both `staff_id` and `staff_name`, or neither. |

The cash customer is allowed only when posted receipts in the same transaction plus `credit_to_apply` equal `grand_total`. Its `credit_to_apply` cannot exceed the cash customer's posted credit notes dated on the invoice date, minus credit already applied to cash sales on that date.

## sale_lines

Same money and snapshot columns as `purchase_lines`, plus:

| Column | Type | Rule |
|---|---|---|
| lot_id | uuid | Null for a service. Required for a physical product at post. |
| gst_percent | numeric(4,2) | Copied from the lot, or from the product for a service. The user may override it before post. |

`sale_lines` has `bill_discount_share` (from `sale_invoices.discount_amount`) but no `mrp` column: the cap comes from the lot, `line_total <= round(base_qty * stock_lots.mrp, 2)`, checked at draft save and at post. Selling `rate` is entered on the line. It is not the lot cost.

## receipts

Same columns as `payments`, with `sale_invoice_id` instead of `purchase_bill_id`. A receipt does not change stock or tax.

## credit_notes

One note, one sale invoice. Header matches `debit_notes`, with the customer snapshot in place of the supplier snapshot. Tax mode and supply type are copied from the sale invoice.

## credit_note_lines

Same columns as `debit_note_lines`, with `sale_line_id` instead of `purchase_line_id`. Returned `qty` cannot exceed that sale line’s `qty` still out. The same value cap applies against the sale line. Stock increases by `base_qty` only when the sale line has a lot and `base_qty` is above 0. A service reversal and a price cut do not change stock.

## sale_credit_applications

Same columns as `purchase_credit_applications`, with `sale_invoice_id`.

## Due and credit

Computed, not stored.

- Sale due = grand total − posted receipts − posted credit notes on its lines − its credit application, floored at 0.
- Unapplied customer credit = the sum over sale invoices of `max(0, receipts + credit notes + credit applied to that invoice − grand total)` minus the sum of `sale_credit_applications`.
- Supplier due and unapplied supplier credit use purchase bills, payments, debit notes, and `purchase_credit_applications`.
- Customer balance = posted sale grand totals − posted receipts − posted credit notes.
- Supplier balance = posted purchase grand totals − posted payments − posted debit notes.

## Post transaction

One database transaction. Lock `document_series` for that type and FY. Lock every lot in `id` order. Lock the source invoice or bill when posting a receipt, payment, credit note, debit note, or credit application.

Order: validate, write snapshots and totals, change `qty_on_hand` by each line `base_qty`, insert payments or receipts that post with the document, insert the credit application, assign `doc_no`, set `posted`.

A qty that spans lots is split into one sale line per lot before this transaction. The database stores one lot on each sale line.
