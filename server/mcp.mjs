#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { resolve, sep } from 'node:path';
import { realpath } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { DrevantaClient } from './client.mjs';
import { createZip, projectEntries } from './archive.mjs';

export function tools() {
  const tool = (name, description, properties = {}, required = Object.keys(properties)) => ({ name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } });
  const string = { type: 'string' };
  return [tool('list_projects', 'List projects permitted by this Drevanta credential.'), tool('list_applications', 'List permitted applications.'), tool('create_application', 'Create an application draft in an authorized project.', { projectId: string, name: string }), tool('upload_source', 'Snapshot and upload source from the configured local agent root. Secret files and symlinks are excluded or rejected.', { applicationId: string, path: string }), tool('deploy_application', 'Queue a deployment of an exact source snapshot. Return its operation ID; observe it before claiming success.', { applicationId: string, sourceId: string, expectedRevision: { type: 'integer' } }, ['applicationId', 'expectedRevision']), tool('read_operation', 'Read the observed state and redacted logs of an authorized operation.', { operationId: string }), tool('read_application_logs', 'Read redacted operation logs for an application.', { applicationId: string }), tool('create_database', 'Provision a private managed MySQL or PostgreSQL database.', { projectId: string, database: string, engine: { enum: ['mysql', 'postgres'] } }), tool('create_private_storage', 'Create private storage for photographs or documents.', { projectId: string, name: string, purpose: { enum: ['photos', 'documents', 'general'] } }), tool('bind_resource', 'Connect an application to a database or private storage in the same project. Credentials remain on the server.', { applicationId: string, resourceId: string, kind: { enum: ['database', 'bucket'] }, variable: string }, ['applicationId', 'resourceId', 'kind'])];
}
export async function callTool(client, name, args, root) {
  const definition = tools().find(tool => tool.name === name); if (!definition) throw Error('Unknown tool.');
  if (!args || Array.isArray(args) || typeof args !== 'object' || Object.keys(args).some(key => !Object.hasOwn(definition.inputSchema.properties, key)) || definition.inputSchema.required.some(key => args[key] === undefined)) throw Error('Invalid tool arguments.');
  for (const [key, value] of Object.entries(args)) { const schema = definition.inputSchema.properties[key]; if (schema.type === 'string' && typeof value !== 'string' || schema.type === 'integer' && !Number.isInteger(value) || schema.enum && !schema.enum.includes(value)) throw Error('Invalid tool argument: ' + key); }
  if (name === 'list_projects') return client.request('GET', '/projects');
  if (name === 'list_applications') return client.request('GET', '/applications');
  if (name === 'create_application') return client.request('POST', '/applications', args);
  if (name === 'read_operation') return client.request('GET', `/operations/${args.operationId}`);
  if (name === 'read_application_logs') return client.request('GET', `/applications/${args.applicationId}/logs`);
  if (name === 'create_private_storage') return client.request('POST', '/storage', args);
  if (name === 'create_database') return client.request('POST', '/databases', args, { headers: { 'Idempotency-Key': `mcp:${randomUUID()}` } });
  if (name === 'bind_resource') { const { applicationId, ...input } = args; return client.request('POST', `/applications/${applicationId}/bindings`, input); }
  if (name === 'deploy_application') { const { applicationId, ...input } = args; return client.request('POST', `/applications/${applicationId}/deployments`, input, { headers: { 'Idempotency-Key': `mcp:${randomUUID()}` } }); }
  if (name === 'upload_source') { const folder = await realpath(resolve(root, args.path)); if (folder !== root && !folder.startsWith(root + sep)) throw Error('Source path is outside DREVANTA_AGENT_ROOT.'); return client.request('POST', `/applications/${args.applicationId}/sources`, createZip(await projectEntries(folder))); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.env.DREVANTA_URL || !process.env.DREVANTA_TOKEN) { console.error('Set DREVANTA_URL, DREVANTA_TOKEN and optionally DREVANTA_AGENT_ROOT.'); process.exit(1); }
  const client = new DrevantaClient({ url: process.env.DREVANTA_URL, token: process.env.DREVANTA_TOKEN }), root = await realpath(process.env.DREVANTA_AGENT_ROOT || process.cwd());
  const reader = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of reader) {
    if (line.length > 1024 * 1024) continue;
    let request;
    try {
      request = JSON.parse(line); if (request.id === undefined) continue;
      let value;
      if (request.method === 'initialize') value = { protocolVersion: ['2024-11-05', '2025-03-26', '2025-06-18'].includes(request.params?.protocolVersion) ? request.params.protocolVersion : '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'drevanta', version: '0.2.0' } };
      else if (request.method === 'ping') value = {};
      else if (request.method === 'tools/list') value = { tools: tools() };
      else if (request.method === 'tools/call') { try { const outcome = await callTool(client, request.params.name, request.params.arguments || {}, root); value = { content: [{ type: 'text', text: JSON.stringify(outcome) }] }; } catch (error) { value = { isError: true, content: [{ type: 'text', text: error.message }] }; } }
      else throw Error('Unsupported MCP method.');
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: value }) + '\n');
    } catch (error) { if (request?.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32600, message: error.message } }) + '\n'); }
  }
}
