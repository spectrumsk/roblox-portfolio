import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../api/roblox-stats.js', import.meta.url), 'utf8');
const { fetchRoblox, savePingPongPeak, saveFootballPeak, default: handler } = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
);

test('Roblox fetch retries a transient failure once and bounds each request', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async (url, options) => {
      assert.ok(options.signal instanceof AbortSignal);
      calls++;
      return { ok: calls === 2, status: calls === 2 ? 200 : 429 };
    };
    assert.equal((await fetchRoblox('https://games.roblox.com/test')).status, 200);
    assert.equal(calls, 2);
    calls = 0;
    globalThis.fetch = async () => { calls++; throw new Error('Network unavailable'); };
    await assert.rejects(fetchRoblox('https://games.roblox.com/test'), /Network unavailable/);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('upstream failures do not become successful empty stats', async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const upstream of [
      { ok: false, json: async () => ({ errors: [{ message: 'Rate limited' }] }) },
      { ok: true, json: async () => ({ errors: [{ message: 'Unexpected response' }] }) }
    ]) {
      globalThis.fetch = async () => upstream;
      let status;
      let body;
      await handler({}, {
        setHeader() {},
        status(code) { status = code; return this; },
        json(value) { body = value; }
      });
      assert.equal(status, 500);
      assert.equal(typeof body.error, 'string');
      assert.equal(body.games, undefined);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('saved peak integration and failure isolation', async () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = { url: process.env.KV_REST_API_URL, token: process.env.KV_REST_API_TOKEN };
  process.env.KV_REST_API_URL = 'https://peak.example.test';
  process.env.KV_REST_API_TOKEN = 'test-token';
  let saved;
  let storageFails = false;
  globalThis.fetch = async (url, options) => {
    if (url === process.env.KV_REST_API_URL) {
      if (storageFails) throw new Error('Simulated outage');
      const [command, script, keyCount, key, candidate] = JSON.parse(options.body);
      assert.equal(command, 'EVAL');
      assert.equal(keyCount, '1');
      assert.equal(key, 'pingpong:peak-concurrent');
      assert.match(script, /math.max\(4500, saved, tonumber\(ARGV\[1\]\)\)/);
      assert.equal(options.headers.Authorization, 'Bearer test-token');
      saved = Math.max(4500, saved || 0, Number(candidate));
      return { ok: true, json: async () => ({ result: saved }) };
    }
    let body = { memberCount: 100 };
    if (url.includes('/games?')) body = { data: [{ id: 10628526114, playing: 2000 }, { id: 9807623580, playing: 90000 }] };
    if (url.includes('/votes?')) body = { data: [] };
    return { ok: true, json: async () => body };
  };
  try {
    assert.equal(await savePingPongPeak(1000), 4500);
    assert.equal(await savePingPongPeak(5200), 5200);
    assert.equal(await savePingPongPeak(2000), 5200);
    for (const invalid of [undefined, -1, NaN, Infinity, '9000', 9000.5]) {
      assert.equal(await savePingPongPeak(invalid), 5200);
    }
    let response;
    const res = { setHeader() {}, status(code) { assert.equal(code, 200); return this; }, json(body) { response = body; } };
    await handler({}, res);
    assert.equal(response.peakConcurrent, 5200);
    assert.equal(response.games[1].playing, 90000);
    storageFails = true;
    await handler({}, res);
    assert.equal(response.peakConcurrent, 4500);
    assert.equal(response.games.length, 2);
    assert.equal(saved, 5200);
    storageFails = false;
    assert.equal(await savePingPongPeak(100), 5200);
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ error: 'quota exceeded' }) });
    assert.equal(await savePingPongPeak(8000), 4500);
    delete process.env.KV_REST_API_TOKEN;
    assert.equal(await savePingPongPeak(8000), 4500);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of [['KV_REST_API_URL', originalEnv.url], ['KV_REST_API_TOKEN', originalEnv.token]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

 test('football peak persists increases, never decreases, and fails without a fake value', async () => {
  const originalFetch = globalThis.fetch;
  const oldUrl = process.env.KV_REST_API_URL;
  const oldToken = process.env.KV_REST_API_TOKEN;
  process.env.KV_REST_API_URL = 'https://football-storage.example.test';
  process.env.KV_REST_API_TOKEN = 'test-token';
  let saved;
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    calls++;
    const [command, script, keyCount, key, candidate] = JSON.parse(options.body);
    assert.equal(command, 'EVAL');
    assert.equal(key, 'football:peak-concurrent');
    assert.equal(keyCount, '1');
    assert.match(script, /math.max\(saved, tonumber\(ARGV\[1\]\)\)/);
    saved = Math.max(saved ?? 200, Number(candidate));
    return { ok: true, json: async () => ({ result: saved }) };
  };
  try {
    assert.equal(await saveFootballPeak(100), 200);
    assert.equal(await saveFootballPeak(350), 350);
    assert.equal(await saveFootballPeak(50), 350);
    assert.equal(await saveFootballPeak(0), 350);
    for (const invalid of [undefined, -1, NaN, Infinity, '900', 1.5]) {
      assert.equal(await saveFootballPeak(invalid), null);
    }
    assert.equal(calls, 4);
    globalThis.fetch = async () => { throw new Error('Storage unavailable'); };
    assert.equal(await saveFootballPeak(800), null);
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ result: 100 }) });
    assert.equal(await saveFootballPeak(800), null);
    delete process.env.KV_REST_API_TOKEN;
    assert.equal(await saveFootballPeak(800), null);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of [['KV_REST_API_URL', oldUrl], ['KV_REST_API_TOKEN', oldToken]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
