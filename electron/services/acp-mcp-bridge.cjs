'use strict';
/**
 * ACP HTTP MCP 桥接服务：
 * 在 127.0.0.1 随机可用端口启动轻量 HTTP MCP Server（一次性 Bearer Token 鉴权），
 * 实现 MCP JSON-RPC 2.0 (initialize / notifications/initialized / tools/list / tools/call)，
 * 将造物创作工具清单与执行器直接暴露给支持 HTTP MCP 的 ACP 客户端（如 opencode acp）。
 */
const http = require('http');
const crypto = require('crypto');

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-03-26', '2024-11-05'];

function toMcpToolDefinition(tool) {
  return {
    name: String(tool.name || ''),
    description: String(tool.description || ''),
    inputSchema: tool.parameters && typeof tool.parameters === 'object'
      ? tool.parameters
      : { type: 'object', properties: {} },
  };
}

function formatToolResultPayload(result) {
  if (typeof result === 'string') {
    return {
      content: [{ type: 'text', text: result }],
      isError: false,
    };
  }
  const isErr = Boolean(result && typeof result === 'object' && result.ok === false && result.error);
  let text;
  try {
    text = JSON.stringify(result === undefined ? { ok: true } : result);
  } catch {
    text = String(result);
  }
  return {
    content: [{ type: 'text', text }],
    isError: isErr,
  };
}

function createAcpMcpBridge({
  name = 'zaowu-tools',
  tools = [],
  executeTool = null,
  onToolActivity = null,
} = {}) {
  const token = crypto.randomBytes(24).toString('hex');
  const sessionId = `zwmcp_${crypto.randomBytes(12).toString('hex')}`;
  const toolList = Array.isArray(tools) ? tools.map(toMcpToolDefinition).filter((t) => t.name) : [];
  const sseClients = new Set();

  let server = null;
  let boundPort = 0;

  async function handleJsonRpcMessage(rpc) {
    if (!rpc || typeof rpc !== 'object') {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid JSON-RPC request' },
      };
    }

    const id = rpc.id !== undefined ? rpc.id : null;
    const method = String(rpc.method || '');
    const params = rpc.params && typeof rpc.params === 'object' ? rpc.params : {};

    // 通知类消息无需响应体
    if (method === 'notifications/initialized' || method === 'notifications/cancelled' || id === null && method.startsWith('notifications/')) {
      return null;
    }

    if (method === 'initialize') {
      const requestedVer = String(params.protocolVersion || '');
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVer)
        ? requestedVer
        : SUPPORTED_PROTOCOL_VERSIONS[0];
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: 'zaowu-mcp-bridge',
            version: '1.0.0',
          },
        },
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: toolList,
        },
      };
    }

    if (method === 'tools/call') {
      const toolName = String(params.name || '').trim();
      const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
      if (!toolName) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'Missing tool name' },
        };
      }
      if (typeof executeTool !== 'function') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'MCP bridge executeTool handler is not configured' }) }],
            isError: true,
          },
        };
      }
      onToolActivity?.({ phase: 'start', name: toolName, args });
      try {
        const execResult = await executeTool(toolName, args);
        onToolActivity?.({ phase: 'done', name: toolName, args, result: execResult });
        return {
          jsonrpc: '2.0',
          id,
          result: formatToolResultPayload(execResult),
        };
      } catch (err) {
        const errMsg = err?.message || String(err || '工具执行失败');
        onToolActivity?.({ phase: 'error', name: toolName, args, error: errMsg });
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify({ ok: false, error: errMsg }) }],
            isError: true,
          },
        };
      }
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }

  function readRequestBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total > 8 * 1024 * 1024) {
          reject(new Error('Request body too large'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  async function start() {
    if (server && boundPort) {
      return getServerSpec();
    }
    server = http.createServer(async (req, res) => {
      const authHeader = String(req.headers.authorization || '');
      if (authHeader !== `Bearer ${token}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }

      const urlPath = String(req.url || '/').split('?')[0];
      if (urlPath !== '/mcp' && urlPath !== '/') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not Found' }));
        return;
      }

      if (req.method === 'GET') {
        const accept = String(req.headers.accept || '');
        if (accept.includes('text/event-stream')) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'Mcp-Session-Id': sessionId,
          });
          res.write(': zaowu-mcp-bridge connected\n\n');
          sseClients.add(res);
          const pingTimer = setInterval(() => {
            if (!res.writableEnded) {
              try { res.write(': ping\n\n'); } catch {}
            }
          }, 15000);
          req.on('close', () => {
            clearInterval(pingTimer);
            sseClients.delete(res);
          });
          return;
        }
        res.writeHead(405, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Method Not Allowed' }));
        return;
      }

      if (req.method === 'DELETE') {
        res.writeHead(204);
        res.end();
        return;
      }

      if (req.method !== 'POST') {
        res.writeHead(405, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Method Not Allowed' }));
        return;
      }

      let rawBody = '';
      try {
        rawBody = await readRequestBody(req);
      } catch (err) {
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
        return;
      }

      let parsed;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
        return;
      }

      if (Array.isArray(parsed)) {
        const replies = [];
        for (const item of parsed) {
          const r = await handleJsonRpcMessage(item);
          if (r) replies.push(r);
        }
        if (replies.length === 0) {
          res.writeHead(202, { 'Mcp-Session-Id': sessionId });
          res.end();
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Mcp-Session-Id': sessionId,
        });
        res.end(JSON.stringify(replies));
        return;
      }

      const reply = await handleJsonRpcMessage(parsed);
      if (!reply) {
        res.writeHead(202, { 'Mcp-Session-Id': sessionId });
        res.end();
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Mcp-Session-Id': sessionId,
      });
      res.end(JSON.stringify(reply));
    });

    server.requestTimeout = 0;
    server.headersTimeout = 0;
    server.keepAliveTimeout = 65000;

    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        boundPort = server.address().port;
        resolve();
      });
    });

    return getServerSpec();
  }

  function getServerSpec() {
    if (!boundPort) return null;
    return {
      name,
      type: 'http',
      url: `http://127.0.0.1:${boundPort}/mcp`,
      headers: [
        { name: 'Authorization', value: `Bearer ${token}` },
      ],
    };
  }

  async function stop() {
    for (const res of sseClients) {
      try { res.end(); } catch {}
    }
    sseClients.clear();
    if (!server) return;
    const closing = server;
    server = null;
    boundPort = 0;
    await new Promise((resolve) => {
      try {
        closing.close(() => resolve());
        closing.closeAllConnections?.();
      } catch {
        resolve();
      }
    });
  }

  return {
    token,
    sessionId,
    get port() { return boundPort; },
    start,
    stop,
    getServerSpec,
  };
}

module.exports = {
  createAcpMcpBridge,
  toMcpToolDefinition,
  formatToolResultPayload,
};
