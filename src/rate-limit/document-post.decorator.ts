import { applyDecorators, HttpCode, SetMetadata } from "@nestjs/common";

export const DOCUMENT_POST = "document_post";

export const DocumentPost = () => applyDecorators(SetMetadata(DOCUMENT_POST, true), HttpCode(200));

export type AuthUser = {
  id: string;
  email: string;
  fullName: string;
};
