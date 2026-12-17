import manifest from "../widgets/dist/manifest.json";
import orderFormHtml from "../widgets/dist/order-form.html";
import ordersTableHtml from "../widgets/dist/orders-table.html";
import salesChartHtml from "../widgets/dist/sales-chart.html";
import taskStatusHtml from "../widgets/dist/task-status.html";
import kpiCardsHtml from "../widgets/dist/kpi-cards.html";
import salesDashboardHtml from "../widgets/dist/sales-dashboard.html";

export type WidgetName = keyof typeof manifest;
type Widget = { name: WidgetName; title: string; description: string; uri: string; html: string };

const pages = {
  "order-form": orderFormHtml,
  "orders-table": ordersTableHtml,
  "sales-chart": salesChartHtml,
  "task-status": taskStatusHtml,
  // Step 19: the dashboard widgets, built from widgets/shared/ui.tsx.
  "kpi-cards": kpiCardsHtml,
  "sales-dashboard": salesDashboardHtml,
};
const descriptions: Record<WidgetName, { title: string; description: string }> = {
  "orders-table": {
    title: "Orders table",
    description: "A sortable, paginated view of this company's orders. Used by list_orders.",
  },
  "sales-chart": {
    title: "Sales chart",
    description: "Revenue totals and a chart grouped by month, product, or customer. Used by get_sales_summary.",
  },
  "order-form": {
    title: "Order form",
    description: "A customer and product form. The person can review it and submit through create_order.",
  },
  "task-status": {
    title: "Report task status",
    description: "The progress of a sales report run, then the finished report. Used by generate_sales_report and get_report_status.",
  },
  "kpi-cards": {
    title: "Sales headline numbers",
    description: "Four KPI cards for one period (revenue, orders, customers, average order), each with its change on the period before. Used by get_sales_kpis.",
  },
  "sales-dashboard": {
    title: "Sales review",
    description: "A one-screen review of a period: KPI cards, revenue by month, top products and top customers. Used by review_sales_period.",
  },
};

export function widget(name: WidgetName): Widget {
  return {
    name,
    ...descriptions[name],
    uri: "ui://stockroom/" + name + "-" + manifest[name].version + ".html",
    html: pages[name],
  };
}

export const widgets = (Object.keys(pages) as WidgetName[]).map(widget);
