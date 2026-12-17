import manifest from "../widgets/dist/manifest.json";
import inventoryKpisHtml from "../widgets/dist/inventory-kpis.html";
import planUsageHtml from "../widgets/dist/plan-usage.html";
import poCardHtml from "../widgets/dist/po-card.html";
import reorderFormHtml from "../widgets/dist/reorder-form.html";
import stockTableHtml from "../widgets/dist/stock-table.html";

// The screens Stockroom Inventory can show in the chat (MCP Apps). The model
// picks one by picking the tool whose answer it is; each description says
// which tool uses it, which helps that choice. URIs carry the build's hash,
// never a company id, so a resource is the same page for everyone and the
// company's data arrives only in the tool result.

export type WidgetName = keyof typeof manifest;
type Widget = { name: WidgetName; title: string; description: string; uri: string; html: string };

const pages = {
  "stock-table": stockTableHtml,
  "reorder-form": reorderFormHtml,
  "po-card": poCardHtml,
  "inventory-kpis": inventoryKpisHtml,
  "plan-usage": planUsageHtml,
};

const descriptions: Record<WidgetName, { title: string; description: string }> = {
  "stock-table": {
    title: "Stock table",
    description: "Products with stock on hand, on order and reorder point, low items flagged and first, sortable and searchable. Used by list_stock.",
  },
  "reorder-form": {
    title: "Reorder form",
    description: "Suggested reorder quantities grouped by supplier; the person edits quantities and adds one supplier's lines to the purchase-order draft, then submits it. Used by suggest_reorders.",
  },
  "po-card": {
    title: "Purchase order",
    description: "One purchase order: supplier, status, lines, total, notes and dates. Used by get_purchase_order, submit_po_draft, decide_purchase_order and record_po_receipt.",
  },
  "inventory-kpis": {
    title: "Inventory dashboard",
    description: "Headline numbers: stock value, low and out-of-stock counts, orders waiting for approval or delivery, open order value, goods received this month, and the lowest items. Used by inventory_overview.",
  },
  "plan-usage": {
    title: "Plan and usage",
    description: "The company's plan, this month's usage against its limit, and a link to the plans page that opens outside the chat. Used by get_my_plan.",
  },
};

export function widget(name: WidgetName): Widget {
  return { name, ...descriptions[name], uri: "ui://stockroom-inventory/" + name + "-" + manifest[name].version + ".html", html: pages[name] };
}

export const widgets = (Object.keys(pages) as WidgetName[]).map(widget);
