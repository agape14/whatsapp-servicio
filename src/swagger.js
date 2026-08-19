export function buildOpenApiSpec({ serverUrl }) {
    return {
        openapi: '3.0.3',
        info: {
            title: 'Facfast WhatsApp Gateway',
            version: '1.0.0',
            summary: 'API agnóstica multi-sistema para WhatsApp personal (Baileys)',
            description: [
                'Microservicio standalone para enviar WhatsApp desde **cualquier lenguaje** (PHP, Node, Python, Go, C#, etc.).',
                '',
                '## Arranque rápido',
                '1. Configura `API_SECRET_TOKEN` en el `.env` del servicio.',
                '2. Abre `/qr?token=TU_TOKEN` y escanea el QR con WhatsApp → Dispositivos vinculados.',
                '3. Cuando `GET /status` devuelva `"connected": true`, ya puedes enviar mensajes.',
                '4. Usa `Authorization: Bearer <API_SECRET_TOKEN>` en todas las rutas privadas.',
                '',
                '## Anti-ban',
                'Los envíos se encolan en memoria (FIFO). El despachador procesa **1 mensaje cada 20–45 segundos** (delay aleatorio). La API responde enseguida con `queue_position`.',
                '',
                '## Webhooks',
                'Si envías `webhook_url` en el body, al completar el despacho el gateway hace `POST` a esa URL con `{ custom_id, status, timestamp, error }`.',
                '',
                '## Identificar tu sistema',
                'Envía siempre estos headers para aparecer en `/clients` y `/api/v1/clients`:',
                '',
                '```http',
                'Authorization: Bearer TU_TOKEN',
                'X-Client-Id: radarb2b',
                'X-Client-Name: RadarB2B',
                '```',
                '',
                integrationGuide(serverUrl),
            ].join('\n'),
            contact: {
                name: 'Facfast / RadarB2B',
                url: serverUrl,
            },
        },
        servers: [
            { url: 'https://wsp.facfast.com', description: 'Producción' },
            { url: 'http://127.0.0.1:3100', description: 'Desarrollo local' },
        ],
        tags: [
            { name: 'Sesión', description: 'Estado, QR y cierre de la cuenta WhatsApp personal' },
            { name: 'Mensajes', description: 'Cola de envío con protección anti-ban' },
            { name: 'Clientes', description: 'Registro de sistemas consumidores y bitácora de conexión/desconexión' },
            { name: 'Sistema', description: 'Salud del proceso y documentación' },
        ],
        components: {
            securitySchemes: {
                bearerAuth: {
                    type: 'http',
                    scheme: 'bearer',
                    bearerFormat: 'API_SECRET_TOKEN',
                    description: 'Token definido en `API_SECRET_TOKEN` del microservicio.',
                },
            },
            schemas: {
                StatusResponse: {
                    type: 'object',
                    properties: {
                        connected: { type: 'boolean', example: true },
                        phone_number: { type: 'string', nullable: true, example: '51981525451' },
                        status: {
                            type: 'string',
                            enum: ['connected', 'qr_ready', 'connecting', 'disconnected'],
                            example: 'connected',
                        },
                        qr_required: { type: 'boolean', example: false },
                    },
                },
                SendMessageRequest: {
                    type: 'object',
                    required: ['to', 'message'],
                    properties: {
                        to: {
                            type: 'string',
                            example: '51910556473',
                            description: 'Número destino en dígitos internacionales, sin + ni espacios.',
                        },
                        message: {
                            type: 'string',
                            example: 'Hola {{name}}, te contacto desde Facfast.',
                        },
                        custom_id: {
                            type: 'string',
                            example: 'radarb2b-102',
                            description: 'ID de correlación de tu sistema. Se reenvía en el webhook.',
                        },
                        lead_id: {
                            type: 'integer',
                            example: 102,
                            description: 'Alias de custom_id (compatibilidad RadarB2B).',
                        },
                        webhook_url: {
                            type: 'string',
                            format: 'uri',
                            example: 'https://miapp.com/api/webhooks/whatsapp',
                            description: 'Opcional. POST de resultado cuando el mensaje sale de la cola.',
                        },
                    },
                },
                QueueResponse: {
                    type: 'object',
                    properties: {
                        success: { type: 'boolean', example: true },
                        queue_position: { type: 'integer', example: 1 },
                        custom_id: { type: 'string', example: 'radarb2b-102' },
                        message: { type: 'string', example: 'Queued' },
                    },
                },
                WebhookPayload: {
                    type: 'object',
                    properties: {
                        custom_id: { type: 'string', example: 'radarb2b-102' },
                        lead_id: { type: 'integer', nullable: true, example: 102 },
                        status: { type: 'string', enum: ['sent', 'failed'], example: 'sent' },
                        timestamp: { type: 'string', format: 'date-time' },
                        error: { type: 'string', nullable: true, example: null },
                    },
                },
                ErrorResponse: {
                    type: 'object',
                    properties: {
                        success: { type: 'boolean', example: false },
                        message: { type: 'string' },
                    },
                },
            },
        },
        security: [{ bearerAuth: [] }],
        paths: {
            '/health': {
                get: {
                    tags: ['Sistema'],
                    summary: 'Healthcheck',
                    security: [],
                    responses: {
                        200: {
                            description: 'Proceso vivo',
                            content: {
                                'application/json': {
                                    example: { ok: true, service: 'facfast-whatsapp-gateway' },
                                },
                            },
                        },
                    },
                },
            },
            '/status': {
                get: {
                    tags: ['Sesión'],
                    summary: 'Estado de la sesión WhatsApp',
                    description: 'Úsalo para saber si ya puedes enviar. Si `qr_required` es true, abre `/qr`.',
                    responses: {
                        200: {
                            description: 'Estado actual',
                            content: {
                                'application/json': {
                                    schema: { $ref: '#/components/schemas/StatusResponse' },
                                },
                            },
                        },
                        401: { description: 'Token inválido' },
                    },
                },
            },
            '/qr': {
                get: {
                    tags: ['Sesión'],
                    summary: 'Pantalla QR para vincular WhatsApp',
                    description: [
                        'Sirve una UI HTML responsive. Autenticación:',
                        '- Query: `/qr?token=API_SECRET_TOKEN` (ideal para abrir en el celular)',
                        '- Header: `Authorization: Bearer …` con `Accept: application/json` para obtener el PNG en base64',
                    ].join('\n'),
                    security: [],
                    parameters: [
                        {
                            name: 'token',
                            in: 'query',
                            required: false,
                            schema: { type: 'string' },
                            description: 'API_SECRET_TOKEN. Necesario si no envías Bearer.',
                        },
                        {
                            name: 'format',
                            in: 'query',
                            schema: { type: 'string', enum: ['html', 'json'] },
                        },
                    ],
                    responses: {
                        200: {
                            description: 'HTML del QR o JSON con `qrDataUrl`',
                        },
                        401: { description: 'Token ausente o inválido' },
                    },
                },
            },
            '/api/v1/messages/send': {
                post: {
                    tags: ['Mensajes'],
                    summary: 'Encolar un mensaje de WhatsApp',
                    description: 'Responde de inmediato. El envío real ocurre en la cola anti-ban.',
                    requestBody: {
                        required: true,
                        content: {
                            'application/json': {
                                schema: { $ref: '#/components/schemas/SendMessageRequest' },
                            },
                        },
                    },
                    responses: {
                        202: {
                            description: 'Encolado',
                            content: {
                                'application/json': {
                                    schema: { $ref: '#/components/schemas/QueueResponse' },
                                },
                            },
                        },
                        409: {
                            description: 'Sesión no vinculada. Hay que escanear el QR.',
                        },
                        422: { description: 'Payload inválido' },
                    },
                },
            },
            '/api/v1/session/logout': {
                post: {
                    tags: ['Sesión'],
                    summary: 'Cerrar sesión y borrar credenciales',
                    description: 'Elimina `auth_info_baileys` y fuerza un QR nuevo.',
                    responses: {
                        200: {
                            description: 'Sesión destruida',
                            content: {
                                'application/json': {
                                    example: { success: true, connected: false, status: 'disconnected' },
                                },
                            },
                        },
                    },
                },
            },
            '/api/v1/clients': {
                get: {
                    tags: ['Clientes'],
                    summary: 'Listar sistemas conectados a la API',
                    description: 'Un consumidor cuenta como conectado si envió `X-Client-Id` en los últimos 120 s. RadarB2B y cualquier otro backend deben mandar ese header.',
                    responses: {
                        200: {
                            description: 'Roster de clientes',
                            content: {
                                'application/json': {
                                    example: {
                                        connected_count: 1,
                                        known_count: 2,
                                        connected: [{ id: 'radarb2b', name: 'RadarB2B', online: true }],
                                    },
                                },
                            },
                        },
                    },
                },
            },
            '/api/v1/clients/logs': {
                get: {
                    tags: ['Clientes'],
                    summary: 'Bitácora de conexión y desconexión',
                    parameters: [
                        { name: 'limit', in: 'query', schema: { type: 'integer', default: 100 } },
                    ],
                    responses: {
                        200: {
                            description: 'Eventos recientes, más nuevo primero',
                        },
                    },
                },
            },
            '/api/v1/clients/register': {
                post: {
                    tags: ['Clientes'],
                    summary: 'Registrar / heartbeat de un sistema consumidor',
                    requestBody: {
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    properties: {
                                        client_id: { type: 'string', example: 'radarb2b' },
                                        name: { type: 'string', example: 'RadarB2B' },
                                        metadata: { type: 'object', example: { env: 'production' } },
                                    },
                                },
                            },
                        },
                    },
                    responses: { 201: { description: 'Registrado y marcado online' } },
                },
            },
            '/api/v1/clients/unregister': {
                post: {
                    tags: ['Clientes'],
                    summary: 'Marcar un sistema como desconectado',
                    requestBody: {
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    properties: {
                                        client_id: { type: 'string', example: 'radarb2b' },
                                    },
                                },
                            },
                        },
                    },
                    responses: { 200: { description: 'Desconectado' } },
                },
            },
            '/clients': {
                get: {
                    tags: ['Clientes'],
                    summary: 'Dashboard HTML del roster',
                    security: [],
                    parameters: [
                        { name: 'token', in: 'query', schema: { type: 'string' } },
                    ],
                    responses: { 200: { description: 'UI con recarga automática' } },
                },
            },
        },
    };
}

function integrationGuide(serverUrl) {
    const base = serverUrl || 'https://wsp.facfast.com';
    return [
        '## Ejemplos de integración',
        '',
        '### cURL',
        '```bash',
        `curl -X POST ${base}/api/v1/messages/send \\`,
        '  -H "Authorization: Bearer TU_TOKEN" \\',
        '  -H "Content-Type: application/json" \\',
        '  -d \'{"to":"51910556473","message":"Hola desde Facfast","custom_id":"pedido-88","webhook_url":"https://miapp.com/hooks/wa"}\'',
        '```',
        '',
        '### PHP (Laravel + Guzzle / Http)',
        '```php',
        "Http::withToken(env('WHATSAPP_BAILEYS_TOKEN'))",
        "    ->withHeaders([",
        "        'X-Client-Id' => 'radarb2b',",
        "        'X-Client-Name' => 'RadarB2B',",
        "    ])",
        "    ->acceptJson()",
        `    ->post('${base}/api/v1/messages/send', [`,
        "        'to' => '51910556473',",
        "        'message' => 'Hola desde Laravel',",
        "        'custom_id' => 'radarb2b-102',",
        "        'webhook_url' => url('/api/webhooks/whatsapp-status'),",
        '    ]);',
        '```',
        '',
        '### Node.js (Axios)',
        '```js',
        "import axios from 'axios';",
        '',
        `await axios.post('${base}/api/v1/messages/send', {`,
        "  to: '51910556473',",
        "  message: 'Hola desde Node',",
        "  custom_id: 'crm-55',",
        "  webhook_url: 'https://miapp.com/api/webhooks/whatsapp',",
        '}, {',
        "  headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` },",
        '});',
        '```',
        '',
        '### Python (requests)',
        '```python',
        'import os, requests',
        '',
        `requests.post("${base}/api/v1/messages/send", json={`,
        '    "to": "51910556473",',
        '    "message": "Hola desde Python",',
        '    "custom_id": "lead-21",',
        '    "webhook_url": "https://miapp.com/webhooks/whatsapp",',
        '}, headers={"Authorization": f"Bearer {os.environ[\'WHATSAPP_TOKEN\']}"})',
        '```',
        '',
        '### Webhook que recibirás',
        '```json',
        '{',
        '  "custom_id": "radarb2b-102",',
        '  "lead_id": 102,',
        '  "status": "sent",',
        '  "timestamp": "2026-08-18T23:15:00.000Z",',
        '  "error": null',
        '}',
        '```',
    ].join('\n');
}
