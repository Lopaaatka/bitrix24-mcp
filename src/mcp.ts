import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Request, Response } from "express";
import { config } from "./config.js";
import { listAvailableTools, runTool } from "./tools.js";

export type McpIdentity = {
  memberId: string;
  userId: string;
};

export function createMcpServer(identity: McpIdentity): McpServer {
  const server = new McpServer({
    name: "bitrix24-mcp-gateway",
    version: "1.0.0",
  });

  for (const tool of listAvailableTools(identity.memberId)) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: {
          destructiveHint: Boolean(tool.destructive),
          readOnlyHint: !tool.name.includes("_add") && !tool.name.includes("_update") && !tool.name.includes("_delete") && !tool.name.includes("_send") && !tool.name.includes("_start") && !tool.name.includes("_complete") && !tool.name.includes("timeman_"),
        },
      },
      async (args) => {
        try {
          const result = await runTool(tool.name, (args || {}) as Record<string, unknown>, identity);
          return {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : "Ошибка выполнения инструмента";
          return {
            isError: true,
            content: [{ type: "text", text: message }],
          };
        }
      },
    );
  }

  server.registerTool(
    "portal_capabilities",
    {
      title: "Доступные возможности",
      description: "Какие модули и инструменты доступны текущему подключению с учётом тарифа и настроек портала.",
      inputSchema: {},
    },
    async () => {
      const tools = listAvailableTools(identity.memberId).map((tool) => ({
        name: tool.name,
        module: tool.module,
        plan: tool.plan,
        title: tool.title,
      }));
      return { content: [{ type: "text", text: JSON.stringify({ tools }, null, 2) }] };
    },
  );

  return server;
}

export async function handleMcpRequest(req: Request, res: Response, identity: McpIdentity): Promise<void> {
  const server = createMcpServer(identity);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}

export function unauthorized(res: Response, connectionId?: string): void {
  const metadata = connectionId
    ? `${config.publicUrl}/.well-known/oauth-protected-resource/mcp/${connectionId}`
    : `${config.publicUrl}/.well-known/oauth-protected-resource`;
  res.setHeader(
    "WWW-Authenticate",
    `Bearer realm="mcp", resource_metadata="${metadata}", scope="mcp"`,
  );
  res.status(401).json({ error: "unauthorized", error_description: "Нужен токен доступа MCP" });
}