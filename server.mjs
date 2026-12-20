import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAgent } from './agent/index.js';
import { createDeepSeekModel } from './agent/deepseek.js';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)));
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3000);
const AGENT_BODY_LIMIT = 16 * 1024;
const AGENT_SESSION_TTL_MS = 30 * 60 * 1000;
const AGENT_RATE_LIMIT = Number(process.env.AGENT_RATE_LIMIT || 20);
const AGENT_RATE_WINDOW_MS = 60 * 1000;

const deepSeek = createDeepSeekModel();
const agentModel = deepSeek.configured ? deepSeek : null;
const agentSessions = new Map();
const agentRateBuckets = new Map();

// Explicit allowlist: source files, tests and tooling are never served.
const PUBLIC_FILES = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/styles.css', 'styles.css'],
  ['/safety.html', 'safety.html'],
  ['/account.html', 'account.html'],
  ['/calls.html', 'calls.html'],
  ['/help.html', 'help.html'],
  ['/quiz.html', 'quiz.html'],
  ['/quiz.js', 'quiz.js'],
  ['/pages.js', 'pages.js'],
  ['/app.js', 'app.js'],
  ['/assistant.js', 'assistant.js'],
  ['/knowledge.js', 'knowledge.js'],
  ['/favicon.svg', 'favicon.svg'],
  ['/logo.svg', 'logo.svg'],
  ['/manifest.webmanifest', 'manifest.webmanifest'],
  ['/robots.txt', 'robots.txt'],
]);

const MIME = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.svg', 'image/svg+xml; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
]);

const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "media-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "manifest-src 'self'",
    "worker-src 'none'",
  ].join('; '),
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'microphone=(self), camera=(), geolocation=(), payment=(), usb=()',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-Permitted-Cross-Domain-Policies': 'none',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-store, max-age=0',
  Pragma: 'no-cache',
};

function send(res, status, body, contentType = 'text/plain; charset=utf-8') {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': contentType,
    'Content-Length': payload.length,
  });
  res.end(payload);
}

function sendJson(res, status, payload) {
  send(res, status, JSON.stringify(payload), 'application/json; charset=utf-8');
}

function readJsonBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = (code) => {
      if (settled) {
        return;
      }
      settled = true;
      rejectBody(Object.assign(new Error(code), { code }));
    };

    req.on('data', (chunk) => {
      if (settled) {
        return;
      }
      size += chunk.length;
      if (size > AGENT_BODY_LIMIT) {
        fail('TOO_LARGE');
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) {
        return;
      }
      settled = true;
      if (chunks.length === 0) {
        resolveBody({});
        return;
      }
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        rejectBody(Object.assign(new Error('BAD_JSON'), { code: 'BAD_JSON' }));
      }
    });
    req.on('error', () => fail('READ_ERROR'));
  });
}

function allowAgentRequest(req, now = Date.now()) {
  if (!Number.isFinite(AGENT_RATE_LIMIT) || AGENT_RATE_LIMIT <= 0) {
    return true;
  }
  const key = req.socket.remoteAddress || 'unknown';
  const recent = (agentRateBuckets.get(key) || []).filter(
    (timestamp) => now - timestamp < AGENT_RATE_WINDOW_MS,
  );
  if (recent.length >= AGENT_RATE_LIMIT) {
    agentRateBuckets.set(key, recent);
    return false;
  }
  recent.push(now);
  agentRateBuckets.set(key, recent);
  return true;
}

function pruneAgentSessions(now = Date.now()) {
  for (const [sessionId, entry] of agentSessions) {
    if (now - entry.lastUsed > AGENT_SESSION_TTL_MS) {
      agentSessions.delete(sessionId);
    }
  }
  if (agentSessions.size > 500) {
    const oldest = [...agentSessions.entries()].sort(
      (a, b) => a[1].lastUsed - b[1].lastUsed,
    );
    for (const [sessionId] of oldest.slice(0, agentSessions.size - 500)) {
      agentSessions.delete(sessionId);
    }
  }
}

function pruneAgentRateBuckets(now = Date.now()) {
  for (const [key, timestamps] of agentRateBuckets) {
    const recent = timestamps.filter(
      (timestamp) => now - timestamp < AGENT_RATE_WINDOW_MS,
    );
    if (recent.length > 0) {
      agentRateBuckets.set(key, recent);
    } else {
      agentRateBuckets.delete(key);
    }
  }
}

// Не держим просроченные сессии и IP-адреса в памяти, даже если запросов больше нет.
setInterval(() => {
  const now = Date.now();
  pruneAgentSessions(now);
  pruneAgentRateBuckets(now);
}, 60 * 1000).unref();

function getAgentSession(sessionId) {
  pruneAgentSessions();
  const requested = typeof sessionId === 'string' ? sessionId.slice(0, 100) : '';
  let id = requested && agentSessions.has(requested) ? requested : randomUUID();
  let entry = agentSessions.get(id);
  if (!entry) {
    entry = {
      agent: createAgent({
        model: agentModel,
      }),
      lastUsed: Date.now(),
    };
    agentSessions.set(id, entry);
  } else {
    entry.lastUsed = Date.now();
  }
  return { id, agent: entry.agent };
}

async function handleAgentRequest(req, res, pathname) {
  if (!allowAgentRequest(req)) {
    res.setHeader('Retry-After', '60');
    sendJson(res, 429, {
      status: 'rate_limited',
      reply: 'Слишком много сообщений подряд. Подождите минуту и попробуйте снова.',
    });
    return;
  }

  const contentType = String(req.headers['content-type'] || '');
  if (!contentType.toLowerCase().includes('application/json')) {
    sendJson(res, 415, { status: 'error', reply: 'Нужен JSON.' });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    const status = error?.code === 'TOO_LARGE' ? 413 : 400;
    sendJson(res, status, { status: 'error', reply: 'Некорректный запрос.' });
    return;
  }

  if (pathname === '/api/agent/reset') {
    const sessionId =
      typeof body.sessionId === 'string' ? body.sessionId.slice(0, 100) : '';
    if (sessionId) {
      agentSessions.delete(sessionId);
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  const message = typeof body.message === 'string' ? body.message : '';
  if (!message.trim()) {
    sendJson(res, 400, { status: 'error', reply: 'Напишите вопрос.' });
    return;
  }

  const headerSession = req.headers['x-agent-session'];
  const { id, agent } = getAgentSession(
    typeof headerSession === 'string' ? headerSession : body.sessionId,
  );
  const result = await agent.respond(message);
  sendJson(res, 200, {
    status: result.status,
    reply: result.reply,
    sessionId: id,
    usedSearch: Boolean(result.usedSearch),
  });
}

const server = createServer(async (req, res) => {
  try {
    let pathname;
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      pathname = decodeURIComponent(url.pathname);
    } catch {
      send(res, 400, 'Bad Request');
      return;
    }

    if (pathname === '/api/agent' || pathname === '/api/agent/reset') {
      if (req.method === 'POST') {
        await handleAgentRequest(req, res, pathname);
      } else {
        res.setHeader('Allow', 'POST');
        send(res, 405, 'Method Not Allowed');
      }
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      send(res, 405, 'Method Not Allowed');
      return;
    }

    const fileName = PUBLIC_FILES.get(pathname);
    if (!fileName) {
      send(res, 404, 'Not Found');
      return;
    }

    const filePath = resolve(ROOT, fileName);
    if (!filePath.startsWith(`${ROOT}\\`) && !filePath.startsWith(`${ROOT}/`)) {
      send(res, 403, 'Forbidden');
      return;
    }

    const data = await readFile(filePath);
    const contentType = MIME.get(extname(fileName)) || 'application/octet-stream';
    const headers = {
      ...SECURITY_HEADERS,
      'Content-Type': contentType,
      'Content-Length': data.length,
    };
    // robots.txt is read by crawlers, not rendered, so CSP only breaks auditing.
    if (pathname === '/robots.txt') {
      delete headers['Content-Security-Policy'];
    }
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      send(res, 404, 'Not Found');
      return;
    }
    // Deliberately no request logging: messages and URLs stay private.
    send(res, 500, 'Internal Server Error');
  }
});

server.on('clientError', (_error, socket) => {
  if (socket.writable) {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  }
});

server.listen(PORT, HOST, () => {
  process.stdout.write(`Безопасный вопрос: http://${HOST}:${PORT}\n`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
