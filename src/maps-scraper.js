import * as cheerio from 'cheerio';
import puppeteer from 'puppeteer';

const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const EMAIL_RE = /([a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+\.[a-zA-Z0-9_-]+)/gi;
const JUNK_EMAIL = /(noreply|no-reply|privacy|sentry|wixpress|cloudflare|example\.com|\.(png|jpe?g|gif|svg|webp)$)/i;

/**
 * Extrae negocios visibles en Google Maps (listado + ficha).
 *
 * @param {{ query: string, limit?: number, lat?: number, lng?: number, radius?: number }} input
 */
export async function scrapeGoogleMaps(input) {
    const query = String(input.query || 'negocios').trim() || 'negocios';
    const limit = Math.min(Math.max(Number(input.limit) || 20, 1), 40);
    const lat = input.lat !== undefined ? Number(input.lat) : null;
    const lng = input.lng !== undefined ? Number(input.lng) : null;
    const radius = Number(input.radius || 1000);
    const zoom = radiusToZoom(radius);

    const searchPath = encodeURIComponent(query);
    const geo = Number.isFinite(lat) && Number.isFinite(lng)
        ? `/@${lat},${lng},${zoom}z`
        : '';
    const url = `https://www.google.com/maps/search/${searchPath}${geo}?hl=es`;

    const browser = await puppeteer.launch({
        headless: true,
        timeout: 45000,
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-gpu',
            '--disable-software-rasterizer',
            '--mute-audio',
            '--disable-blink-features=AutomationControlled',
            '--lang=es-PE,es',
        ],
    });

    try {
        const page = await browser.newPage();
        await page.setViewport({ width: 1440, height: 900 });
        await page.setUserAgent(DEFAULT_UA);
        await page.setExtraHTTPHeaders({ 'Accept-Language': 'es-PE,es;q=0.9,en;q=0.8' });
        await page.evaluateOnNewDocument(() => {
            Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
        });
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await acceptConsent(page);

        const blocked = await detectBlock(page);
        if (blocked) {
            throw new Error('Google Maps bloqueó o pidió captcha. Espera unos minutos e inténtalo de nuevo.');
        }

        await page.waitForSelector('div[role="feed"] a[href*="/maps/place/"], a[href*="/maps/place/"]', { timeout: 25000 });
        const listings = await collectListings(page, limit);

        if (listings.length === 0) {
            throw new Error('No se encontraron fichas en el panel de Google Maps. Es posible que hayan cambiado los selectores.');
        }

        console.error(`[scraper] Listado: ${listings.length} fichas con nombre`);

        const places = [];

        for (const listing of listings.slice(0, limit)) {
            try {
                const details = await openPlace(page, listing, lat, lng);
                if (isJunkName(details?.name)) {
                    console.error('[scraper] Omitido (nombre genérico):', details?.name, listing.href);
                    continue;
                }
                if (details?.name) {
                    places.push(details);
                }
            } catch (error) {
                console.error('[scraper] Ficha omitida:', error.message);
            }
        }

        const unique = dedupePlaces(places);
        const withEmail = await enrichEmails(unique);

        if (Number.isFinite(lat) && Number.isFinite(lng) && radius) {
            return withEmail.filter((place) => withinRadius(place, lat, lng, radius));
        }

        return withEmail;
    } finally {
        await browser.close();
    }
}

async function collectListings(page, limit) {
    await scrollFeedUntil(page, limit);

    return page.evaluate((max) => {
        const junk = /^(resultados|results|google maps)$/i;
        const seen = new Set();
        const items = [];

        for (const anchor of document.querySelectorAll('a[href*="/maps/place/"]')) {
            const href = anchor.href;
            if (!href || seen.has(href)) {
                continue;
            }

            const aria = (anchor.getAttribute('aria-label') || '').split(',')[0].trim();
            const slug = decodeURIComponent((href.match(/\/maps\/place\/([^/@]+)/) || [])[1] || '').replace(/\+/g, ' ').trim();
            const slugIsName = slug && !junk.test(slug) && !/^0x[\da-f]+[:.]0x[\da-f]+$/i.test(slug);
            const name = (slugIsName && slug) || (!junk.test(aria) && aria) || '';

            if (!name || junk.test(name)) {
                continue;
            }

            seen.add(href);
            items.push({ href, name });
            if (items.length >= max) {
                break;
            }
        }

        return items;
    }, limit);
}

async function openPlace(page, listing, fallbackLat, fallbackLng) {
    const href = typeof listing === 'string' ? listing : listing.href;
    const fallbackName = typeof listing === 'string' ? nameFromHref(href) : listing.name;

    await page.goto(href, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await delay(900);
    await page.waitForSelector(
        'button[data-item-id="address"], button[data-item-id^="phone:"], a[data-item-id="authority"], h1.DUwDvf',
        { timeout: 8000 },
    ).catch(() => null);

    const details = await extractDetails(page, fallbackLat, fallbackLng);
    if (fallbackName && !isJunkName(fallbackName)) {
        details.name = fallbackName;
    } else if (isJunkName(details.name) && fallbackName) {
        details.name = fallbackName;
    }
    details.phone = cleanPhone(details.phone);

    if (!details.lat && fallbackLat) {
        details.lat = fallbackLat;
        details.lng = fallbackLng;
    }

    console.error(`[scraper] Ficha: ${details.name} | tel=${details.phone || '—'} | ${details.address || 'sin dirección'}`);

    return details;
}

function nameFromHref(href) {
    try {
        const slug = decodeURIComponent((String(href).match(/\/maps\/place\/([^/@]+)/) || [])[1] || '');
        return slug.replace(/\+/g, ' ').trim() || null;
    } catch {
        return null;
    }
}

function isJunkName(name) {
    return !name || /^(resultados|results|google maps|maps)$/i.test(String(name).trim());
}

function isJunkPhone(phone) {
    if (!phone) {
        return true;
    }
    const digits = String(phone).replace(/\D/g, '');
    if (digits.length < 6) {
        return true;
    }
    return /enviar al|cómo llegar|como llegar|compartir|dirección|indicaciones/i.test(phone);
}

function cleanPhone(raw) {
    if (!raw || isJunkPhone(raw)) {
        return null;
    }
    return String(raw).replace(/\s+/g, ' ').trim();
}

function dedupePlaces(places) {
    const map = new Map();
    for (const place of places) {
        const key = (place.place_id || `${place.name}|${place.lat}|${place.lng}`).toLowerCase();
        if (!map.has(key)) {
            map.set(key, place);
        }
    }
    return [...map.values()];
}

async function clickFeedLink(page, href) {
    return page.evaluate((target) => {
        const match = [...document.querySelectorAll('div[role="feed"] a[href*="/maps/place/"]')]
            .find((anchor) => anchor.href === target);
        if (!match) {
            return false;
        }
        match.click();
        return true;
    }, href);
}

async function scrollFeedUntil(page, limit) {
    const feed = await page.$('div[role="feed"]');
    if (!feed) {
        return page.$$eval('a[href*="/maps/place/"]', (anchors) => (
            [...new Set(anchors.map((a) => a.href))]
        ));
    }

    const hrefs = new Set();
    let stagnant = 0;

    for (let i = 0; i < 18 && hrefs.size < limit && stagnant < 4; i += 1) {
        const batch = await page.$$eval('div[role="feed"] a[href*="/maps/place/"]', (anchors) => (
            anchors.map((anchor) => anchor.href).filter(Boolean)
        ));
        const before = hrefs.size;
        batch.forEach((href) => hrefs.add(href));

        const reachedEnd = await page.evaluate(() => (
            /has llegado al final de la lista/i.test(document.body.innerText)
        ));

        if (hrefs.size === before) {
            stagnant += 1;
        } else {
            stagnant = 0;
        }

        if (reachedEnd) {
            break;
        }

        await page.evaluate((el) => {
            el.scrollBy(0, el.scrollHeight);
        }, feed);
        await delay(750);
    }

    return [...hrefs];
}

async function extractDetails(page, fallbackLat, fallbackLng) {
    return page.evaluate((originLat, originLng) => {
        const pick = (...selectors) => {
            for (const selector of selectors) {
                const el = document.querySelector(selector);
                if (el) {
                    return el;
                }
            }
            return null;
        };

        const heading = pick('h1.DUwDvf', 'h1.fontHeadlineLarge', 'div.TIHn2 h1');
        let name = heading?.textContent?.trim() || '';
        if (/^(resultados|results|google maps)$/i.test(name)) {
            name = '';
        }
        if (!name) {
            const slug = decodeURIComponent((window.location.pathname.match(/\/maps\/place\/([^/@]+)/) || [])[1] || '')
                .replace(/\+/g, ' ')
                .trim();
            if (slug && !/^(resultados|results)$/i.test(slug)) {
                name = slug;
            }
        }

        const phoneEl = pick(
            'button[data-item-id^="phone:"]',
            'a[data-item-id^="phone:"]',
            'a[href^="tel:"]',
        );
        let phone = '';
        if (phoneEl) {
            const itemId = phoneEl.getAttribute('data-item-id') || '';
            const hrefTel = (phoneEl.getAttribute('href') || '').replace(/^tel:/i, '');
            const fromId = itemId.replace(/^phone:(tel:)?/i, '');
            const aria = (phoneEl.getAttribute('aria-label') || '').replace(/^(teléfono|phone):?\s*/i, '');
            const candidate = fromId || hrefTel || aria || phoneEl.textContent || '';
            const digits = candidate.replace(/\D/g, '');
            phone = digits.length >= 6 ? candidate : '';
        }

        const websiteEl = pick(
            'a[data-item-id="authority"]',
            'a[aria-label*="Sitio web"]',
            'a[aria-label*="Website"]',
        );

        const addressEl = pick(
            'button[data-item-id="address"]',
            'button[aria-label*="Dirección"]',
            'button[data-tooltip*="dirección" i]',
        );
        const address = (addressEl?.getAttribute('aria-label') || addressEl?.textContent || '')
            .replace(/^dirección:?/i, '')
            .trim();

        const category = pick(
            'button[jsaction*="pane.rating.category"]',
            'button[jsaction*="category"]',
            'button.DkEaL',
            'span.DkEaL',
        )?.textContent?.trim() || '';

        const ratingText = document.querySelector('div.fontDisplayLarge')?.textContent
            || document.querySelector('span[aria-hidden="true"]')?.textContent
            || '';
        const rating = Number.parseFloat((ratingText.match(/\d(?:[.,]\d)?/) || [])[0]?.replace(',', '.') || '');
        const reviewsMatch = document.body.innerText.match(/(\d[\d.]*)\s+reseñas/i);
        const reviews = reviewsMatch ? Number(String(reviewsMatch[1]).replace(/\./g, '')) : null;

        const href = window.location.href;
        const placeIdMatch = href.match(/!1s(ChIJ[\w-]+)/) || href.match(/[?&]q=place_id:([^&]+)/);
        const dataCoord = href.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);
        const coordMatch = href.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
        const lat = dataCoord ? Number(dataCoord[1]) : (coordMatch ? Number(coordMatch[1]) : originLat);
        const lng = dataCoord ? Number(dataCoord[2]) : (coordMatch ? Number(coordMatch[2]) : originLng);

        return {
            name,
            category: category || null,
            address: address || null,
            phone: phone.replace(/\s+/g, ' ').trim() || null,
            website: websiteEl?.href || null,
            email: null,
            lat,
            lng,
            rating: Number.isFinite(rating) ? rating : null,
            user_ratings_total: Number.isFinite(reviews) ? reviews : null,
            place_id: placeIdMatch ? decodeURIComponent(placeIdMatch[1]) : null,
        };
    }, fallbackLat, fallbackLng);
}

async function enrichEmails(places) {
    const result = [];

    for (const place of places) {
        if (!place.website) {
            result.push(place);
            continue;
        }

        try {
            const email = await extractEmailFromWebsite(place.website);
            result.push({ ...place, email });
        } catch {
            result.push(place);
        }
    }

    return result;
}

async function extractEmailFromWebsite(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);

    try {
        const response = await fetch(url, {
            signal: controller.signal,
            redirect: 'follow',
            headers: { 'User-Agent': DEFAULT_UA, Accept: 'text/html' },
        });

        if (!response.ok) {
            return null;
        }

        const html = await response.text();
        const $ = cheerio.load(html);
        const mailto = $('a[href^="mailto:"]').first().attr('href') || '';
        const blob = `${mailto} ${$.text()}`;
        const matches = blob.match(EMAIL_RE) || [];

        return matches
            .map((email) => email.toLowerCase())
            .find((email) => !JUNK_EMAIL.test(email)) || null;
    } finally {
        clearTimeout(timer);
    }
}

async function acceptConsent(page) {
    const selectors = [
        'button[aria-label="Aceptar todo"]',
        'button[aria-label="Accept all"]',
        '#L2AGLb',
        'form[action*="consent"] button',
    ];

    for (const selector of selectors) {
        const button = await page.$(selector);
        if (button) {
            await button.click().catch(() => {});
            await delay(700);
            return;
        }
    }
}

async function detectBlock(page) {
    return page.evaluate(() => {
        const text = document.body?.innerText || '';
        return /captcha|unusual traffic|tráfico inusual|detected that you are a bot/i.test(text)
            || Boolean(document.querySelector('#recaptcha, iframe[src*="recaptcha"]'));
    });
}

function radiusToZoom(radius) {
    if (radius <= 400) return 18;
    if (radius <= 800) return 17;
    if (radius <= 1500) return 16;
    if (radius <= 3000) return 15;
    if (radius <= 6000) return 14;
    return 13;
}

function withinRadius(place, lat, lng, radius) {
    if (!place.lat || !place.lng || !radius) {
        return true;
    }

    const toRad = (value) => (value * Math.PI) / 180;
    const dLat = toRad(place.lat - lat);
    const dLng = toRad(place.lng - lng);
    const a = Math.sin(dLat / 2) ** 2
        + Math.cos(toRad(lat)) * Math.cos(toRad(place.lat)) * Math.sin(dLng / 2) ** 2;
    const meters = 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    return meters <= Number(radius) * 1.2;
}

function delay(ms) {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}
