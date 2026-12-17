ALTER TABLE company
  ADD COLUMN separate_service_series boolean NOT NULL DEFAULT false;

-- One logo per company, kept out of the company row so company reads never load the image.
CREATE TABLE company_logos (
  company_id uuid PRIMARY KEY REFERENCES company(id) ON DELETE CASCADE,
  data bytea NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 524288),
  mime text NOT NULL CHECK (mime IN ('image/png', 'image/jpeg')),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE document_series DROP CONSTRAINT IF EXISTS document_series_doc_type_check;
ALTER TABLE document_series
  ADD CONSTRAINT document_series_doc_type_check CHECK (doc_type IN (
    'opening_stock', 'purchase_bill', 'payment', 'debit_note',
    'sale_invoice', 'service_sale_invoice', 'receipt', 'credit_note'
  ));
