export type SupplyType = "intra" | "inter";

export type Discount = {
  discountType: "percent" | "flat";
  discountPercent: number | null;
  discountAmountPaise: number | null;
  maxDiscountPaise: number | null;
};

export type TaxSplit = {
  taxableAmountPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalTaxPaise: number;
  totalAmountPaise: number;
};

export function discountPaise(amountPaise: number, offer: Discount): number {
  if (offer.discountType === "flat") return Math.min(amountPaise, offer.discountAmountPaise ?? 0);
  const raw = Math.round((amountPaise * (offer.discountPercent ?? 0)) / 100);
  return Math.min(amountPaise, offer.maxDiscountPaise === null ? raw : Math.min(raw, offer.maxDiscountPaise));
}

export function taxOn(taxableAmountPaise: number, taxPercent: number, supplyType: SupplyType): TaxSplit {
  return split(taxableAmountPaise, Math.round((taxableAmountPaise * taxPercent) / 100), supplyType);
}

// A GST-inclusive amount, such as a manual payment, split into taxable value and tax that add back to it exactly.
export function taxWithin(totalAmountPaise: number, taxPercent: number, supplyType: SupplyType): TaxSplit {
  const taxable = Math.round((totalAmountPaise * 100) / (100 + taxPercent));
  return split(taxable, totalAmountPaise - taxable, supplyType);
}

function split(taxableAmountPaise: number, totalTaxPaise: number, supplyType: SupplyType): TaxSplit {
  const cgstPaise = supplyType === "intra" ? Math.floor(totalTaxPaise / 2) : 0;
  const sgstPaise = supplyType === "intra" ? totalTaxPaise - cgstPaise : 0;
  return {
    taxableAmountPaise,
    cgstPaise,
    sgstPaise,
    igstPaise: supplyType === "inter" ? totalTaxPaise : 0,
    totalTaxPaise,
    totalAmountPaise: taxableAmountPaise + totalTaxPaise,
  };
}

export function rupees(paise: number): number {
  return paise / 100;
}
