import { z } from "zod";

const optionalLocationPart = (maximumLength: number) =>
  z.string().trim().max(maximumLength).optional();

/** A minimal shopper-supplied checkout location. Hosts decide which address basis to use. */
export const checkoutDestinationSchema = z
  .strictObject({
    country: z
      .string()
      .trim()
      .regex(/^[a-zA-Z]{2}$/),
    region: optionalLocationPart(128),
    postcode: optionalLocationPart(32),
    city: optionalLocationPart(128),
  })
  .transform(({ country, region, postcode, city }) => ({
    country: country.toUpperCase(),
    ...(region ? { region } : null),
    ...(postcode ? { postcode } : null),
    ...(city ? { city } : null),
  }));
