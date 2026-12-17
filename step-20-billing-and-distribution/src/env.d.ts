// Wrangler types configured bindings; secrets and test-only connection URLs
// are supplied separately through Wrangler secrets and the local test env.
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    OWNER_DATABASE_URL: string;
    ENTERPRISE_OWNER_DATABASE_URL: string;
    REQUEST_STATE_KEY: string;
    STRIPE_SECRET_KEY: string;
    STRIPE_WEBHOOK_SECRET: string;
  }
}

interface Env {
  BETTER_AUTH_SECRET: string;
  OWNER_DATABASE_URL: string;
  ENTERPRISE_OWNER_DATABASE_URL: string;
  REQUEST_STATE_KEY: string;
  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
}
