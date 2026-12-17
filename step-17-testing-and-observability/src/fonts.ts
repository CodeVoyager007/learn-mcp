// The two typefaces of the sign-in pages, served by this Worker so the pages
// load nothing from other sites. The files come from the pinned Fontsource
// packages (SIL Open Font License 1.1); Wrangler bundles each .woff2 as an
// ArrayBuffer through the "Data" rule in wrangler.jsonc. Latin subset only,
// about 95 KB for all four.
import cormorant400 from "@fontsource/cormorant-garamond/files/cormorant-garamond-latin-400-normal.woff2";
import cormorant500 from "@fontsource/cormorant-garamond/files/cormorant-garamond-latin-500-normal.woff2";
import inter400 from "@fontsource/inter/files/inter-latin-400-normal.woff2";
import inter500 from "@fontsource/inter/files/inter-latin-500-normal.woff2";

// The version is in the path, so a font update gets a new URL and the files
// can be cached for a year.
export const FONT_PATH = "/fonts/5.3.0/";

const FILES: Record<string, ArrayBuffer> = {
  "cormorant-400.woff2": cormorant400,
  "cormorant-500.woff2": cormorant500,
  "inter-400.woff2": inter400,
  "inter-500.woff2": inter500,
};

export function handleFont(request: Request): Response | null {
  const { pathname } = new URL(request.url);
  if (!pathname.startsWith(FONT_PATH)) return null;
  const file = FILES[pathname.slice(FONT_PATH.length)];
  if (!file || (request.method !== "GET" && request.method !== "HEAD")) return new Response("Not found", { status: 404 });
  return new Response(request.method === "HEAD" ? null : file, {
    headers: {
      "Content-Type": "font/woff2",
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

// The @font-face rules the page shell puts in its <style>.
export const FONT_FACES = [
  ["Cormorant Garamond", 400, "cormorant-400"],
  ["Cormorant Garamond", 500, "cormorant-500"],
  ["Inter", 400, "inter-400"],
  ["Inter", 500, "inter-500"],
]
  .map(
    ([family, weight, file]) =>
      `@font-face { font-family: "${family}"; font-style: normal; font-weight: ${weight}; font-display: swap; src: url("${FONT_PATH}${file}.woff2") format("woff2"); }`,
  )
  .join("\n");
