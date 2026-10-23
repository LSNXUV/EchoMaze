import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { createServer } from 'node:http';
import { exec } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { DEFAULT_SETTINGS } from '../src/game/settings-contract';

if (existsSync('.env.setup')) process.loadEnvFile('.env.setup');

const SERVER_URL = new URL('https://mcp.appwrite.io');
const PROJECT_ID = '6adb29730030fb25ea16';
const CALLBACK_PORT = 3334;
const CALLBACK_URL = `http://localhost:${CALLBACK_PORT}/callback`;
const STORE_FILE = '.appwrite-mcp-auth.json';

interface Store {
  clientInformation?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  codeVerifier?: string;
}

function readStore(): Store {
  if (!existsSync(STORE_FILE)) return {};
  try { return JSON.parse(readFileSync(STORE_FILE, 'utf8')) as Store; } catch { return {}; }
}

function saveStore(patch: Partial<Store>): void {
  writeFileSync(STORE_FILE, JSON.stringify({ ...readStore(), ...patch }, null, 2), { mode: 0o600 });
}

let callbackPromise: Promise<string> | null = null;

function ensureCallbackServer(): Promise<string> {
  if (callbackPromise) return callbackPromise;
  callbackPromise = new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', CALLBACK_URL);
      if (url.pathname !== '/callback') { response.writeHead(404).end(); return; }
      const code = url.searchParams.get('code');
      const error = url.searchParams.get('error');
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end('<h1>Appwrite MCP 授权完成</h1><p>可以关闭此页面并回到终端。</p>');
      server.close();
      if (code) resolve(code);
      else reject(new Error(error ?? '授权回调缺少 code'));
    });
    server.on('error', reject);
    server.listen(CALLBACK_PORT, 'localhost');
  });
  return callbackPromise;
}

const provider: OAuthClientProvider = {
  get redirectUrl() { return CALLBACK_URL; },
  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: 'Echo Maze Setup',
      redirect_uris: [CALLBACK_URL],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: 'openid profile email project:all organization:all',
    } as OAuthClientMetadata;
  },
  clientInformation() { return readStore().clientInformation; },
  saveClientInformation(info) { saveStore({ clientInformation: info }); },
  tokens() { return readStore().tokens; },
  saveTokens(tokens) { saveStore({ tokens }); },
  saveCodeVerifier(verifier) { saveStore({ codeVerifier: verifier }); },
  codeVerifier() { return readStore().codeVerifier ?? ''; },
  redirectToAuthorization(url) {
    void ensureCallbackServer().catch((error) => console.error('CALLBACK_ERROR', error));
    console.log('AUTH_URL=' + url.toString());
    try { exec(`open '${url.toString()}'`); } catch { /* print and let the user open it */ }
  },
};

async function connect(): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(SERVER_URL, { authProvider: provider });
  const client = new Client({ name: 'echo-maze-setup', version: '1.0.0' });
  try {
    await client.connect(transport);
    return client;
  } catch (error) {
    if (!(error instanceof UnauthorizedError)) throw error;
    const code = await ensureCallbackServer();
    await transport.finishAuth(code);
    const nextTransport = new StreamableHTTPClientTransport(SERVER_URL, { authProvider: provider });
    const nextClient = new Client({ name: 'echo-maze-setup', version: '1.0.0' });
    await nextClient.connect(nextTransport);
    return nextClient;
  }
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  const client = await connect();

  if (command === 'tools' || command === 'login') {
    const tools = await client.listTools();
    console.log(JSON.stringify(tools, null, 2));
    return;
  }
  if (command === 'context') {
    console.log(JSON.stringify(await client.callTool({ name: 'appwrite_get_context', arguments: {} }), null, 2));
    return;
  }
  if (command === 'search') {
    const query = args.join(' ');
    console.log(JSON.stringify(await client.callTool({ name: 'appwrite_search_tools', arguments: { query } }), null, 2));
    return;
  }
  if (command === 'call') {
    const [name, json] = args;
    if (!name) throw new Error('用法: call <toolName> <jsonArgs>');
    console.log(JSON.stringify(await client.callTool({ name, arguments: JSON.parse(json ?? '{}') }), null, 2));
    return;
  }
  if (command === 'seed') {
    const result = await client.callTool({
      name: 'appwrite_call_tool',
      arguments: {
        tool_name: 'tables_db_create_row',
        arguments: {
          database_id: 'echomaze_db',
          table_id: 'game_settings',
          row_id: 'active',
          data: {
            payload: JSON.stringify(DEFAULT_SETTINGS),
            revision: DEFAULT_SETTINGS.revision,
            score_epoch: DEFAULT_SETTINGS.scoreEpoch,
            updated_by: 'setup',
          },
          permissions: ['read("users")', 'update("label:admin")'],
        },
        confirm_write: true,
        project_id: PROJECT_ID,
      },
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'admin') {
    const userId = args[0];
    if (!userId) throw new Error('用法: admin <projectUserId>');
    const result = await client.callTool({
      name: 'appwrite_call_tool',
      arguments: {
        tool_name: 'users_update_labels',
        arguments: { user_id: userId, labels: ['admin'] },
        confirm_write: true,
        project_id: PROJECT_ID,
      },
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'google') {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
    if (!clientId || !clientSecret) throw new Error('请在 .env.setup 中填写 GOOGLE_CLIENT_ID 和 GOOGLE_CLIENT_SECRET');
    const result = await client.callTool({
      name: 'appwrite_call_tool',
      arguments: {
        tool_name: 'project_update_o_auth2_google',
        arguments: { client_id: clientId, client_secret: clientSecret, enabled: true, prompt: ['consent'] },
        confirm_write: true,
        project_id: PROJECT_ID,
      },
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'users') {
    const result = await client.callTool({
      name: 'appwrite_call_tool',
      arguments: { tool_name: 'users_list', arguments: {}, confirm_write: false, project_id: PROJECT_ID },
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'platforms') {
    const result = await client.callTool({
      name: 'appwrite_call_tool',
      arguments: { tool_name: 'project_list_platforms', arguments: {}, confirm_write: false, project_id: PROJECT_ID },
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'platform') {
    const hostname = args[0];
    if (!hostname) throw new Error('用法: platform <hostname>');
    const platformId = ('web-' + hostname.replace(/[^a-z0-9]+/gi, '-')).replace(/^-|-$/g, '').slice(0, 36);
    const result = await client.callTool({
      name: 'appwrite_call_tool',
      arguments: {
        tool_name: 'project_create_web_platform',
        arguments: { platform_id: platformId, name: hostname, hostname },
        confirm_write: true,
        project_id: PROJECT_ID,
      },
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log('用法: tools | context | search <query> | call <toolName> <jsonArgs> | seed | admin <projectUserId> | google | users | platforms | platform <hostname>');
}

main().then(() => {
  setTimeout(() => process.exit(0), 150);
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
