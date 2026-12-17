// Step 17, CI only: send the test helpers' Neon HTTP queries to the local
// stand-in (test/ci/neon-http-standin.mjs) instead of Neon.
import { neonConfig } from "@neondatabase/serverless";

neonConfig.fetchEndpoint = () => "http://127.0.0.1:4444/sql";
