// Step 20: creates Stockroom's two paid plans in your Stripe account, in
// TEST MODE only, and prints the price ids to put in wrangler.jsonc.
//
//   npm run stripe:setup
//
// Reads STRIPE_SECRET_KEY from .dev.vars (or DEV_VARS_FILE). A live key is
// refused. Safe to run twice: each price has a lookup key, and a price that
// already exists is reused instead of created again. Prints ids only, never
// the key.
import { devVar } from "./db-env.mjs";

const PLANS = [
  { lookup: "stockroom_pro_monthly", name: "Stockroom Pro", cents: 1900, units: 5000, binding: "STRIPE_PRICE_PRO" },
  { lookup: "stockroom_team_monthly", name: "Stockroom Team", cents: 7900, units: 25000, binding: "STRIPE_PRICE_TEAM" },
];

const key = devVar("STRIPE_SECRET_KEY");
if (!/^(sk|rk)_test_[A-Za-z0-9]+$/.test(key ?? "")) {
  console.error("STRIPE_SECRET_KEY in .dev.vars must be a TEST-mode key (sk_test_ or rk_test_). Nothing was created.");
  process.exit(1);
}

async function stripe(method, path, form) {
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: form ? new URLSearchParams(form) : undefined,
  });
  const body = await response.json();
  if (!response.ok) throw new Error(`Stripe ${method} ${path} failed (${response.status}): ${body.error?.message ?? "no message"}`);
  return body;
}

for (const plan of PLANS) {
  const found = await stripe("GET", `prices?active=true&lookup_keys[]=${plan.lookup}`);
  let price = found.data?.[0];
  if (price) {
    console.log(`${plan.name}: already set up`);
  } else {
    const product = await stripe("POST", "products", { name: plan.name, description: `${plan.units.toLocaleString("en-US")} usage units a month`, "metadata[stockroom_plan]": plan.lookup });
    price = await stripe("POST", "prices", {
      product: product.id,
      currency: "usd",
      unit_amount: String(plan.cents),
      "recurring[interval]": "month",
      lookup_key: plan.lookup,
    });
    console.log(`${plan.name}: created`);
  }
  if (price.livemode) throw new Error("Stripe returned a live-mode price. Stop and check the key.");
  console.log(`  "${plan.binding}": "${price.id}"`);
}
console.log("\nPut these two lines in wrangler.jsonc (vars of each environment you use), then deploy.");
