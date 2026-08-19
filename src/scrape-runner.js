import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const workerPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'scrape-worker.js');

export function runMapsScraperWorker(payload, timeoutMs = 170000) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [workerPath], {
            cwd: path.join(path.dirname(workerPath), '..'),
            env: { ...process.env },
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
        });

        let stdout = '';
        let stderr = '';
        let settled = false;

        const timer = setTimeout(() => {
            child.kill('SIGTERM');
            finish(new Error(`El scraper superó ${Math.round(timeoutMs / 1000)} s y se detuvo.`));
        }, timeoutMs);

        const finish = (error, result) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            if (error) {
                reject(error);
            } else {
                resolve(result);
            }
        };

        child.stdout.on('data', (chunk) => {
            stdout += chunk.toString('utf8');
        });
        child.stderr.on('data', (chunk) => {
            stderr += chunk.toString('utf8');
            process.stderr.write(`[scraper-worker] ${chunk}`);
        });
        child.on('error', (error) => finish(error));
        child.on('close', (code) => {
            const parsed = parseWorkerStdout(stdout);

            if (parsed?.ok) {
                finish(null, parsed.places || []);
                return;
            }

            const detail = parsed?.message || stderr.trim() || stdout.trim() || `código ${code}`;
            finish(new Error(`Worker de Chromium terminó mal: ${detail}`));
        });

        child.stdin.write(JSON.stringify(payload));
        child.stdin.end();
    });
}

function parseWorkerStdout(stdout) {
    const text = String(stdout || '').trim();
    if (!text) {
        return null;
    }

    try {
        return JSON.parse(text);
    } catch {
        const start = text.lastIndexOf('\n{') >= 0 ? text.lastIndexOf('\n{') + 1 : text.lastIndexOf('{');
        if (start < 0) {
            return null;
        }
        try {
            return JSON.parse(text.slice(start));
        } catch {
            return null;
        }
    }
}
