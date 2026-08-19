import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import swaggerUi from 'swagger-ui-express';
import swaggerJsdoc from 'swagger-jsdoc';
import { extractToken, reqWantsHtml, requireBearer, tokenMatches } from './auth.js';
import { createDispatchQueue } from './queue.js';
import { renderQrPage } from './qr-page.js';
import { runMapsScraperWorker } from './scrape-runner.js';
import { createWhatsAppSession, defaultAuthDir, resolveAuthDir } from './session.js';
import { buildOpenApiSpec } from './swagger.js';
import { createClientRegistry, renderClientsPage } from './clients.js';
import { defaultWebhookHeaders, defaultWebhookUrl, dispatchWebhook } from './webhook.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 3100);
const MIN_DELAY_MS = Number(process.env.MIN_DELAY_MS || 20000);
const MAX_DELAY_MS = Number(process.env.MAX_DELAY_MS || 45000);
const PUBLIC_BASE = (process.env.PUBLIC_BASE_URL || `http://127.0.0.1:${PORT}`).replace(/\/$/, '');
const preferredAuthDir = defaultAuthDir(ROOT_DIR);
const fallbackAuthDir = path.resolve(ROOT_DIR, './sessions');

const app = express();
const sessionDir = await resolveAuthDir(preferredAuthDir, fallbackAuthDir);
const session = createWhatsAppSession(sessionDir);
const clients = createClientRegistry({
    dataDir: path.join(ROOT_DIR, process.env.CLIENTS_DIR || './data'),
    ttlMs: Number(process.env.CLIENT_TTL_MS || 120000),
});
await clients.load();

const queue = createDispatchQueue({
    minDelayMs: MIN_DELAY_MS,
    maxDelayMs: MAX_DELAY_MS,
    send: async (job) => {
        const timestamp = new Date().toISOString();
        const webhookPayload = {
            custom_id: job.custom_id ?? null,
            lead_id: job.lead_id ?? numericId(job.custom_id),
            status: 'sent',
            timestamp,
            error: null,
        };

        try {
            await session.sendText(job.to, job.message);
            console.log(`[send] OK custom_id=${job.custom_id || '-'} to=${job.to}`);
            await notifyResult(job, webhookPayload);
        } catch (error) {
            webhookPayload.status = 'failed';
            webhookPayload.error = error.message;
            await notifyResult(job, webhookPayload).catch((webhookError) => {
                console.error('[webhook] Falló notificación de error:', webhookError.message);
            });
            throw error;
        }
    },
});

const openApiSpec = mergeSpecs(
    buildOpenApiSpec({ serverUrl: PUBLIC_BASE }),
    swaggerJsdoc({
        definition: {
            openapi: '3.0.3',
            info: { title: 'Facfast WhatsApp Gateway', version: '1.0.0' },
        },
        apis: [path.join(__dirname, 'index.js')],
    }),
);

app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(requireBearer);
app.use((req, res, next) => {
    const named = Boolean(req.headers['x-client-id'] || req.headers['x-client-name']);
    if (named && tokenMatches(extractToken(req)) && !req.path.startsWith('/docs')) {
        clients.touch(req);
    }
    return next();
});

app.get('/', (_req, res) => res.redirect('/docs'));
app.use('/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec, {
    customSiteTitle: 'Facfast WhatsApp Gateway',
    swaggerOptions: {
        persistAuthorization: true,
        displayRequestDuration: true,
        docExpansion: 'list',
        tryItOutEnabled: true,
    },
}));
app.get('/docs.json', (_req, res) => res.json(openApiSpec));
app.get('/openapi.json', (_req, res) => res.json(openApiSpec));

/**
 * @openapi
 * /health:
 *   get:
 *     tags: [Sistema]
 *     summary: Healthcheck del proceso
 */
app.get('/health', (_req, res) => {
    const roster = clients.list();
    res.json({
        ok: true,
        service: 'facfast-whatsapp-gateway',
        queue: queue.snapshot(),
        clients: {
            connected: roster.connected_count,
            known: roster.known_count,
        },
    });
});

/**
 * @openapi
 * /status:
 *   get:
 *     tags: [Sesión]
 *     summary: Estado de conexión WhatsApp
 */
app.get('/status', (_req, res) => {
    res.json(session.getStatus());
});

/**
 * @openapi
 * /qr:
 *   get:
 *     tags: [Sesión]
 *     summary: QR HTML o JSON para vincular WhatsApp
 */
app.get('/qr', (req, res) => {
    const token = extractToken(req);
    const payload = session.getQr();

    if (!tokenMatches(token) && reqWantsHtml(req)) {
        return res.type('html').send(renderQrPage({
            ...payload,
            phoneNumber: payload.phone_number,
            token: '',
            publicBase: PUBLIC_BASE,
        }));
    }

    if (!tokenMatches(token)) {
        return res.status(401).json({
            success: false,
            message: 'Token requerido. Usa ?token= o Authorization: Bearer.',
        });
    }

    if (!reqWantsHtml(req) || req.query.format === 'json') {
        return res.json(payload);
    }

    return res.type('html').send(renderQrPage({
        ...payload,
        phoneNumber: payload.phone_number,
        token,
        publicBase: PUBLIC_BASE,
    }));
});

app.get('/session/qr', (req, res) => {
    const token = extractToken(req);
    const suffix = token ? `?token=${encodeURIComponent(token)}` : '';
    return res.redirect(`/qr${suffix}`);
});

app.post('/api/v1/messages/send', handleSendMessage);
app.post('/send', handleSendMessage);

app.post('/api/v1/session/logout', handleLogout);
app.post('/logout', handleLogout);

app.get('/api/v1/clients', (_req, res) => {
    res.json(clients.list());
});

app.get('/api/v1/clients/logs', (req, res) => {
    const limit = Math.min(Number(req.query.limit || 100), 500);
    res.json(clients.logs(limit));
});

app.post('/api/v1/clients/register', (req, res) => {
    const client = clients.register(req, req.body || {});
    return res.status(201).json({ success: true, client });
});

app.post('/api/v1/clients/unregister', (req, res) => {
    const client = clients.unregister(req, req.body || {});
    if (!client) {
        return res.status(404).json({ success: false, message: 'Cliente no encontrado. Envía X-Client-Id o client_id.' });
    }
    return res.json({ success: true, client });
});

app.get('/clients', (req, res) => {
    const token = extractToken(req);
    const roster = clients.list();
    const payload = { ...roster, logs: clients.logs(80), ttl_ms: roster.ttl_ms };

    if (!tokenMatches(token) && reqWantsHtml(req)) {
        return res.type('html').send(renderClientsPage({ publicBase: PUBLIC_BASE, token: '', payload }));
    }

    if (!tokenMatches(token)) {
        return res.status(401).json({ success: false, message: 'Token requerido.' });
    }

    if (!reqWantsHtml(req) || req.query.format === 'json') {
        return res.json(payload);
    }

    return res.type('html').send(renderClientsPage({
        publicBase: PUBLIC_BASE,
        token,
        payload,
    }));
});

app.post('/api/scraper/maps', handleMapsScraper);
app.post('/scraper/maps', handleMapsScraper);

session.start().catch((error) => {
    console.error('[whatsapp] No se pudo iniciar la sesión:', error);
});

app.listen(PORT, () => {
    console.log(`Facfast WhatsApp Gateway en ${PUBLIC_BASE}`);
    console.log(`Docs: ${PUBLIC_BASE}/docs`);
    console.log(`QR:   ${PUBLIC_BASE}/qr?token=***`);
    console.log(`Clientes: ${PUBLIC_BASE}/clients?token=***`);
    console.log(`[whatsapp] Auth dir: ${sessionDir}`);
});

function handleSendMessage(req, res) {
    const body = req.body || {};
    const to = body.to;
    const message = body.message;
    const customId = body.custom_id != null
        ? String(body.custom_id)
        : (body.lead_id != null ? String(body.lead_id) : null);
    const leadId = body.lead_id != null ? Number(body.lead_id) : numericId(customId);
    const webhookUrl = body.webhook_url || defaultWebhookUrl();

    if (!to || !message) {
        return res.status(422).json({
            success: false,
            message: 'Campos requeridos: to, message. Opcionales: custom_id, webhook_url.',
        });
    }

    if (!session.getStatus().connected) {
        return res.status(409).json({
            success: false,
            message: 'WhatsApp no está vinculado. Escanea el QR en /qr e inténtalo de nuevo.',
        });
    }

    const result = queue.enqueue({
        to: String(to),
        message: String(message),
        custom_id: customId,
        lead_id: leadId,
        webhook_url: webhookUrl || null,
    });

    return res.status(202).json(result);
}

async function handleLogout(_req, res) {
    await session.logout();
    return res.json({
        success: true,
        connected: false,
        status: 'disconnected',
        phone_number: null,
    });
}

async function handleMapsScraper(req, res) {
    const { query, limit, lat, lng, radius } = req.body || {};

    if (!query && (lat === undefined || lng === undefined)) {
        return res.status(422).json({
            message: 'Envía query (ej. "Bodegas cerca de Comas, Lima") o lat/lng.',
            places: [],
        });
    }

    console.log(`[scraper] Inicio query="${query || 'negocios'}" limit=${limit || 20} lat=${lat} lng=${lng}`);

    try {
        const places = await runMapsScraperWorker({
            query: query || 'negocios',
            limit: Number(limit || 20),
            lat: lat !== undefined ? Number(lat) : undefined,
            lng: lng !== undefined ? Number(lng) : undefined,
            radius: Number(radius || 1000),
        });

        console.log(`[scraper] OK count=${places.length} query="${query || 'negocios'}"`);

        return res.json({
            source: 'google_maps_scraper',
            count: places.length,
            places,
        });
    } catch (error) {
        console.error('[scraper] Error:', error.message);
        return res.status(503).json({
            message: error.message,
            places: [],
        });
    }
}

async function notifyResult(job, payload) {
    const url = job.webhook_url || defaultWebhookUrl();
    if (!url) {
        return;
    }

    const isDefault = url === defaultWebhookUrl();
    await dispatchWebhook(url, payload, isDefault ? defaultWebhookHeaders() : {});
}

function numericId(value) {
    if (value == null) {
        return null;
    }

    const match = String(value).match(/(\d+)$/);
    return match ? Number(match[1]) : null;
}

function mergeSpecs(base, extra) {
    return {
        ...base,
        ...extra,
        info: { ...extra.info, ...base.info },
        paths: { ...(extra.paths || {}), ...(base.paths || {}) },
        components: {
            ...(extra.components || {}),
            ...(base.components || {}),
            schemas: {
                ...(extra.components?.schemas || {}),
                ...(base.components?.schemas || {}),
            },
            securitySchemes: {
                ...(extra.components?.securitySchemes || {}),
                ...(base.components?.securitySchemes || {}),
            },
        },
        tags: base.tags || extra.tags,
    };
}
