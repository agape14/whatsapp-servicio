import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

const MAX_EVENTS = 800;

export function createClientRegistry({ dataDir, ttlMs = 120000 }) {
    const clients = new Map();
    const events = [];
    let persistTimer = null;
    let ready = false;

    async function load() {
        await mkdir(dataDir, { recursive: true });
        try {
            const raw = JSON.parse(await readFile(path.join(dataDir, 'clients.json'), 'utf8'));
            for (const item of raw.clients || []) {
                clients.set(item.id, item);
            }
            events.push(...(raw.events || []).slice(-MAX_EVENTS));
        } catch {
            // Primera ejecución: sin archivo aún.
        }
        ready = true;
        sweep();
    }

    function schedulePersist() {
        if (persistTimer) {
            return;
        }
        persistTimer = setTimeout(async () => {
            persistTimer = null;
            try {
                await writeFile(
                    path.join(dataDir, 'clients.json'),
                    JSON.stringify({
                        clients: [...clients.values()],
                        events: events.slice(-MAX_EVENTS),
                    }, null, 2),
                    'utf8',
                );
            } catch (error) {
                console.error('[clients] No se pudo persistir el registro:', error.message);
            }
        }, 400);
    }

    function pushEvent(type, client, extra = {}) {
        events.push({
            type,
            client_id: client.id,
            name: client.name,
            ip: client.last_ip,
            timestamp: new Date().toISOString(),
            ...extra,
        });
        if (events.length > MAX_EVENTS) {
            events.splice(0, events.length - MAX_EVENTS);
        }
    }

    function isOnline(client, now = Date.now()) {
        if (client.explicit_offline) {
            return false;
        }
        if (!client.last_seen_at) {
            return false;
        }
        return now - Date.parse(client.last_seen_at) <= ttlMs;
    }

    function sweep() {
        const now = Date.now();
        for (const client of clients.values()) {
            if (client.online && !isOnline(client, now)) {
                client.online = false;
                client.disconnected_at = new Date().toISOString();
                pushEvent('disconnected', client, { reason: 'timeout' });
                schedulePersist();
            }
        }
    }

    function identify(req, fallback = {}) {
        const headerId = header(req, 'x-client-id') || fallback.client_id || fallback.id;
        const headerName = header(req, 'x-client-name') || fallback.name || fallback.client_name;
        const ip = clientIp(req);
        const id = sanitizeId(headerId) || `ip-${hashId(ip + '|' + (req.headers['user-agent'] || ''))}`;
        const name = String(headerName || fallback.name || id).slice(0, 80);

        return { id, name, ip, userAgent: String(req.headers['user-agent'] || '').slice(0, 180) };
    }

    function touch(req, extra = {}) {
        const identity = identify(req, extra);
        const nowIso = new Date().toISOString();
        const existing = clients.get(identity.id);
        const wasOnline = existing ? isOnline(existing) : false;

        const client = existing || {
            id: identity.id,
            name: identity.name,
            first_seen_at: nowIso,
            request_count: 0,
            connected_at: nowIso,
        };

        client.name = identity.name || client.name;
        client.last_ip = identity.ip;
        client.user_agent = identity.userAgent;
        client.last_seen_at = nowIso;
        client.last_endpoint = extra.endpoint || `${req.method} ${req.path}`;
        client.request_count = (client.request_count || 0) + 1;
        client.explicit_offline = false;
        client.online = true;
        if (extra.metadata) {
            client.metadata = extra.metadata;
        }

        if (!wasOnline) {
            client.connected_at = nowIso;
            client.disconnected_at = null;
            pushEvent('connected', client, { reason: existing ? 'reconnected' : 'first_seen' });
        }

        clients.set(client.id, client);
        schedulePersist();
        return snapshot(client);
    }

    function register(req, body = {}) {
        return touch(req, {
            client_id: body.client_id || body.id,
            name: body.name,
            endpoint: 'POST /api/v1/clients/register',
            metadata: body.metadata || null,
        });
    }

    function unregister(req, body = {}) {
        const identity = identify(req, body);
        const client = clients.get(identity.id);
        if (!client) {
            return null;
        }

        client.online = false;
        client.explicit_offline = true;
        client.disconnected_at = new Date().toISOString();
        client.last_endpoint = 'POST /api/v1/clients/unregister';
        pushEvent('disconnected', client, { reason: 'unregister' });
        schedulePersist();
        return snapshot(client);
    }

    function list() {
        sweep();
        const items = [...clients.values()].map(snapshot);
        const connected = items.filter((item) => item.online);

        return {
            connected_count: connected.length,
            known_count: items.length,
            ttl_ms: ttlMs,
            connected,
            clients: items.sort((a, b) => Number(b.online) - Number(a.online) || String(b.last_seen_at).localeCompare(String(a.last_seen_at))),
        };
    }

    function logs(limit = 100) {
        sweep();
        return {
            count: events.length,
            events: events.slice(-limit).reverse(),
        };
    }

    function snapshot(client) {
        const online = isOnline(client);
        return {
            id: client.id,
            name: client.name,
            online,
            first_seen_at: client.first_seen_at,
            connected_at: client.connected_at,
            last_seen_at: client.last_seen_at,
            disconnected_at: online ? null : client.disconnected_at,
            last_ip: client.last_ip || null,
            last_endpoint: client.last_endpoint || null,
            request_count: client.request_count || 0,
            user_agent: client.user_agent || null,
            metadata: client.metadata || null,
        };
    }

    const interval = setInterval(sweep, Math.min(ttlMs, 15000));
    if (interval.unref) {
        interval.unref();
    }

    return {
        load,
        touch,
        register,
        unregister,
        list,
        logs,
        isReady: () => ready,
    };
}

export function renderClientsPage({ publicBase, token, payload }) {

    return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="refresh" content="12" />
  <title>Clientes conectados · WhatsApp Gateway</title>
  <style>
    :root { color-scheme: dark; }
    body { margin:0; font-family:"Segoe UI",Inter,system-ui,sans-serif; background:#0b1220; color:#e2e8f0; }
    main { max-width:960px; margin:0 auto; padding:28px 18px 48px; }
    h1 { font-size:1.4rem; margin:0 0 6px; }
    .muted { color:#94a3b8; font-size:14px; }
    .grid { display:grid; gap:12px; grid-template-columns:repeat(auto-fit,minmax(180px,1fr)); margin:18px 0; }
    .stat { background:#0f172a; border:1px solid #1e293b; border-radius:16px; padding:16px; }
    .stat b { display:block; font-size:1.6rem; }
    table { width:100%; border-collapse:collapse; background:#0f172a; border-radius:16px; overflow:hidden; }
    th, td { text-align:left; padding:10px 12px; border-bottom:1px solid #1e293b; font-size:13px; }
    th { color:#94a3b8; font-weight:600; font-size:11px; text-transform:uppercase; letter-spacing:.06em; }
    .on { color:#34d399; font-weight:700; }
    .off { color:#f87171; }
    a { color:#6ee7b7; }
  </style>
</head>
<body>
  <main>
    <p class="muted">wsp.facfast.com · registro de consumidores de la API</p>
    <h1>Servicios conectados</h1>
    <p class="muted">Un cliente aparece como conectado si envió tráfico autenticado en los últimos ${Math.round((payload.ttl_ms || 120000) / 1000)} s. Identifícate con <code>X-Client-Id</code> y <code>X-Client-Name</code>.</p>
    <div class="grid">
      <div class="stat"><span class="muted">Conectados ahora</span><b>${payload.connected_count || 0}</b></div>
      <div class="stat"><span class="muted">Sistemas conocidos</span><b>${payload.known_count || 0}</b></div>
      <div class="stat"><span class="muted">Eventos en bitácora</span><b>${payload.logs?.count || 0}</b></div>
    </div>
    <h2>Quién está en línea</h2>
    <table>
      <thead><tr><th>Estado</th><th>Servicio</th><th>ID</th><th>Último endpoint</th><th>Última vez</th><th>IP</th></tr></thead>
      <tbody>
        ${(payload.clients || []).map((item) => `<tr>
          <td class="${item.online ? 'on' : 'off'}">${item.online ? '● Conectado' : '○ Desconectado'}</td>
          <td>${escapeHtml(item.name)}</td>
          <td>${escapeHtml(item.id)}</td>
          <td>${escapeHtml(item.last_endpoint || '—')}</td>
          <td>${escapeHtml(item.last_seen_at || '—')}</td>
          <td>${escapeHtml(item.last_ip || '—')}</td>
        </tr>`).join('') || '<tr><td colspan="6">Aún no hay consumidores registrados.</td></tr>'}
      </tbody>
    </table>
    <h2 style="margin-top:28px">Bitácora de conexión / desconexión</h2>
    <table>
      <thead><tr><th>Cuando</th><th>Evento</th><th>Servicio</th><th>Motivo</th><th>IP</th></tr></thead>
      <tbody>
        ${((payload.logs && payload.logs.events) || []).map((item) => `<tr>
          <td>${escapeHtml(item.timestamp)}</td>
          <td class="${item.type === 'connected' ? 'on' : 'off'}">${item.type === 'connected' ? 'Conectó' : 'Desconectó'}</td>
          <td>${escapeHtml(item.name || item.client_id)}</td>
          <td>${escapeHtml(item.reason || '—')}</td>
          <td>${escapeHtml(item.ip || '—')}</td>
        </tr>`).join('') || '<tr><td colspan="5">Sin eventos todavía.</td></tr>'}
      </tbody>
    </table>
    <p class="muted" style="margin-top:18px">JSON: <a href="${escapeHtml(publicBase)}/api/v1/clients">/api/v1/clients</a> · <a href="${escapeHtml(publicBase)}/api/v1/clients/logs">/api/v1/clients/logs</a> · Docs: <a href="${escapeHtml(publicBase)}/docs">${escapeHtml(publicBase)}/docs</a></p>
    ${token ? '' : '<p class="muted">Añade ?token=API_SECRET_TOKEN para autorizar esta vista.</p>'}
  </main>
</body>
</html>`;
}

function header(req, name) {
    const value = req.headers[name];
    return value ? String(value).trim() : '';
}

function clientIp(req) {
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    return forwarded || req.ip || req.socket?.remoteAddress || 'unknown';
}

function sanitizeId(value) {
    if (!value) {
        return '';
    }
    return String(value).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-|-$/g, '').slice(0, 64);
}

function hashId(value) {
    return createHash('sha1').update(String(value)).digest('hex').slice(0, 10);
}

function escapeHtml(value) {
    return String(value || '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;');
}
