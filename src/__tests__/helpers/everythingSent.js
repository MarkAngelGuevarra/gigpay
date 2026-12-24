import http from 'node:http';
import https from 'node:https';
import { vi } from 'vitest';
import { StrKey } from '@stellar/stellar-sdk';

// Records everything a page can send out of its tab, and lets none of it reach a real network (Sprint 2 D2).

const asText = async (value) => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (value instanceof URLSearchParams) return value.toString();
  if (typeof FormData !== 'undefined' && value instanceof FormData) {
    return (await Promise.all([...value.entries()].map(async ([key, entry]) => `${key}=${await asText(entry)}`))).join('&');
  }
  if (typeof value.arrayBuffer === 'function') return asText(await value.arrayBuffer());
  // By tag, not instanceof: jsdom and Node each have their own ArrayBuffer.
  if (Object.prototype.toString.call(value) === '[object ArrayBuffer]' || ArrayBuffer.isView(value)) {
    const bytes = Buffer.from(value.buffer || value, value.byteOffset || 0, value.byteLength);
    return `${bytes.toString('latin1')}\n${bytes.toString('utf8')}`;
  }
  return JSON.stringify(value);
};

const decoded = (text) => {
  try {
    return decodeURIComponent(text.replaceAll('+', ' '));
  } catch {
    return '';
  }
};

/** Starts recording. `respond({ url, method, headers, body })` answers fetch; every other way out is only recorded. */
export const recordEverythingSent = (respond) => {
  const sent = [];
  const pending = [];
  const record = (channel, ...parts) => {
    const entry = { channel, text: '' };
    sent.push(entry);
    const done = Promise.all(parts.map(asText)).then((texts) => {
      const text = texts.join('\n');
      entry.text = `${text}\n${decoded(text)}`;
    });
    pending.push(done);
    return done;
  };

  vi.stubGlobal('fetch', async (input, init = {}) => {
    const isRequest = typeof input === 'object' && typeof input.url === 'string';
    const url = isRequest ? input.url : String(input);
    const method = (init.method || (isRequest && input.method) || 'GET').toUpperCase();
    const headers = Object.fromEntries(new Headers(init.headers || (isRequest ? input.headers : undefined)));
    const rawBody = init.body ?? (isRequest ? await input.clone().arrayBuffer() : null);
    await record('fetch', `${method} ${url}`, headers, rawBody);
    return respond({ url: new URL(url, window.location.href), method, headers, body: await asText(rawBody) });
  });

  class RecordedXhr {
    open(method, url) { record('xhr', `${method} ${url}`); }
    setRequestHeader(name, value) { record('xhr', `${name}: ${value}`); }
    send(body) { record('xhr', body); }
    addEventListener() {}
    abort() {}
  }
  vi.stubGlobal('XMLHttpRequest', RecordedXhr);

  class RecordedSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 0;
    constructor(url, protocols) {
      record('websocket', String(url), protocols);
      setTimeout(() => {
        this.readyState = 1;
        this.onopen?.({});
      }, 0);
    }
    send(data) { record('websocket', data); }
    addEventListener() {}
    removeEventListener() {}
    close() { this.readyState = 3; }
  }
  vi.stubGlobal('WebSocket', RecordedSocket);

  vi.stubGlobal('EventSource', class {
    constructor(url) { record('eventsource', String(url)); }
    addEventListener() {}
    close() {}
  });

  vi.stubGlobal('BroadcastChannel', class {
    postMessage(message) { record('other tabs', message); }
    addEventListener() {}
    removeEventListener() {}
    close() {}
  });

  const undo = [];
  const replace = (target, name, value) => {
    const original = Object.getOwnPropertyDescriptor(target, name);
    Object.defineProperty(target, name, { value, configurable: true, writable: true });
    undo.push(() => (original ? Object.defineProperty(target, name, original) : delete target[name]));
  };
  replace(navigator, 'sendBeacon', (url, data) => { record('beacon', String(url), data); return true; });
  replace(navigator, 'share', async (data) => { await record('share', data); });
  replace(window, 'postMessage', (message) => { record('other windows', message); });
  replace(window, 'open', (url) => { record('new window', String(url)); return null; });
  replace(HTMLFormElement.prototype, 'submit', function submit() { record('form', this.action, new FormData(this)); });
  const imageSource = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  Object.defineProperty(HTMLImageElement.prototype, 'src', { ...imageSource, set(url) { record('image', String(url)); } });
  undo.push(() => Object.defineProperty(HTMLImageElement.prototype, 'src', imageSource));
  for (const [name, transport] of [['http', http], ['https', https]]) {
    vi.spyOn(transport, 'request').mockImplementation((...args) => {
      record(name, args.map((arg) => (typeof arg === 'function' ? '' : arg)));
      throw new Error(`The no-secret-key check blocked a direct ${name} request`);
    });
  }

  return {
    sent,
    settled: () => Promise.all(pending),
    restore: () => undo.reverse().forEach((step) => step()),
  };
};

// Base64 of the same bytes looks different depending on where they start, so each of the three positions is searched.
const base64Forms = (bytes) => [0, 1, 2].flatMap((offset) => {
  const text = Buffer.concat([Buffer.alloc(offset), bytes]).toString('base64').replaceAll('=', '');
  const core = text.slice(offset === 0 ? 0 : offset + 1, -2);
  return [core, core.replaceAll('+', '-').replaceAll('/', '_')];
});
const bytesForms = (bytes) => [
  bytes.toString('hex'),
  bytes.toString('hex').toUpperCase(),
  bytes.toString('latin1'),
  [...bytes].join(','),
  ...base64Forms(bytes),
];

/** Every form in which a secret key could travel: the S... text and the raw key bytes, plain or encoded. */
export const secretKeyForms = (secretKey) => [
  secretKey,
  ...bytesForms(Buffer.from(secretKey, 'utf8')),
  ...bytesForms(Buffer.from(StrKey.decodeEd25519SecretSeed(secretKey))),
];
export const textForms = (text) => [text, JSON.stringify(text).slice(1, -1), ...bytesForms(Buffer.from(text, 'utf8'))];

/** Returns one line per message that carries any of the named private values. */
export const findLeaks = (sent, privateValues) =>
  sent.flatMap(({ channel, text }) =>
    Object.entries(privateValues)
      .filter(([, forms]) => forms.some((form) => text.includes(form)))
      .map(([name]) => `${name} sent by ${channel}`));
