import { BadRequestException } from "@nestjs/common";

const GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export function gstinCheckChar(first14: string): string {
  let sum = 0;
  for (let index = 0; index < 14; index += 1) {
    const product = GSTIN_CHARS.indexOf(first14[index]) * (index % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36];
}

export function gstinValue(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9]{2}[0-9A-Za-z]{13}$/.test(value.trim())) {
    throw new BadRequestException("gstin must be a 15-character GSTIN");
  }
  const gstin = value.trim().toUpperCase();
  if (gstinCheckChar(gstin.slice(0, 14)) !== gstin[14]) {
    throw new BadRequestException("gstin check character is wrong; check the GSTIN for typos");
  }
  return gstin;
}

export function assertGstinState(gstin: string | null, stateCode: string | null): void {
  if (!gstin) return;
  if (!stateCode) throw new BadRequestException("stateCode is required when gstin is set");
  if (gstin.slice(0, 2) !== stateCode.trim()) {
    throw new BadRequestException("gstin state code must match stateCode");
  }
}

export function hsnValue(value: unknown): string {
  if (typeof value !== "string" || !/^([0-9]{4}|[0-9]{6}|[0-9]{8})$/.test(value.trim())) {
    throw new BadRequestException("hsn must be 4, 6, or 8 digits");
  }
  return value.trim();
}
