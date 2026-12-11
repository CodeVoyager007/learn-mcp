// The sales policies Stockroom's two demo companies keep, and the product
// descriptions find_products searches. `npm run embed` loads them, one
// passage per numbered rule, for every company in the tenants registry:
// shared-tier companies get the "standard" set and enterprise companies the
// "wholesale" set (a bigger customer, with a higher discount limit).
//
// The citation is the document and the LINE the rule sits on in its text
// below (line 1 is the title), so a person can open the document and check.

export interface PolicyDocument {
  id: string;
  title: string;
  text: string;
}

export interface Passage {
  documentId: string;
  title: string;
  line: number;
  content: string;
}

export type PolicySetName = "standard" | "wholesale";

const STANDARD: PolicyDocument[] = [
  {
    id: "discounts",
    title: "Discount policy",
    text: `Discount policy

1. A sales rep may give up to 5% off the list price on any order without asking anyone.
2. A discount above 5% and up to 10% needs a sales manager's approval before the order is confirmed.
3. No order may get more than 10% off the list price, for any customer, new or old.
4. A new customer's first order gets no more than 5% off the list price.
5. Cooking oil and ghee are never discounted, because the supplier fixes their price.
6. An order of 50 or more units of one product gets a 3% volume discount, which counts toward the 10% limit.`,
  },
  {
    id: "returns",
    title: "Returns policy",
    text: `Returns policy

1. Unopened products can be returned within 14 days of delivery for a full refund.
2. Opened products can't be returned unless they arrived damaged or past their expiry date.
3. Damaged or expired products must be reported within 48 hours of delivery, with a photo.
4. Refunds are paid as store credit within 7 days; a cash refund needs a manager's approval.
5. The customer pays for return delivery, unless the product arrived damaged, expired or wrong.`,
  },
  {
    id: "credit-terms",
    title: "Credit terms",
    text: `Credit terms

1. A new customer pays cash on delivery for their first three orders.
2. After three orders paid on time, a customer can buy on 30-day credit, up to PKR 200,000 owed at once.
3. An invoice unpaid after 30 days puts the account on hold: no new orders on credit until it is paid.
4. Raising a customer's credit limit needs the finance team's approval.
5. Payments more than 60 days late are charged 2% of the amount owed for each extra month.`,
  },
];

const WHOLESALE: PolicyDocument[] = [
  {
    id: "discounts",
    title: "Discount policy",
    text: `Discount policy

1. A sales rep may give up to 7% off the list price on any order without asking anyone.
2. A discount above 7% and up to 15% needs a sales manager's approval before the order is confirmed.
3. No order may get more than 15% off the list price, for any customer, new or old.
4. A new customer's first order gets no more than 7% off the list price.
5. Cooking oil and ghee are never discounted, because the supplier fixes their price.
6. An order of 100 or more units of one product gets a 5% volume discount, which counts toward the 15% limit.`,
  },
  {
    id: "returns",
    title: "Returns policy",
    text: `Returns policy

1. Unopened products can be returned within 30 days of delivery for a full refund.
2. Opened products can be returned within 7 days only if most of the pack is unused; otherwise only if damaged or expired.
3. Damaged or expired products must be reported within 72 hours of delivery, with a photo.
4. Refunds are paid by bank transfer within 10 days.
5. Stockroom pays for return delivery on every return.`,
  },
  {
    id: "credit-terms",
    title: "Credit terms",
    text: `Credit terms

1. A new customer pays cash on delivery for their first two orders.
2. After two orders paid on time, a customer can buy on 45-day credit, up to PKR 500,000 owed at once.
3. An invoice unpaid after 45 days puts the account on hold: no new orders on credit until it is paid.
4. Raising a customer's credit limit needs the finance team's approval.
5. Payments more than 60 days late are charged 1.5% of the amount owed for each extra month.`,
  },
];

export const POLICY_SETS: Record<PolicySetName, PolicyDocument[]> = { standard: STANDARD, wholesale: WHOLESALE };

// One passage per numbered rule ("3. No order may ..."), with the line it
// is on. Anything else (the title, blank lines) is not a passage.
export function splitIntoPassages(doc: PolicyDocument): Passage[] {
  const passages: Passage[] = [];
  doc.text.split(/\r?\n/).forEach((raw, i) => {
    const match = raw.match(/^\s*\d+\.\s+(.+?)\s*$/);
    if (match) passages.push({ documentId: doc.id, title: doc.title, line: i + 1, content: match[1] });
  });
  return passages;
}

export function passagesFor(set: PolicySetName): Passage[] {
  return POLICY_SETS[set].flatMap(splitIntoPassages);
}

// Which set a company gets: by tier, so `npm run embed` needs no list of
// company ids.
export function policySetForTier(tier: string): PolicySetName {
  return tier === "enterprise" ? "wholesale" : "standard";
}

// What each demo SKU is, in words a customer might use. find_products embeds
// these; the SKU and name alone carry too little meaning to search.
export const PRODUCT_DESCRIPTIONS: Record<string, string> = {
  "RICE-5": "Long-grain basmati rice in a 5 kg bag, for biryani, pulao and everyday meals.",
  "ATTA-10": "Stone-ground whole wheat flour in a 10 kg bag, for making roti, chapati and paratha.",
  "DAAL-1": "Split chickpea lentils, 1 kg, for daal, curries and snacks. A protein-rich pantry staple.",
  "OIL-5": "Sunflower cooking oil in a 5 litre bottle, light and good for frying and everyday cooking.",
  "GHEE-1": "Vegetable ghee (banaspati), 1 kg tin, a solid cooking fat for frying and sweets.",
  "TEA-950": "Strong black tea leaves, 950 g pack, for doodh patti and everyday chai.",
  "JUICE-1": "Mango fruit drink in a 1 litre carton. Serve chilled; a sweet drink for kids and guests.",
  "CHILI-200": "Ground red chili powder, 200 g, adds heat and colour to curries.",
  "HALDI-200": "Ground turmeric, 200 g, a yellow spice for curries and daal.",
  "MASALA-50": "Ready spice mix for biryani, 50 g box, so the rice dish tastes right every time.",
  "SOAP-6": "Six bars of laundry soap for washing clothes by hand, removes tough stains.",
  "DISH-500": "Lemon dishwashing liquid, 500 ml, cuts grease on plates, pots and pans.",
};
