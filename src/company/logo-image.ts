import { BadRequestException } from "@nestjs/common";

export const LOGO_MAX_BYTES = 512 * 1024;
// The PDF report decodes every pixel, so a small file with huge dimensions could exhaust memory.
export const LOGO_MAX_SIDE = 2048;

export type LogoImage = { mime: "image/png" | "image/jpeg"; width: number; height: number };

const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function imageOf(body: Buffer): LogoImage {
  if (body.length === 0) throw new BadRequestException("Logo image (PNG or JPEG) is required");
  if (body.length > LOGO_MAX_BYTES) throw new BadRequestException("Logo must be 512 KB or smaller");
  const image = png(body) ?? jpeg(body);
  if (!image) throw new BadRequestException("Logo must be a valid PNG or JPEG image");
  if (image.width > LOGO_MAX_SIDE || image.height > LOGO_MAX_SIDE) {
    throw new BadRequestException(`Logo must be at most ${LOGO_MAX_SIDE} by ${LOGO_MAX_SIDE} pixels`);
  }
  return image;
}

function png(body: Buffer): LogoImage | null {
  if (body.length < 24 || !body.subarray(0, 8).equals(pngSignature) || body.toString("latin1", 12, 16) !== "IHDR") return null;
  const width = body.readUInt32BE(16);
  const height = body.readUInt32BE(20);
  return width > 0 && height > 0 ? { mime: "image/png", width, height } : null;
}

// Walks the JPEG markers to the first start-of-frame, which holds the dimensions.
function jpeg(body: Buffer): LogoImage | null {
  if (body.length < 4 || body[0] !== 0xff || body[1] !== 0xd8 || body[2] !== 0xff) return null;
  let offset = 2;
  while (offset + 4 <= body.length) {
    if (body[offset] !== 0xff) return null;
    const marker = body[offset + 1];
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = body.readUInt16BE(offset + 2);
    if (length < 2) return null;
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      if (offset + 9 > body.length) return null;
      const height = body.readUInt16BE(offset + 5);
      const width = body.readUInt16BE(offset + 7);
      return width > 0 && height > 0 ? { mime: "image/jpeg", width, height } : null;
    }
    offset += 2 + length;
  }
  return null;
}
