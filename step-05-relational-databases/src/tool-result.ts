// A recoverable tool error: the model reads the text and decides what to do
// next, instead of the call crashing.
export function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}
