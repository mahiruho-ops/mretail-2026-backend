import { BadRequestException } from "@nestjs/common";

export type PaymentMode = "cash" | "upi" | "card" | "bank";
export type CardNetwork = "visa" | "mastercard" | "rupay" | "amex" | "other";

export type PaymentDetails = {
  referenceNo: string | null;
  upiId: string | null;
  cardLast4: string | null;
  cardNetwork: CardNetwork | null;
};

export const PAYMENT_DETAIL_FIELDS = ["referenceNo", "upiId", "cardLast4", "cardNetwork"] as const;

const cardNetworks: CardNetwork[] = ["visa", "mastercard", "rupay", "amex", "other"];

export function modeOf(value: unknown): PaymentMode {
  if (value !== "cash" && value !== "upi" && value !== "card" && value !== "bank") {
    throw new BadRequestException("mode must be cash, upi, card, or bank");
  }
  return value;
}

// Fields sent in input are checked against the mode and refused when they do not fit. On an update,
// fields not sent keep their current value when it still fits the mode and are cleared otherwise, so
// a draft can switch from card to upi or cash without sending nulls. Card numbers, CVV and expiry are
// never accepted: only the last 4 digits and the network.
export function parsePaymentDetails(input: Record<string, unknown>, mode: PaymentMode, current?: PaymentDetails): PaymentDetails {
  const sent = (field: (typeof PAYMENT_DETAIL_FIELDS)[number]) => field in input;
  const details: PaymentDetails = {
    referenceNo: sent("referenceNo") ? referenceNoOf(input.referenceNo) : (current?.referenceNo ?? null),
    upiId: sent("upiId") ? upiIdOf(input.upiId) : (current?.upiId ?? null),
    cardLast4: sent("cardLast4") ? cardLast4Of(input.cardLast4) : (current?.cardLast4 ?? null),
    cardNetwork: sent("cardNetwork") ? cardNetworkOf(input.cardNetwork) : (current?.cardNetwork ?? null),
  };
  for (const field of PAYMENT_DETAIL_FIELDS) {
    if (details[field] === null || allowed(field, mode)) continue;
    if (sent(field)) {
      throw new BadRequestException(mode === "cash" ? `${field} is not allowed for cash mode` : `${field} is only allowed for ${field === "upiId" ? "upi" : "card"} mode`);
    }
    details[field] = null;
  }
  return details;
}

export function detailsOf(row: Record<string, unknown>): PaymentDetails {
  return {
    referenceNo: (row.reference_no as string | null) ?? null,
    upiId: (row.upi_id as string | null) ?? null,
    cardLast4: (row.card_last4 as string | null)?.trim() ?? null,
    cardNetwork: (row.card_network as CardNetwork | null) ?? null,
  };
}

export function detailValues(details: PaymentDetails): Array<string | null> {
  return [details.referenceNo, details.upiId, details.cardLast4, details.cardNetwork];
}

function allowed(field: (typeof PAYMENT_DETAIL_FIELDS)[number], mode: PaymentMode): boolean {
  if (mode === "cash") return false;
  if (field === "upiId") return mode === "upi";
  if (field === "cardLast4" || field === "cardNetwork") return mode === "card";
  return true;
}

function optionalText(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new BadRequestException(`${field} must be a string`);
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function referenceNoOf(value: unknown): string | null {
  const text = optionalText(value, "referenceNo");
  if (text !== null && text.length > 100) throw new BadRequestException("referenceNo must be at most 100 characters");
  return text;
}

function upiIdOf(value: unknown): string | null {
  const text = optionalText(value, "upiId");
  if (text !== null && (text.length < 3 || text.length > 100 || !/^[^\s@]+@[^\s@]+$/.test(text))) {
    throw new BadRequestException("upiId must be a UPI ID like name@bank, at most 100 characters");
  }
  return text;
}

function cardLast4Of(value: unknown): string | null {
  const text = optionalText(value, "cardLast4");
  if (text !== null && !/^[0-9]{4}$/.test(text)) throw new BadRequestException("cardLast4 must be 4 digits");
  return text;
}

function cardNetworkOf(value: unknown): CardNetwork | null {
  const text = optionalText(value, "cardNetwork")?.toLowerCase() ?? null;
  if (text !== null && !cardNetworks.includes(text as CardNetwork)) {
    throw new BadRequestException("cardNetwork must be visa, mastercard, rupay, amex, or other");
  }
  return text as CardNetwork | null;
}
