# Client validation: Stockroom Inventory

The client is a family member who runs a small poly bag supply business. I call him "the owner" and leave the business name out. He sells poly bags to shops; he is a supplier, not a shop, so his "products" are bag sizes and his "supplier" is the site area where he picks up stock.

## 1. Discovery notes

**How the interview happened:** not a 30-minute call. I sent him the ten questions on WhatsApp and he answered in text, in Roman Urdu. The answers below are my plain-English translation. Answers received 17 December 2026, with follow-up answers the same day. Only the owner answered.

| # | Question | His answer (translated) |
|---|---|---|
| 1 | How do you track stock today? | In my head, and in a register. |
| 2 | How many products and sizes? | 10 sizes in all: 7 sizes of normal grocery poly bag and 3 sizes of milk bag (follow-up answer). |
| 3 | How many shops buy, and how often? | About 21 shops right now. Some buy twice a week, some take a whole month's stock at once. |
| 4 | How do you know when to reorder? | The register has the amounts, so I have to keep checking it. |
| 5 | Stockouts or overstock, and what they cost? | Stock runs out often. Then I have to go to the site area to pick up more, so shops get their goods late. Sometimes too much comes in, when a shop has not finished what it bought and does not take new stock. |
| 6 | Who else handles stock? | One or two people with me, to keep a check and balance. |
| 7 | Wrong entries? | No problem with wrong entries so far, because we write everything in the register by hand. |
| 8 | Approval before big purchases? | Of course I approve big purchases first. Nothing is bought without the owner's approval. |
| 9 | Would you use it in chat, on what device? | Yes, I would love to, but on my phone. |
| 10 | What would you pay a month? | Maybe, but I want to test it for a few days first. |

**What I take from it:**

- Stock lives in his memory and a paper register. Reordering means re-reading the register.
- The real pain is stockouts: a trip to the site area and late deliveries to shops. Overstock is a smaller second problem.
- He has a clear approval rule (owner approves big purchases), which matches the manager role.
- He and one or two helpers would use it, on phones.
- He gave no price. He wants a trial first.

**Follow-up answers:**

- AI apps: he has Grok, Claude, ChatGPT and Gemini on his phone. Claude and ChatGPT are the two this app supports.
- Scope: he wants his own stock only, not the stock in his 21 shops.
- Warning time: he needs a warning 2 to 3 days before a size runs out, because restocking means a long trip to the site area.

- Never on its own: "Ordering stock, approving stock and removing or cancelling any order must be done by me only."

## 2. Proposal (one page)

**Problem in his words:** "Stock runs out often, then I have to go to the site area to pick up more, so shops get their goods late."

**What Stockroom Inventory will do for him:**

- Hold his 10 bag sizes as products: 7 normal grocery bag sizes and 3 milk bag sizes.
- Show stock on hand when he asks on his phone, in plain words.
- Let him or a helper record a sale to a shop or a pickup from the site area in one sentence, with the history showing who did it (his check and balance).
- Warn him 2 to 3 days before a size runs out. The app warns at a reorder point, so each size's reorder point is set to about 3 days of his usual sales of that size.
- Build a purchase from those warnings; nothing counts until he, as owner, approves it.
- Keep his data apart from every other company on the app.

**Out of scope:**

- The 21 shops' own stock, and tracking each shop separately (who bought what, what they owe). He asked for his own stock only.
- Predicting when a shop will reorder, so overstock from shops that do not reorder is only helped indirectly.
- Sending orders to the site area or factory. He still calls or goes himself.
- Accounting, payments and invoices.
- Replacing the register on day one. He keeps the register during the trial.

**Timeline:**

- Day 1: set up his company, his products, reorder points and his helpers' accounts. Add the connector on his phone.
- Days 2 to 5: free trial (he asked to test a few days). He keeps the register alongside.
- After the trial: run the acceptance tests with him, then decide on the paid plan.

## 3. Price

**Offer:** a free trial on the Free plan (300 calls), then **Pro at $20 a month**, the listed price in NOTES.md. No set-up fee, because the set-up is one day of data entry and he is a single small business.

Why Pro is enough: 10 sizes and 21 shops, some twice a week, is roughly 100 to 150 sales a month, plus pickups, stock checks and approvals. That is a few hundred calls a month, far under Pro's 5,000.

**Costs behind it (NOTES.md, Price):** about $1.50 a shop a month to run at 20 shops (Workers, Durable Objects, D1, Hyperdrive, Neon, and the Stripe fee). Support time is the real cost.

**His reaction:** he did not name a number; he said "maybe, but I want to test it for a few days." So the price is not yet agreed. TODO: ask again after the trial.

## 4. Demo feedback

Date, who watched, in which client: 17 December 2026, the owner, live on his phone.

What he asked for next, in his words:
- "I want Roman Urdu in the app, not only English."
- "I need a way to enter quantities in decimals."

Next steps (not built yet):
- Roman Urdu in the screens and replies, next to English.
- Decimal quantities (today stock changes take whole numbers only).
- Only the owner can submit a draft for approval. Today staff can submit; it does not count until he approves, but he wants ordering to be his alone.
- A way for the owner to cancel an order after he has approved it. Today an order can only be rejected while it waits for approval.

## 5. Acceptance tests and results

Written from his answers and run with him watching in the live demo on 17 December 2026. All six passed.

| # | Acceptance test (in his words) | Expected | Result | Passed? |
|---|---|---|---|---|
| 1 | "I can use it on my phone." | He adds the connector in the Claude or ChatGPT phone app and asks for his stock; the answer comes back on the phone. | Shown live on his phone, 17 Dec 2026 | PASSED |
| 2 | "Ordering, approving and cancelling any order is done by me only." | The AI or a helper (staff) can draft an order and send it for approval, but it does not count. Staff get a permission error on approve or reject. Only the owner (manager) approves or rejects, and approving needs him to type the order number himself. | Shown live on his phone, 17 Dec 2026 | PASSED |
| 3 | "Warn me at least 2 days before any of my 10 sizes runs out." | Each reorder point is set to about 3 days of that size's sales. When sales bring a size below it, "what's running low?" lists it first and suggest_reorders proposes a quantity, with at least 2 days of stock still left. | Shown live on his phone, 17 Dec 2026 | PASSED |
| 4 | "All my bag sizes are there." | The stock table shows all 10 sizes (7 normal, 3 milk) with the right amounts. | Shown live on his phone, 17 Dec 2026 | PASSED |
| 5 | "My helpers can note a sale, and I can check who wrote what." | A helper records "sold 200 large bags to a shop" in one sentence; stock goes down and the history shows the helper's name. | Shown live on his phone, 17 Dec 2026 | PASSED |
| 6 | "Nobody from another business can see my stock." | Signed in as a user of a different company, his products, stock and orders read as not found. | Shown live on his phone, 17 Dec 2026 | PASSED |
