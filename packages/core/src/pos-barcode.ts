import { z } from "zod";

/** Numeric GTIN formats supported by the POS catalog lookup. */
export const posBarcodeSchema = z.string().regex(/^(?:\d{8}|\d{12}|\d{13}|\d{14})$/);
