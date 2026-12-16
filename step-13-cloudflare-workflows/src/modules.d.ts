// Wrangler's "Data" rule (wrangler.jsonc) imports .woff2 files as raw bytes.
declare module "*.woff2" {
  const data: ArrayBuffer;
  export default data;
}
