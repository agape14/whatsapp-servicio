import { scrapeGoogleMaps } from './maps-scraper.js';

const chunks = [];

for await (const chunk of process.stdin) {
    chunks.push(chunk);
}

try {
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    const input = raw ? JSON.parse(raw) : {};
    const places = await scrapeGoogleMaps(input);
    process.stdout.write(JSON.stringify({ ok: true, places }));
} catch (error) {
    process.stderr.write(error.stack || error.message);
    process.stdout.write(JSON.stringify({
        ok: false,
        message: error.message || 'El worker de scraping falló.',
        places: [],
    }));
    process.exitCode = 1;
}
