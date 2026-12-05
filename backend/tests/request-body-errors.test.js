'use strict';

// Starts the real server.js as a child process on a random port (no .env, no
// Supabase) and checks that bad request bodies produce JSON errors, not
// Express's HTML error page.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');

let child;
let base;
let output = '';

function freePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.listen(0, '127.0.0.1', () => {
            const { port } = srv.address();
            srv.close(() => resolve(port));
        });
        srv.on('error', reject);
    });
}

async function waitForHealth(url, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (child.exitCode !== null) throw new Error(`server exited early:\n${output}`);
        try {
            const res = await fetch(`${url}/api/health`);
            if (res.status === 200) return;
        } catch (_) { /* not up yet */ }
        await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`server did not start in ${timeoutMs}ms:\n${output}`);
}

before(async () => {
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    const env = { PATH: process.env.PATH, PORT: String(port), NODE_ENV: 'development' };
    child = spawn(process.execPath, ['server.js'], {
        cwd: path.join(__dirname, '..'),
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });
    await waitForHealth(base, 20000);
});

after(() => {
    if (child && child.exitCode === null) child.kill('SIGTERM');
});

async function post(pathname, { body, contentType } = {}) {
    const headers = {};
    if (contentType) headers['Content-Type'] = contentType;
    const res = await fetch(base + pathname, { method: 'POST', headers, body });
    const text = await res.text();
    return { res, text };
}

function assertJsonError(r, status, message) {
    assert.equal(r.res.status, status, r.text);
    assert.match(r.res.headers.get('content-type') || '', /application\/json/);
    const parsed = JSON.parse(r.text);
    if (message) assert.equal(parsed.error, message);
    assert.ok(typeof parsed.error === 'string' && parsed.error.length > 0);
    assert.doesNotMatch(r.text, /<html|<pre>|\sat\s.*\(.*\.js:\d+/i);
}

test('login with urlencoded body returns 400 JSON', async () => {
    const r = await post('/api/auth/login', {
        body: 'email=a%40b.co&password=x',
        contentType: 'application/x-www-form-urlencoded',
    });
    assertJsonError(r, 400, 'Email and password are required');
});

test('login with no body returns 400 JSON', async () => {
    const r = await post('/api/auth/login');
    assertJsonError(r, 400, 'Email and password are required');
});

test('login with malformed JSON returns 400 JSON without a stack', async () => {
    const r = await post('/api/auth/login', {
        body: '{"email": "a@b.co", ',
        contentType: 'application/json',
    });
    assertJsonError(r, 400, 'Invalid JSON body');
    assert.doesNotMatch(r.text, /\bat /);
});

test('login with valid JSON and wrong credentials returns 401', async () => {
    const r = await post('/api/auth/login', {
        body: JSON.stringify({ email: 'nobody@example.com', password: 'wrong-password' }),
        contentType: 'application/json',
    });
    assert.equal(r.res.status, 401, r.text);
    assert.equal(JSON.parse(r.text).error, 'Invalid email or password');
});

test('register with no body returns 400 JSON, not 500', async () => {
    const r = await post('/api/auth/register');
    assert.equal(r.res.status, 400, r.text);
    assert.match(r.res.headers.get('content-type') || '', /application\/json/);
});

test('oversized JSON body returns 413 JSON', async () => {
    const big = JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(1024 * 1024 + 10) });
    const r = await post('/api/auth/login', { body: big, contentType: 'application/json' });
    assertJsonError(r, 413);
});

test('health and permits still return 200 JSON', async () => {
    for (const p of ['/api/health', '/api/permits']) {
        const res = await fetch(base + p);
        const text = await res.text();
        assert.equal(res.status, 200, `${p}: ${text.slice(0, 200)}`);
        JSON.parse(text);
    }
});
