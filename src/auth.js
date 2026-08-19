const PUBLIC_PATHS = new Set(['/', '/health', '/docs', '/docs.json', '/openapi.json']);

export function getApiSecret() {
    return process.env.API_SECRET_TOKEN || process.env.SERVICE_TOKEN || '';
}

export function extractToken(req) {
    const header = String(req.headers.authorization || '');
    if (header.toLowerCase().startsWith('bearer ')) {
        return header.slice(7).trim();
    }

    const headerToken = req.headers['x-api-token'] || req.headers['x-service-token'];
    if (headerToken) {
        return String(headerToken).trim();
    }

    if (req.query?.token) {
        return String(req.query.token).trim();
    }

    return '';
}

export function tokenMatches(token) {
    const expected = getApiSecret();
    return Boolean(expected) && Boolean(token) && token === expected;
}

export function isPublicPath(pathname) {
    if (PUBLIC_PATHS.has(pathname)) {
        return true;
    }

    return pathname.startsWith('/docs/');
}

export function requireBearer(req, res, next) {
    if (isPublicPath(req.path)) {
        return next();
    }

    if ((req.path === '/qr' || req.path === '/clients') && (reqWantsHtml(req) || tokenMatches(extractToken(req)))) {
        return next();
    }

    const expected = getApiSecret();
    if (!expected) {
        return res.status(500).json({
            success: false,
            message: 'API_SECRET_TOKEN no está configurado en el microservicio.',
        });
    }

    if (!tokenMatches(extractToken(req))) {
        return res.status(401).json({
            success: false,
            message: 'No autorizado. Envía Authorization: Bearer <API_SECRET_TOKEN>.',
        });
    }

    return next();
}

export function reqWantsHtml(req) {
    const accept = String(req.headers.accept || '');
    const format = String(req.query?.format || '');
    if (format === 'json') {
        return false;
    }
    if (format === 'html') {
        return true;
    }
    return accept.includes('text/html') || !accept.includes('application/json');
}
