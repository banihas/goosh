import { Effect, Option, Schema } from 'effect';
import { ValidationFailure } from './errors';

/** Decode untrusted JSON text through a Schema, keeping failures typed. */
export function decodeJsonEffect<S extends Schema.Constraint>(
  schema: S,
  text: string,
): Effect.Effect<
  S['Type'],
  ValidationFailure,
  S['DecodingServices']
> {
  return Effect.gen(function* () {
    const value = yield* Effect.try({
      try: () => JSON.parse(text) as unknown,
      catch: (cause) =>
        new ValidationFailure({ message: 'Invalid JSON.', cause }),
    });
    return yield* Schema.decodeUnknownEffect(schema)(value).pipe(
      Effect.mapError(
        (error) =>
          new ValidationFailure({
            message: error.message || 'Unexpected JSON shape.',
            cause: error,
          }),
      ),
    );
  });
}

/**
 * Synchronous Schema-backed JSON decode for nullable boundary helpers.
 * Returns `undefined` when the text is not valid JSON or does not match.
 */
export function decodeJsonOption<
  S extends Schema.Constraint & { readonly DecodingServices: never },
>(
  schema: S,
  text: string,
): S['Type'] | undefined {
  const result = Schema.decodeUnknownOption(Schema.fromJsonString(schema))(text);
  return Option.isSome(result) ? result.value : undefined;
}

/** Parse JSON without committing to a shape; `undefined` means invalid JSON. */
export function parseJsonOption(text: string): unknown | undefined {
  return decodeJsonOption(Schema.Unknown, text);
}
