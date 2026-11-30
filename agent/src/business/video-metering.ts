import { z } from 'zod';

// Protobuf int64 values are decoded as decimal strings to retain their precision.
const positiveInt64 = z
  .string()
  .regex(/^[0-9]{1,19}$/)
  .transform((value) => BigInt(value))
  .refine((value) => value > 0n && value <= (1n << 63n) - 1n);

const videoTerms = z.object({
  duration_seconds: positiveInt64.refine((value) => value <= 1n << 40n),
  width: positiveInt64,
  height: positiveInt64,
  frames_per_second: positiveInt64,
  pixels_per_token: positiveInt64,
  minimum_tokens: z
    .union([positiveInt64, z.literal('0').transform(() => 0n)])
    .optional(),
  maximum_tokens: positiveInt64,
});

/** Estimates a single fixed-duration output using the published metering terms. */
export function estimateVideoTokens(input: unknown): bigint | undefined {
  const parsed = videoTerms.safeParse(input);
  if (!parsed.success) return undefined;
  const terms = parsed.data;
  const pixels =
    terms.duration_seconds *
    terms.width *
    terms.height *
    terms.frames_per_second;
  const rounded =
    (pixels + terms.pixels_per_token - 1n) / terms.pixels_per_token;
  const minimum = terms.minimum_tokens ?? 0n;
  const estimate = rounded < minimum ? minimum : rounded;
  return estimate <= terms.maximum_tokens ? estimate : undefined;
}
