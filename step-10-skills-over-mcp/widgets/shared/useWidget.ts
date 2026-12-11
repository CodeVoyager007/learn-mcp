import { useState } from "react";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import type { App } from "@modelcontextprotocol/ext-apps";

export type ToolResult = {
  structuredContent?: Record<string, any>;
  content?: Array<{ type: string; text?: string }>;
  isError?: boolean;
};

export function useWidget(name: string) {
  const [input, setInput] = useState<Record<string, unknown>>({});
  const [result, setResult] = useState<ToolResult | null>(null);
  const state = useApp({
    appInfo: { name: "learn-mcp-" + name, version: "1.0.0" },
    capabilities: {},
    onAppCreated: (app: App) => {
      app.ontoolinput = (message) => setInput(message.arguments ?? {});
      app.ontoolresult = (message) => setResult(message as ToolResult);
    },
  });
  useHostStyles(state.app, state.app?.getHostContext());
  return { ...state, input, result };
}

export function resultText(result: ToolResult | null): string {
  return result?.content?.map((item) => item.text ?? "").filter(Boolean).join("\n") || "The server returned no details.";
}
