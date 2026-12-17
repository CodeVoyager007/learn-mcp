// A recoverable tool error: the model reads the text and decides what to do
// next, instead of the call crashing.
export function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

// A database failure. The log gets the Postgres error code and message, never
// the query's parameters, rows or the error's `detail` (which can quote a
// row's values) or the connection string. The model gets a short,
// recoverable message.
export function databaseError(error: unknown) {
  const e = error as { code?: string; message?: string };
  console.error("sales database error", { code: e?.code, message: e?.message });
  return toolError("The sales database didn't answer just now. Try the same call again in a moment.");
}
