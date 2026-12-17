import manifest from "../widgets/dist/manifest.json";
import orderFormHtml from "../widgets/dist/order-form.html";
import ordersTableHtml from "../widgets/dist/orders-table.html";
import salesChartHtml from "../widgets/dist/sales-chart.html";
import taskStatusHtml from "../widgets/dist/task-status.html";

export type WidgetName = keyof typeof manifest;
type Widget = { name: WidgetName; title: string; description: string; uri: string; html: string };

const pages = {
  "order-form": orderFormHtml,
  "orders-table": ordersTableHtml,
  "sales-chart": salesChartHtml,
  "task-status": taskStatusHtml,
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
