# Changelog

Releases of Stockroom Inventory. Each release bumps `package.json`'s version and `src/release.ts` (they must match: a test checks), and `/healthz` reports it.

## 2.0.0 (2026-12-12)

First release of Stockroom Inventory, a new product on the same sign-in and platform as the Stockroom sales server.

- New schema (migrations 0001 to 0004): suppliers, products, append-only stock movements, purchase orders and their lines, company settings, the audit log and billing, all under forced row-level security; a demo stockroom seed for any company.
- Inventory tools: list_stock, get_product_history, record_stock_change, add_product, list_suppliers, add_supplier, inventory_overview.
- Purchasing tools: suggest_reorders, add_to_po_draft, view_po_draft, clear_po_draft, submit_po_draft, list_purchase_orders, get_purchase_order, decide_purchase_order (manager, typed approval), record_po_receipt.
- Roles manager and staff. Staff run the stockroom; managers approve orders, write off stock, add products and suppliers, and manage people, settings and the plan.
- Four screens: stock table, reorder form, purchase-order card, inventory dashboard; plus the plan and usage screen.
- The purchase-order draft in the user's Durable Object, kept between messages for three days.
- Plans, usage limits and Stripe test-mode checkout carried over from the billing work, one unit per call.
- Removed from the sales server: sales, orders, reports, imports, events, policy search, skills, the enterprise tier and Workers KV.
