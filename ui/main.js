// Copyright (C) 2026 Piers Finlayson <piers@piers.rocks>
//
// MIT License

// The RGB UI, in the Airfrog UI's RGB tab. The current and boot colours are
// read with GET_RGB. A command to the RGB module contains nothing, to read
// the number of LEDs, or flags, count and colours in SET_RGB's layout, to set
// the colours. The reply contains the number of LEDs and the result,
// afx_rgb_set()'s for a set, and the module notifies the set's completion
// status. Replies and
// notifications are little-endian 32-bit values.

import {
    Airfrog, Command, ERROR_INTERNAL_ERROR, ERROR_OUT_OF_RANGE, ERRORS, ExtensionFlag, RgbFlag, SETTINGS, WasmReason,
    WasmState, addStyle, decodeRgb, dom, encodeSetRgb,
} from './deps.js';
import { RGB } from './messages.js';

const { button, card, field, h, input, message, showErrors, tip } = dom;

const COMMAND_MS = 2000;
/** How long a set may take to complete after the module's reply. */
const SET_MS = 5000;
/** How often the module's state is read again. */
const STATE_MS = 10000;
const REPLY_LEN = 8;
const BLACK = '#000000';

/** The failure text for each result, an afx_err_t. */
const RESULTS = {
    [-ERROR_OUT_OF_RANGE]: SETTINGS.INVALID_VALUE,
    [-100]: RGB.STORAGE_FULL,
    [-103]: RGB.NO_MEMORY,
    [-108]: RGB.IN_PROGRESS,
};

/** The warning for each GET_EXTENSIONS reason. */
const REASONS = {
    [WasmReason.TIMED_OUT]: RGB.TIMED_OUT,
    [WasmReason.CRASHED]: RGB.CRASHED,
    [WasmReason.NOT_ENOUGH_MEMORY]: RGB.NOT_ENOUGH_MEMORY,
    [WasmReason.OTHER_WAMR_VERSION]: RGB.OTHER_WAMR,
    [WasmReason.INCOMPATIBLE_FIRMWARE]: RGB.INCOMPATIBLE,
};

let airfrog = null;
let rgb = null;
/** This extension's name, found from its metadata's UI address */
let name = null;
/** Whether the number of LEDs and the colours have been read */
let loaded = false;
let maxCount = 0;
/** The pickers' colours, as #rrggbb, by LED */
const current = [];
const boot = [];
let busy = false;

const warning = h('section', { class: 'card warn', role: 'status', hidden: true });
const count = input('count', { inputMode: 'numeric', oninput: () => {
    const n = parseCount(count.value);
    if (n !== null) {
        showPickers(n);
    }
} });
const currentPickers = h('span', { class: 'pickers' });
const bootPickers = h('span', { class: 'pickers' });
const currentSet = button(RGB.SET, () => set(RgbFlag.CURRENT), { class: 'primary' });
const bootSet = button(RGB.SET, () => set(RgbFlag.BOOT), { class: 'primary' });
const msg = message();
/** The LEDs field. read() adds its tooltip, which has GET_RGB's maximum. */
const ledsField = field(RGB.LEDS, count);
const form = h('form', { hidden: true, onsubmit: (e) => e.preventDefault(),
    oninput: () => msg.className === 'msg ok' && msg.say('') },
    ledsField,
    colours(RGB.CURRENT, null, currentPickers, currentSet),
    colours(RGB.BOOT, RGB.BOOT_TIP, bootPickers, bootSet));
const rgbCard = card(RGB.TITLE, null, form, msg);

/** A labelled row of colour pickers and its Set button. */
function colours(label, help, pickers, setButton) {
    return h('div', { class: 'colours', role: 'group', 'aria-label': label }, h('span', {}, label, help ? tip(help) : null),
        h('span', { class: 'row' }, pickers, setButton));
}

function connected() {
    return Boolean(airfrog) && !airfrog.isClosed();
}

function render() {
    for (const b of [currentSet, bootSet]) {
        b.disabled = busy || !connected();
    }
}

/** The number of LEDs in text, or null for one outside 1 to maxCount. */
function parseCount(text) {
    const t = text.trim();
    const v = /^\d{1,5}$/.test(t) ? Number(t) : 0;
    return v >= 1 && v <= maxCount ? v : null;
}

function toHex({ red, green, blue }) {
    return `#${[red, green, blue].map(v => v.toString(16).padStart(2, '0')).join('')}`;
}

function fromHex(hex) {
    const v = parseInt(hex.slice(1), 16);
    return { red: v >> 16, green: (v >> 8) & 0xff, blue: v & 0xff };
}

/** A picker for each of n LEDs, numbered when there are several. */
function showPickers(n) {
    for (const [pickers, list] of [[currentPickers, current], [bootPickers, boot]]) {
        pickers.replaceChildren(...Array.from({ length: n }, (_, i) => {
            const picker = h('input', { type: 'color', value: list[i] ?? BLACK,
                oninput: () => { list[i] = picker.value; } });
            return n > 1 ? h('label', {}, picker, h('span', {}, String(i + 1))) : picker;
        }));
    }
}

/** The number of LEDs and the result in a reply. Throws for a reply too short for them. */
function decode(reply) {
    if (reply.length < REPLY_LEN) {
        throw new Error(RGB.UNRECOGNISED_REPLY);
    }
    const v = new DataView(reply.buffer, reply.byteOffset, REPLY_LEN);
    return { leds: v.getUint32(0, true), result: v.getInt32(4, true) };
}

/** Throws for an afx_err_t other than AFX_OK. */
function check(result) {
    if (result !== 0) {
        throw new Error(RESULTS[result] ?? ERRORS.CODE(ERROR_INTERNAL_ERROR));
    }
}

/**
 * The module's next notification, the completion status of a set. Fails
 * when none arrives within timeoutMs. cancel() stops the wait.
 */
function nextNotification(timeoutMs) {
    let cancel = null;
    const status = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            cancel();
            reject(new Error(ERRORS.TIMEOUT()));
        }, timeoutMs);
        const notified = (e) => {
            cancel();
            if (e.detail.length < 4) {
                reject(new Error(RGB.UNRECOGNISED_REPLY));
            } else {
                resolve(new DataView(e.detail.buffer, e.detail.byteOffset, 4).getInt32(0, true));
            }
        };
        cancel = () => {
            clearTimeout(timer);
            rgb.removeEventListener('notify', notified);
        };
        rgb.addEventListener('notify', notified);
    });
    // A rejection after a failed command isn't awaited.
    status.catch(() => {});
    return { status, cancel };
}

/**
 * This extension's GET_EXTENSIONS entry. The extension is the one whose
 * metadata has this page's address as its UI.
 */
async function ownEntry() {
    const entries = await airfrog.getExtensions();
    for (const entry of name ? [] : entries) {
        const metadata = await airfrog.getExtensionMetadata(entry.name).catch(() => null);
        if (metadata?.ui && new URL(metadata.ui).href === location.href) {
            name = entry.name;
            break;
        }
    }
    return entries.find(x => x.name === name) ?? null;
}

/**
 * Reads the module's state with GET_EXTENSIONS and displays it. Reads the
 * number of LEDs and the colours too when the module runs and they haven't
 * been read, unless readColours is false.
 */
async function readState(readColours = true) {
    if (!connected()) {
        return;
    }
    let entry;
    try {
        entry = await ownEntry();
    } catch (e) {
        return;
    }
    if (!entry) {
        return;
    }
    const running = entry.wasmState === WasmState.RUNNING;
    const unsigned = entry.flags & ExtensionFlag.UNSIGNED;
    warning.textContent = unsigned && entry.wasmReason === WasmReason.OTHER_WAMR_VERSION
        ? RGB.OTHER_WAMR_UNSIGNED : REASONS[entry.wasmReason] ?? RGB.RESTART;
    warning.hidden = running;
    form.hidden = !running || !loaded;
    if (running && !loaded && readColours) {
        await read();
    }
}

/** The text for a command's failure, after reading the module's state. */
async function failed(e, failure) {
    await readState(false);
    return e.code === 'NOT_RUNNING' ? '' : `${failure} ${e.message}`;
}

/** Reads the number of LEDs from the module and the colours with GET_RGB, and displays them. */
async function read() {
    try {
        const { leds } = decode(await rgb.command(new Uint8Array(0), COMMAND_MS));
        const state = decodeRgb(await airfrog.airfrogCmd(Command.GET_RGB, new Uint8Array(0), COMMAND_MS));
        if (!state) {
            throw new Error(ERRORS.INVALID_MESSAGE());
        }
        maxCount = state.maxCount;
        ledsField.firstChild.replaceChildren(RGB.LEDS, tip(RGB.LEDS_TIP(maxCount)));
        current.splice(0, Infinity, ...state.colours.map(toHex));
        boot.splice(0, Infinity, ...state.bootColours.map(toHex));
        count.value = String(leds);
        showPickers(leds);
        loaded = true;
        form.hidden = false;
        msg.say('');
    } catch (e) {
        msg.say(await failed(e, RGB.READ_FAILED), 'bad');
    }
}

/** Sends the current or boot colours, flag, for the number of LEDs entered. */
async function set(flag) {
    const n = parseCount(count.value);
    if (!showErrors(form, msg, n === null ? [{ field: 'count', message: RGB.INVALID_LEDS(maxCount) }] : [])) {
        return;
    }
    const list = flag === RgbFlag.CURRENT ? current : boot;
    const colours = Array.from({ length: n }, (_, i) => fromHex(list[i] ?? BLACK));
    busy = true;
    render();
    const done = nextNotification(SET_MS);
    try {
        check(decode(await rgb.command(encodeSetRgb({ flags: flag, colours }), COMMAND_MS)).result);
        check(await done.status);
        msg.say(flag === RgbFlag.CURRENT ? RGB.CURRENT_SET : RGB.BOOT_SET, 'ok');
    } catch (e) {
        done.cancel();
        msg.say(await failed(e, RGB.SET_FAILED), 'bad');
    } finally {
        busy = false;
        render();
    }
}

addStyle();
document.title = RGB.TITLE;
document.body.replaceChildren(warning, rgbCard);
render();
try {
    airfrog = await Airfrog.connectExtension();
    const poll = setInterval(() => readState(), STATE_MS);
    airfrog.addEventListener('close', (e) => {
        clearInterval(poll);
        msg.say(e.detail.message, 'bad');
        render();
    });
    rgb = airfrog.extension();
    render();
    await readState();
    if (!name) {
        await read();
    }
} catch (e) {
    msg.say(e.message, 'bad');
}
