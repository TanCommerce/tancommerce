import { z } from "zod";

// Checkout notes are plain text and are never used as markup or payment metadata.
export const checkoutNoteSchema = z
  .string()
  .transform((value) => value.replaceAll(/\r\n?/g, "\n").trim())
  .pipe(
    z
      .string()
      .max(1000)
      .refine((value) =>
        Array.from(value).every((character) => {
          const code = character.codePointAt(0) ?? 0;
          return (code >= 32 && code !== 127) || code === 9 || code === 10;
        }),
      ),
  );

export const storedCheckoutNoteSchema = z.preprocess(
  (value) => (value === null || value === "" ? undefined : value),
  checkoutNoteSchema.optional(),
);
