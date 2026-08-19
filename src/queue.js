function randomDelay(minMs, maxMs) {
    return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createDispatchQueue({ minDelayMs, maxDelayMs, send }) {
    const items = [];
    let processing = false;
    let lastStartedAt = null;

    async function process() {
        if (processing) {
            return;
        }

        processing = true;

        while (items.length > 0) {
            const job = items.shift();
            lastStartedAt = Date.now();

            try {
                await send(job);
            } catch (error) {
                console.error('[queue] Error procesando mensaje:', error.message);
            }

            if (items.length > 0) {
                const delay = randomDelay(minDelayMs, maxDelayMs);
                console.log(`[queue] Pausa anti-ban ${Math.round(delay / 1000)}s. Pendientes: ${items.length}`);
                await sleep(delay);
            }
        }

        processing = false;
    }

    return {
        enqueue(job) {
            items.push(job);
            const queuePosition = items.length;
            process();

            return {
                success: true,
                queue_position: queuePosition,
                custom_id: job.custom_id ?? null,
                message: 'Queued',
            };
        },
        size() {
            return items.length;
        },
        isProcessing() {
            return processing;
        },
        snapshot() {
            return {
                pending: items.length,
                processing,
                last_started_at: lastStartedAt,
                delay_window_ms: [minDelayMs, maxDelayMs],
            };
        },
    };
}
