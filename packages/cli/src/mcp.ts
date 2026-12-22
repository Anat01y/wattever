import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { HubClient } from './hub';
import { INSTRUCTIONS, TOOLS } from './tools';

/** Serves the tools over standard input and output, which is how agents start local tools. */
export async function serveMcp(client: HubClient, version: string): Promise<void> {
  const server = new McpServer({ name: 'wattever', title: 'WattEver bench power supply', version }, { instructions: INSTRUCTIONS });
  for (const [name, { description, input, readOnly = false }] of Object.entries(TOOLS)) {
    server.registerTool(name, {
      description, inputSchema: input.shape,
      annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly && name !== 'release', openWorldHint: false },
    }, async (args: unknown) => {
      try {
        return { content: [{ type: 'text' as const, text: JSON.stringify(await client.call(name, args)) }] };
      } catch (error) {
        return { isError: true, content: [{ type: 'text' as const, text: (error as Error).message }] };
      }
    });
  }
  await server.connect(new StdioServerTransport());
}
