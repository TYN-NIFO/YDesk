// Use with: node --import ./tests/qa-mcp-resilience-register.mjs ../mcp-server/index.js
import { register } from 'node:module';
register(new URL('./qa-mcp-resilience-resolve-hook.mjs', import.meta.url));
