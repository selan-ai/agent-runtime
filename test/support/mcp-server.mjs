#!/usr/bin/env node
// A stdio MCP server with one tool, so a session has a real server to report on and reconnect.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'

const server = new McpServer({ name: 'fixture', version: '1.0.0' })
server.registerTool('ping', { description: 'Answers pong.' }, async () => ({ content: [{ type: 'text', text: 'pong' }] }))
// A server that takes longer to start than an agent waits by default, as a cold `npx -y` does.
await new Promise(resolve => setTimeout(resolve, Number(process.env.FIXTURE_START_MS ?? '0')))
await server.connect(new StdioServerTransport())
