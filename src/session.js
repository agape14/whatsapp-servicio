import { mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import makeWASocket, {
    DisconnectReason,
    fetchLatestBaileysVersion,
    useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';

const logger = pino({
    level: process.env.LOG_LEVEL || 'info',
});

const MAX_BACKOFF_MS = Number(process.env.MAX_RECONNECT_MS || 30000);

export async function resolveAuthDir(preferredDir, fallbackDir) {
    try {
        await stat(preferredDir);
        return preferredDir;
    } catch {
        if (!fallbackDir) {
            return preferredDir;
        }

        try {
            await stat(fallbackDir);
            console.log(`[whatsapp] Usando sesión existente en ${fallbackDir}`);
            return fallbackDir;
        } catch {
            return preferredDir;
        }
    }
}

export function createWhatsAppSession(sessionDir) {
    const state = {
        socket: null,
        qr: null,
        qrDataUrl: null,
        connected: false,
        phoneNumber: null,
        user: null,
        starting: false,
        status: 'disconnected',
        backoffMs: 1000,
        reconnectTimer: null,
    };

    async function start() {
        if (state.starting) {
            return;
        }

        state.starting = true;
        state.status = state.connected ? 'connected' : 'connecting';
        await mkdir(sessionDir, { recursive: true });

        const { state: authState, saveCreds } = await useMultiFileAuthState(sessionDir);
        const { version } = await fetchLatestBaileysVersion();

        const socket = makeWASocket({
            version,
            auth: authState,
            logger,
            printQRInTerminal: false,
            syncFullHistory: false,
            markOnlineOnConnect: false,
        });

        state.socket = socket;
        socket.ev.on('creds.update', saveCreds);

        socket.ev.on('connection.update', async (update) => {
            const { connection, lastDisconnect, qr } = update;

            if (qr) {
                state.qr = qr;
                state.qrDataUrl = await QRCode.toDataURL(qr, { margin: 1, width: 360 });
                state.connected = false;
                state.phoneNumber = null;
                state.status = 'qr_ready';
            }

            if (connection === 'open') {
                state.connected = true;
                state.qr = null;
                state.qrDataUrl = null;
                state.user = socket.user?.id || socket.user?.name || 'conectado';
                state.phoneNumber = extractPhone(socket.user?.id);
                state.status = 'connected';
                state.backoffMs = 1000;
                console.log(`[whatsapp] Sesión abierta: ${state.phoneNumber || state.user}`);
            }

            if (connection === 'close') {
                state.connected = false;
                state.user = null;
                state.phoneNumber = null;
                state.starting = false;
                const statusCode = lastDisconnect?.error?.output?.statusCode;
                const loggedOut = statusCode === DisconnectReason.loggedOut;
                state.status = loggedOut ? 'disconnected' : 'connecting';

                console.log(`[whatsapp] Conexión cerrada. code=${statusCode} logout=${loggedOut}`);

                if (loggedOut) {
                    state.qr = null;
                    state.qrDataUrl = null;
                    state.status = 'disconnected';
                    return;
                }

                scheduleReconnect();
            }
        });

        state.starting = false;
    }

    function scheduleReconnect() {
        if (state.reconnectTimer) {
            clearTimeout(state.reconnectTimer);
        }

        const wait = state.backoffMs;
        state.backoffMs = Math.min(state.backoffMs * 2, MAX_BACKOFF_MS);
        console.log(`[whatsapp] Reintento automático en ${Math.round(wait / 1000)}s`);

        state.reconnectTimer = setTimeout(() => {
            start().catch((error) => {
                console.error('[whatsapp] Reintento fallido:', error.message);
                scheduleReconnect();
            });
        }, wait);
    }

    async function sendText(to, message) {
        if (!state.socket || !state.connected) {
            throw new Error('WhatsApp no está conectado. Escanea el QR en /qr.');
        }

        const jid = normalizeJid(to);
        await state.socket.sendMessage(jid, { text: message });
    }

    async function logout() {
        if (state.reconnectTimer) {
            clearTimeout(state.reconnectTimer);
            state.reconnectTimer = null;
        }

        if (state.socket) {
            try {
                await state.socket.logout();
            } catch {
                // La sesión local se limpia de todos modos.
            }
        }

        state.connected = false;
        state.user = null;
        state.phoneNumber = null;
        state.qr = null;
        state.qrDataUrl = null;
        state.starting = false;
        state.status = 'disconnected';
        state.backoffMs = 1000;
        await rm(sessionDir, { recursive: true, force: true });
        await start();
    }

    return {
        start,
        sendText,
        logout,
        getStatus() {
            return {
                connected: state.connected,
                phone_number: state.phoneNumber,
                status: state.status,
                qr_required: !state.connected && (state.status === 'qr_ready' || Boolean(state.qr)),
                user: state.phoneNumber || state.user,
                hasQr: Boolean(state.qr),
            };
        },
        getQr() {
            return {
                qr: state.qr,
                qrDataUrl: state.qrDataUrl,
                connected: state.connected,
                status: state.status,
                phone_number: state.phoneNumber,
                qr_required: !state.connected,
            };
        },
        authDir: sessionDir,
    };
}

function extractPhone(jid) {
    if (!jid) {
        return null;
    }

    return String(jid).split(':')[0].split('@')[0] || null;
}

function normalizeJid(to) {
    const digits = String(to).replace(/\D+/g, '');

    if (!digits) {
        throw new Error('Número de destino inválido.');
    }

    return `${digits}@s.whatsapp.net`;
}

export function defaultAuthDir(rootDir) {
    const configured = process.env.SESSION_DIR || process.env.AUTH_DIR || './auth_info_baileys';
    return path.resolve(rootDir, configured);
}
