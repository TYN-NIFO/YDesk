// Test-only module hook (qa10-mcp-resilience). mcp-server/ ships without
// node_modules in this checkout, so its bare imports (zod, dotenv, the MCP SDK)
// are resolved from backend/node_modules instead.
const backendEntry = new URL('../server.js', import.meta.url).href;

export async function resolve(specifier, context, nextResolve) {
  const fromMcpServer = context.parentURL && /\/mcp-server\//.test(context.parentURL);
  const bare = !/^(\.|\/|file:|node:|data:)/.test(specifier);
  if (fromMcpServer && bare) return nextResolve(specifier, { ...context, parentURL: backendEntry });
  return nextResolve(specifier, context);
}
