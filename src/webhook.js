export async function dispatchWebhook(url, payload, extraHeaders = {}) {
    if (!url) {
        return { skipped: true };
    }

    const response = await fetch(url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            ...extraHeaders,
        },
        body: JSON.stringify(payload),
    });

    if (!response.ok) {
        const body = await response.text();
        throw new Error(`Webhook ${response.status}: ${body.slice(0, 400)}`);
    }

    return { ok: true, status: response.status };
}

export function defaultWebhookHeaders() {
    const secret = process.env.WEBHOOK_SECRET || process.env.LARAVEL_WEBHOOK_SECRET || '';
    const headers = {};

    if (secret) {
        headers['X-Webhook-Secret'] = secret;
        headers.Authorization = `Bearer ${secret}`;
    }

    return headers;
}

export function defaultWebhookUrl() {
    return process.env.DEFAULT_WEBHOOK_URL || process.env.LARAVEL_WEBHOOK_URL || '';
}
