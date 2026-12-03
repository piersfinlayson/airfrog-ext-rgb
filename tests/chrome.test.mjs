// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// The RGB UI in Airfrog's full user interface in headless Chrome, against
// airfrog-site's fake Airfrog with a fake RGB module. The test packages the
// extension with its UI at a local address and serves the UI and the
// package's model 1 image. A local HTTPS server stands in for
// meta.piers.rocks and images.airfrog.org with the released client library,
// or airfrog-site's when that version isn't released, and airfrog-site's
// setup module.
//
// Checks the RGB tab, the card, the tips, the number of LEDs and the colours
// read from the module and GET_RGB, the background and text in light and dark
// mode, the frame's height, several LEDs, invalid numbers of LEDs, both
// Sets, Set failures, the colours read again after Airfrog reconnects, the
// module's state read after a failed command and every 10 s, the connection
// closing and the page outside the Airfrog UI. GET_EXTENSIONS's state and
// reason come from window.rgbState in the page.
//
// Usage: node tests/chrome.test.mjs [SHOTS], with airfrog-site's Node.js,
// after airfrog-site's ci/build-setup.sh and ci/test-deps.sh and make in this
// directory. Full-page screenshots go to SHOTS, tests/shots by default.
//   AIRFROG_SITE   airfrog-site (default: airfrog-site beside this directory)
//   AIRFROG_EXT    airfrog-ext (default: airfrog-ext on the PATH)
//   AIRFROG_WAMRC  wamrc, as for airfrog-ext package
//   CHROME         Chrome's path (default: macOS's)

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(HERE, '..');
const ROOT = path.resolve(process.env.AIRFROG_SITE ?? path.join(PROJECT, '../airfrog-site'));
const { Cdp, releasedFile } = await import(path.join(ROOT, 'tests/js/chrome/harness.mjs'));
const AIRFROG_EXT = process.env.AIRFROG_EXT ?? 'airfrog-ext';
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SHOTS = path.resolve(process.argv[2] ?? path.join(HERE, 'shots'));
const PAGE_PORT = 18782;
const UI_PORT = 18214;
const HTTPS_PORT = 18215;
const UI = `http://localhost:${UI_PORT}/ui/rgb/`;
const IMAGE = `http://localhost:${UI_PORT}/model-1.bin`;
// An empty extensions manifest on a local address, so the Airfrog UI loads a local UI.
const EXTENSIONS = `http://127.0.0.1:${UI_PORT}/extensions/manifest.json`;
const EMPTY = JSON.stringify({ type: 'extensions', version: 1, extensions: {} });
const PAGE_ORIGIN = `http://localhost:${PAGE_PORT}`;
const PAGE = `${PAGE_ORIGIN}/tests/ui/browser/`;

let failures = 0;
const check = (ok, what) => {
    if (!ok) failures++;
    process.stdout.write(`${ok ? 'ok  ' : 'FAIL'} ${what}\n`);
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rgb-test-'));

// The package, with the UI at UI.
const meta = JSON.parse(fs.readFileSync(path.join(PROJECT, 'extension-meta.json'), 'utf8'));
fs.mkdirSync(path.join(tmp, 'ext', path.dirname(meta.build_output)), { recursive: true });
fs.writeFileSync(path.join(tmp, 'ext/extension-meta.json'), JSON.stringify({ ...meta, ui: UI }, null, 2));
fs.copyFileSync(path.join(PROJECT, meta.build_output), path.join(tmp, 'ext', meta.build_output));
execFileSync(AIRFROG_EXT, ['package'], { cwd: path.join(tmp, 'ext'), stdio: ['ignore', 'ignore', 'inherit'] });
const afx = path.join(tmp, 'ext', `${meta.name}-${meta.version}.afx`);
const entry = execFileSync('unzip', ['-Z1', afx]).toString().split('\n').find(n => /^images\/model-1-wamr-/.test(n));
const image = execFileSync('unzip', ['-p', afx, entry], { maxBuffer: 1 << 24 });

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
function send(res, file) {
    if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404, { 'Access-Control-Allow-Origin': '*' }).end();
        return;
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
        'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }).end(fs.readFileSync(file));
}

// The UI, the model 1 image and the extensions manifest, signed by
// serve.mjs with the test key.
const ui = http.createServer(async (req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const body = p === '/model-1.bin' ? image : p === '/extensions/manifest.json' ? EMPTY
        : p === '/extensions/manifest.json.minisig'
            ? Buffer.from(await (await fetch(`${PAGE_ORIGIN}/sign`, { method: 'POST', body: EMPTY })).arrayBuffer())
            : null;
    if (body) {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Access-Control-Allow-Origin': '*' }).end(body);
        return;
    }
    const rel = p.startsWith('/ui/rgb/') && !p.includes('..') ? p.slice('/ui/rgb/'.length) || 'index.html' : null;
    send(res, rel && path.join(PROJECT, 'ui', rel));
});
await new Promise(r => ui.listen(UI_PORT, '127.0.0.1', r));

// meta.piers.rocks's Airfrog manifest, and images.airfrog.org's client
// library and setup module.
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=test',
    '-keyout', path.join(tmp, 'key.pem'), '-out', path.join(tmp, 'cert.pem')], { stdio: 'ignore' });
const sites = https.createServer({ key: fs.readFileSync(path.join(tmp, 'key.pem')),
    cert: fs.readFileSync(path.join(tmp, 'cert.pem')) }, (req, res) => {
    const host = (req.headers.host ?? '').split(':')[0];
    const p = decodeURIComponent(new URL(req.url, 'https://localhost').pathname);
    if (host === 'meta.piers.rocks' && p === '/airfrog/manifest.json') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' })
            .end(JSON.stringify({ js_library: 'https://images.airfrog.org/js/' }));
        return;
    }
    const file = host !== 'images.airfrog.org' || p.includes('..') ? null
        : /^\/js\/v[^/]+\//.test(p) ? releasedFile(host, p) ?? path.join(ROOT, 'js', p.replace(/^\/js\/v[^/]+\//, ''))
            : /^\/firmware\/airfrog-[^/]+\/v[^/]+\/setup\.js$/.test(p) ? path.join(ROOT, 'build/setup/setup.js') : null;
    send(res, file);
});
await new Promise(r => sites.listen(HTTPS_PORT, '127.0.0.1', r));

const server = spawn(process.execPath, [path.join(ROOT, 'tests/ui/browser/serve.mjs'), String(PAGE_PORT)],
    { stdio: 'ignore' });
for (let i = 0; i < 100; i++) {
    if (await fetch(PAGE).then(r => r.ok, () => false)) break;
    await new Promise(r => setTimeout(r, 100));
}
const profile = path.join(tmp, 'chrome');
const chrome = spawn(CHROME, ['--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--no-first-run', '--no-default-browser-check', '--ignore-certificate-errors',
    `--host-resolver-rules=MAP meta.piers.rocks 127.0.0.1:${HTTPS_PORT},MAP images.airfrog.org 127.0.0.1:${HTTPS_PORT}`,
    'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
let stderr = '';
const keep = (text) => { stderr += text; };
chrome.stderr.setEncoding('utf8').on('data', keep);
chrome.on('error', (e) => { stderr += e.message; });
const started = Date.now();
let port = null;
while (!port && Date.now() - started < 30000) {
    await new Promise(r => setTimeout(r, 100));
    try {
        port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n');
    } catch (e) {
        // Not written yet
    }
}
if (!port) {
    let exit = null;
    if (chrome.signalCode) exit = `killed by ${chrome.signalCode}`;
    // Without a pid, Chrome never ran and exitCode is spawn's error number
    else if (chrome.pid && chrome.exitCode !== null) exit = `exit code ${chrome.exitCode}`;
    throw new Error(['Chrome didn\'t start', stderr.trimEnd(), exit].filter(Boolean).join('\n'));
}
process.stdout.write(`Chrome started in ${((Date.now() - started) / 1000).toFixed(1)} s\n`);
// The pipe is still read, so Chrome never blocks writing to it
chrome.stderr.off('data', keep);
const cdp = await Cdp.connect(`ws://127.0.0.1:${port[0]}${port[1]}`);
fs.mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const tabs = `[...document.querySelectorAll('nav button')].filter(b => !b.hidden).map(b => b.textContent).join()`;
const click = (index) => `(() => { const b = [...document.querySelectorAll('button')]
    .filter(b => b.textContent === 'Set' && b.offsetParent && !b.disabled)[${index}]; b.click(); return true; })()`;
const CURRENT = 0;
const BOOT = 1;
const msg = `document.querySelector('.card:not(.warn) .msg')`;
const form = `document.querySelector('form')`;
const warning = `document.querySelector('.card.warn')`;
/** Each row's picker values, current then boot. */
const pickers = `[...document.querySelectorAll('.pickers')].map(p => [...p.querySelectorAll('input')].map(i => i.value).join())`;

// The fake RGB module. A set's reply contains mod.result and, unless
// mod.silent, its notification 100 ms later mod.status. A set with status 0
// sets the fake's colours. mod.sets lists the sets received.
const MODULE = `(() => {
    window.mod = { leds: 1, result: 0, status: 0, silent: false, sets: [] };
    window.fake.config.modules.rgb = (data) => {
        let result = 0;
        if (data.length) {
            const v = new DataView(data.buffer, data.byteOffset, data.length);
            const flags = v.getUint16(0, true);
            const colours = Array.from({ length: v.getUint16(2, true) },
                (_, i) => [...data.subarray(4 + 3 * i, 7 + 3 * i)]);
            mod.sets.push({ flags, colours });
            result = mod.result;
            if (!result) {
                mod.leds = colours.length;
                const status = mod.status;
                setTimeout(() => {
                    if (!status && flags & 2) fake.bootColours = colours.map(c => [...c]);
                    if (!status && flags & 1) colours.forEach((c, i) => { fake.colours[i] = c; });
                    if (!mod.silent) fake.notify('rgb', [...new Uint8Array(new Int32Array([status]).buffer)]);
                }, 100);
            }
        }
        const reply = new DataView(new ArrayBuffer(8));
        reply.setUint32(0, mod.leds, true);
        reply.setInt32(4, result, true);
        return [...new Uint8Array(reply.buffer)];
    };
    return true;
})()`;

// GET_EXTENSIONS with window.rgbState's flags added, state and reason for
// every extension. window.setRgbs counts the SET_RGBs received.
const STATES = `(() => {
    window.rgbState = { flags: 0, state: 1, reason: 0 };
    window.setRgbs = 0;
    const S = [...window.fake.sessions][0].constructor;
    const get = S.prototype.airfrogCmd;
    S.prototype.airfrogCmd = function (cmd, f) {
        if (cmd === 0x29) setRgbs++;
        if (cmd !== 0x17) return get.call(this, cmd, f);
        const out = [window.fake.extensions.length, 0];
        for (const e of window.fake.extensions) {
            out.push(e.flags | rgbState.flags, 0, rgbState.state, 0, rgbState.reason, 0, ...e.header);
        }
        return this.reply(new Uint8Array(out));
    };
    return true;
})()`;
const setState = (flags, state, reason) => `(window.rgbState = { flags: ${flags}, state: ${state}, reason: ${reason} }, true)`;

/** Saves a full-page screenshot. */
async function shot(page, name) {
    await sleep(300);
    const { data } = await page.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
}

async function scheme(page, value) {
    await page.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
    await sleep(200);
}

/** Screenshots in light and dark mode, as NAME-light and NAME-dark. */
async function shots(page, name) {
    await shot(page, `${name}-light`);
    await scheme(page, 'dark');
    await shot(page, `${name}-dark`);
    await scheme(page, 'light');
}

/** Evaluates expression in the RGB UI's frame. */
async function inFrame(page, expression) {
    const { frameTree } = await page.call('Page.getFrameTree');
    const find = (t) => (t.frame.url.startsWith(UI) ? t.frame : (t.childFrames ?? []).map(find).find(Boolean));
    const frame = find(frameTree);
    if (!frame) {
        return null;
    }
    const { executionContextId } = await page.call('Page.createIsolatedWorld', { frameId: frame.id });
    const r = await page.call('Runtime.evaluate', { expression, contextId: executionContextId, returnByValue: true,
        awaitPromise: true });
    return r.result.value;
}

async function frameUntil(page, expression, timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const v = await inFrame(page, expression).catch(() => null);
        if (v) return v;
        if (Date.now() > deadline) throw new Error(`timed out waiting in the frame for ${expression}`);
        await sleep(100);
    }
}

/** Types value into the number of LEDs, as a user does. */
const typeCount = (value) => `(() => { const f = ${form}.elements.count;
    f.value = ${JSON.stringify(value)}; f.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`;
/** Picks colour value for LED index in row 0 (current) or 1 (boot), as a user does. */
const pick = (row, index, value) => `(() => { const p = document.querySelectorAll('.pickers')[${row}]
    .querySelectorAll('input')[${index}];
    p.value = ${JSON.stringify(value)}; p.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`;
const sets = (page) => page.eval('JSON.stringify(mod.sets)');

/** Opens the full user interface with the RGB extension installed, on its tab, once the colours are read. */
async function open() {
    const page = await cdp.open(`${PAGE}?${new URLSearchParams({ extensions: EXTENSIONS, installed: IMAGE })}#extensions`);
    await page.call('Emulation.setDeviceMetricsOverride', { width: 900, height: 900, deviceScaleFactor: 1, mobile: false });
    await scheme(page, 'light');
    await page.until(`(c => c && !c.hidden && !c.inert)(document.querySelector('.content'))
        && [...document.querySelectorAll('nav button')].some(b => b.textContent === 'RGB')`, 15000);
    await page.eval(MODULE);
    await page.eval(STATES);
    await page.eval(`(fake.colours = [[255, 96, 0]], fake.bootColours = [[0, 64, 255]], true)`);
    await page.eval(`[...document.querySelectorAll('nav button')].find(b => b.textContent === 'RGB').click(), true`);
    await frameUntil(page, `!document.querySelector('form').hidden`, 15000);
    return page;
}

try {
    const page = await open();
    check((await page.eval(tabs)).split(',').includes('RGB'), `the RGB tab (${await page.eval(tabs)})`);

    // One LED
    const card = await inFrame(page, `[document.querySelector('.card h2').textContent,
        document.querySelector('.card .pill').hidden,
        [...document.querySelectorAll('form label > span, .colours > span:first-child')].map(l => l.firstChild.textContent).join('|'),
        [...document.querySelectorAll('.tip')].map(t => t.getAttribute('aria-label')).join('|'),
        ${form}.elements.count.value, ${form}.elements.count.inputMode, ${pickers}.join('|'),
        document.querySelectorAll('.pickers label').length,
        [...document.querySelectorAll('button')].map(b => b.textContent + (b.disabled ? '-' : '+')).join(),
        ${msg}.textContent, ${warning}.hidden]`);
    check(card.join('#') === "RGB#true#LEDs|Current colour|Boot colour#Airfrog's RGB LED plus any additional RGB LEDs"
        + ' connected to it. 1 to 64.|The colours set each time Airfrog starts.#1#numeric#'
        + '#ff6000|#0040ff#0#Set+,Set+##true', `the RGB card with one LED, read from the module and GET_RGB (${card.join('#')})`);
    const frameHeight = `document.querySelector('iframe[title="RGB"]').getBoundingClientRect().height`;
    const pageHeight = `Math.ceil(document.documentElement.getBoundingClientRect().height)`;
    await sleep(300);
    const sizes = [await page.eval(frameHeight), await inFrame(page, pageHeight),
        await inFrame(page, 'document.documentElement.scrollHeight <= innerHeight')];
    check(sizes[0] === sizes[1] && sizes[2], `the frame is as high as its page and doesn't scroll (${sizes})`);
    const colours = `[getComputedStyle(document.body).backgroundColor, getComputedStyle(document.body).color,
        getComputedStyle(document.querySelector('.card:not(.warn)')).backgroundColor]`;
    check((await inFrame(page, colours)).join() === (await page.eval(colours)).join(),
        `light: the frame's background, text and card match the Airfrog UI's (${await inFrame(page, colours)})`);
    await scheme(page, 'dark');
    const dark = await inFrame(page, colours);
    check(dark.join() === (await page.eval(colours)).join() && dark[0] === 'rgb(17, 20, 23)',
        `dark: the frame's background, text and card match the Airfrog UI's (${dark})`);
    await scheme(page, 'light');
    await shots(page, 'one-led');

    // Several LEDs
    await inFrame(page, typeCount('3'));
    const several = await inFrame(page, `[${pickers}.join('|'),
        [...document.querySelectorAll('.pickers label span')].map(s => s.textContent).join()]`);
    check(several.join('#') === '#ff6000,#000000,#000000|#0040ff,#000000,#000000#1,2,3,1,2,3',
        `3 LEDs: numbered pickers, black after GET_RGB's colours (${several.join('#')})`);
    await inFrame(page, pick(CURRENT, 1, '#00ff00'));
    await inFrame(page, pick(CURRENT, 2, '#8000ff'));
    await inFrame(page, pick(BOOT, 2, '#ffffff'));
    await shots(page, 'several-leds');
    await inFrame(page, typeCount('2'));
    await inFrame(page, typeCount('3'));
    check((await inFrame(page, `${pickers}.join('|')`)) === '#ff6000,#00ff00,#8000ff|#0040ff,#000000,#ffffff',
        'the picked colours are kept when the number of LEDs changes');

    // An invalid number of LEDs
    await inFrame(page, typeCount('65'));
    await inFrame(page, click(CURRENT));
    const invalid = await inFrame(page, `${msg}.textContent + '|' + ${msg}.className + '|'
        + document.querySelectorAll('[aria-invalid]').length`);
    check(invalid === 'Number of LEDs must be 1 to 64.|msg bad|1', `an invalid number of LEDs is marked (${invalid})`);
    check(await sets(page) === '[]', 'an invalid number of LEDs isn\'t sent');
    await shots(page, 'invalid-leds');
    await inFrame(page, typeCount('0'));
    await inFrame(page, click(BOOT));
    check(await inFrame(page, `${msg}.textContent`) === 'Number of LEDs must be 1 to 64.'
        && await sets(page) === '[]', '0 LEDs is invalid and isn\'t sent');
    await inFrame(page, typeCount('3'));

    // Set
    await inFrame(page, click(CURRENT));
    await frameUntil(page, `${msg}.textContent === 'Current colours set.'`, 5000);
    check(await inFrame(page, `${msg}.className + '|' + document.querySelectorAll('[aria-invalid]').length`)
        === 'msg ok|0', 'Current colours set.');
    check(await page.eval('JSON.stringify(fake.colours)') === '[[255,96,0],[0,255,0],[128,0,255]]'
        && await sets(page) === '[{"flags":1,"colours":[[255,96,0],[0,255,0],[128,0,255]]}]',
    'Set sends the current colours to the module with CURRENT');
    await shots(page, 'current-set');
    await inFrame(page, click(BOOT));
    await frameUntil(page, `${msg}.textContent === 'Boot colours set.'`, 5000);
    check(await page.eval('JSON.stringify(fake.bootColours)') === '[[0,64,255],[0,0,0],[255,255,255]]'
        && JSON.parse(await sets(page))[1].flags === 2, 'Set sends the boot colours to the module with BOOT');
    await shots(page, 'boot-set');
    await inFrame(page, pick(BOOT, 0, '#ff0000'));
    check(await inFrame(page, `${msg}.textContent`) === '', 'Boot colours set. clears on an edit');
    check(await page.eval('setRgbs') === 0, 'the UI doesn\'t send SET_RGB');

    // Set failures
    await page.eval('mod.status = -100');
    await inFrame(page, click(BOOT));
    await frameUntil(page, `/^Colours not set:/.test(${msg}.textContent)`, 5000);
    check(await inFrame(page, `${msg}.textContent + '|' + ${msg}.className`)
        === 'Colours not set: Airfrog settings storage full.|msg bad', 'a set completing with LIMIT');
    await shots(page, 'storage-full');
    await page.eval('mod.status = 0; mod.result = -108');
    await inFrame(page, click(CURRENT));
    await frameUntil(page, `/^Colours not set:/.test(${msg}.textContent)`, 5000);
    check(await inFrame(page, `${msg}.textContent`) === 'Colours not set: Airfrog is busy. Try again.',
        'a set the module replies to with IN_PROGRESS');
    await page.eval('mod.result = 0; mod.silent = true');
    await inFrame(page, click(CURRENT));
    await frameUntil(page, `[...document.querySelectorAll('button')].every(b => b.disabled)`, 2000);
    check(true, 'Set is disabled while a set runs');
    await frameUntil(page, `/^Colours not set:/.test(${msg}.textContent)`, 10000);
    check(await inFrame(page, `${msg}.textContent`) === 'Colours not set: No response from Airfrog.',
        'a set without a notification');
    await page.eval('mod.silent = false');

    // The number of LEDs and the colours read again after Airfrog reconnects and the UI reloads
    await inFrame(page, `document.body.dataset.before = '1', true`);
    await page.eval('window.fake.closeAll(1001), true');
    await frameUntil(page, `!document.body.dataset.before && !document.querySelector('form').hidden`, 20000);
    const again = await inFrame(page, `[${form}.elements.count.value, ${pickers}.join('|')]`);
    check(again.join('#') === '3##ff6000,#00ff00,#8000ff|#0040ff,#000000,#ffffff',
        `after a reconnect: the module's number of LEDs and GET_RGB's colours (${again.join('#')})`);

    // A failed command reads the module's state: stopped, it crashed
    await page.eval(setState(0, 2, 2));
    await page.eval('delete window.fake.config.modules.rgb, true');
    await inFrame(page, click(CURRENT));
    await frameUntil(page, `!${warning}.hidden`, 5000);
    const stopped = await inFrame(page, `[${warning}.textContent, ${form}.hidden, ${msg}.textContent]`);
    check(stopped.join('|') === 'RGB extension crashed. Restart Airfrog.|true|',
        `after a failed command: the reason's warning and the controls hidden (${stopped.join('|')})`);
    await shots(page, 'stopped');

    // The state read every 10 s, without a command: running again, timed out, then another WAMR version
    await page.eval(MODULE);
    await page.eval(setState(0, 1, 0));
    await frameUntil(page, `${warning}.hidden && !${form}.hidden`, 15000);
    check(true, 'the state read every 10 s displays the controls again');
    await page.eval(setState(0, 2, 1));
    await frameUntil(page, `!${warning}.hidden`, 15000);
    check(await inFrame(page, `${warning}.textContent`) === 'RGB extension timed out. Restart Airfrog.',
        'the state read every 10 s: timed out');
    await page.eval(setState(2, 3, 4));
    await frameUntil(page, `/Install from file/.test(${warning}.textContent)`, 15000);
    check(await inFrame(page, `${warning}.textContent`)
        === 'RGB extension built for another Airfrog firmware. Select Install from file in the Extensions tab.',
    'the state read every 10 s: another WAMR version, unsigned');

    // Airfrog closes the extension UI's connection alone.
    await page.eval(setState(0, 1, 0));
    await frameUntil(page, `${warning}.hidden`, 15000);
    await page.eval('[...window.fake.sessions].at(-1).close(1006), true');
    await frameUntil(page, `${msg}.className === 'msg bad'`, 5000);
    const lost = await inFrame(page, `${msg}.textContent + '|' + [...document.querySelectorAll('button')]
        .filter(b => b.offsetParent && !b.disabled).length`);
    check(/\.\|0$/.test(lost) && lost.length > 4, `the connection's close is displayed and every Set disabled (${lost})`);
    await shots(page, 'connection-closed');

    // Outside the Airfrog UI
    const alone = await cdp.open(UI);
    await alone.until(`/Open this extension from its tab in the Airfrog UI\\./.test(document.body.innerText)`, 15000);
    check(await alone.eval(`document.querySelector('form').hidden`), 'outside the Airfrog UI: its message, no controls');
    await alone.call('Emulation.setDeviceMetricsOverride', { width: 720, height: 500, deviceScaleFactor: 1, mobile: false });
    await shots(alone, 'outside-airfrog-ui');

    for (const p of [page, alone]) {
        const errors = p.console.filter(l => l.startsWith('EXCEPTION'));
        check(errors.length === 0, `no exceptions (${errors.join(' | ')})`);
    }
} catch (e) {
    failures++;
    process.stdout.write(`FAIL ${e.message}\n`);
} finally {
    cdp.close();
    chrome.kill();
    server.kill();
    for (const s of [ui, sites]) {
        s.close();
        s.closeAllConnections?.();
    }
    await sleep(300);
    fs.rmSync(tmp, { recursive: true, force: true });
}
process.stdout.write(failures ? `${failures} FAILED\n` : 'all passed\n');
process.exit(failures ? 1 : 0);
