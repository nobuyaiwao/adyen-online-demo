import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { createApp } from "../../server.js";

class Element {
    constructor(value = "") {
        this.value = value;
        this.style = {};
        this.hidden = false;
        this.disabled = false;
        this.textContent = "";
        this.children = [];
        this.listeners = {};
    }

    addEventListener(type, listener) {
        this.listeners[type] = listener;
    }

    appendChild(child) {
        this.children.push(child);
    }

    async click() {
        if (!this.disabled) await this.listeners.click?.();
    }

    remove() {}
}

let moduleId = 0;

async function setup(t, search = "", overrides = {}) {
    const elements = Object.fromEntries([
        "reference", "returnUrl", "start-payment", "payment-status", "retry-details",
        "countryCode", "currency", "amount", "nativeThreeDS", "shopperReference",
        "shopperEmail", "recurringProcessingModel", "challengeWindowSize",
        "card-container", "state-container", "payments-container"
    ].map(id => [id, new Element()]));
    elements.amount.value = "100";
    elements.nativeThreeDS.checked = true;
    elements["retry-details"].hidden = true;
    const inputs = new Element();
    const payment = new Element();
    const domListeners = [];
    const calls = [];
    const responses = {
        "/api/config": { clientKey: "test_fixture", environment: "test" },
        "/api/paymentMethods": { paymentMethods: [{ type: "scheme" }] },
        "/api/payments": { resultCode: "Authorised" },
        "/api/payments/details": { resultCode: "Authorised" },
        ...overrides
    };
    let checkoutOptions;
    let card;
    let task;
    let validated = false;
    const actions = [];
    const browserData = {
        paymentMethod: { type: "scheme", encryptedCardNumber: "synthetic-test-data" },
        browserInfo: { userAgent: "test-browser" },
        origin: "https://example.test"
    };

    function sdkActions() {
        return {
            resolve(result) {
                if (result.action) card.handleAction(result.action);
                else if (result.resultCode === "Refused") checkoutOptions.onPaymentFailed(result);
                else checkoutOptions.onPaymentCompleted(result);
            },
            reject() {
                checkoutOptions.onPaymentFailed();
            }
        };
    }

    class CustomCard {
        constructor(checkout, options) {
            card = this;
            this.options = options;
            this.isValid = true;
        }

        mount() { return this; }
        unmount() {}

        submit() {
            if (!this.isValid) {
                validated = true;
                return;
            }
            task = checkoutOptions.onSubmit({ data: browserData }, this, sdkActions());
        }

        handleAction(action) {
            actions.push(action);
        }
    }

    const globals = {
        document: {
            addEventListener: (type, listener) => domListeners.push(listener),
            querySelectorAll: () => [],
            getElementById: id => elements[id],
            querySelector: selector => ({
                ".input-container": inputs,
                ".payment-method": payment,
                "#card-container": elements["card-container"]
            })[selector],
            createElement: () => new Element()
        },
        window: {
            location: { origin: "https://example.test", search },
            AdyenWeb: {
                AdyenCheckout: async options => {
                    checkoutOptions = options;
                    return {};
                },
                CustomCard
            }
        },
        fetch: async (url, options) => {
            calls.push({ url, data: options?.body && JSON.parse(options.body) });
            const response = await responses[url];
            if (response instanceof Error) throw response;
            return { ok: true, json: async () => response };
        }
    };
    for (const [key, value] of Object.entries(globals)) {
        const previous = Object.getOwnPropertyDescriptor(globalThis, key);
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        t.after(() => {
            if (previous) Object.defineProperty(globalThis, key, previous);
            else delete globalThis[key];
        });
    }

    await import(`./securedfields.js?test=${moduleId++}`);
    for (const listener of domListeners) await listener();

    return {
        elements, inputs, payment, calls, responses, actions, browserData,
        get card() { return card; },
        get validated() { return validated; },
        start: () => elements["start-payment"].click(),
        async pay() {
            await payment.children[0].click();
            await task;
        },
        details: data => checkoutOptions.onAdditionalDetails({ data }, card, sdkActions())
    };
}

test("v6 initialization submits formatted card and browser data", async t => {
    const page = await setup(t);
    await page.start();
    assert.ok(page.card);
    assert.equal(page.card.options.challengeWindowSize, "02");
    assert.equal(typeof page.card.options.onValidationError, "function");
    await page.pay();
    const request = page.calls.find(call => call.url === "/api/payments").data;
    assert.deepEqual(request.paymentMethod, page.browserData.paymentMethod);
    assert.deepEqual(request.browserInfo, page.browserData.browserInfo);
    assert.equal(request.origin, page.browserData.origin);
    assert.match(request.returnUrl, /\/securedfields\/index\.html$/);
    assert.match(page.elements["payment-status"].textContent, /Authorised/);
});

test("invalid cards show validation without making a payment", async t => {
    const page = await setup(t);
    await page.start();
    page.card.isValid = false;
    await page.pay();
    assert.equal(page.validated, true);
    assert.equal(page.calls.some(call => call.url === "/api/payments"), false);
});

test("payment API errors preserve the form and allow retry", async t => {
    const page = await setup(t);
    await page.start();
    page.responses["/api/payments"] = { error: "Payment failed" };
    await page.pay();
    assert.equal(page.elements["payment-status"].textContent, "Payment failed");
    assert.equal(page.payment.hidden, false);
    assert.equal(page.payment.children[0].disabled, false);
    page.responses["/api/payments"] = { resultCode: "Authorised" };
    await page.pay();
    assert.match(page.elements["payment-status"].textContent, /Authorised/);
});

test("missing result codes are errors and refused payments are final results", async t => {
    const page = await setup(t);
    await page.start();
    page.responses["/api/payments"] = {};
    await page.pay();
    assert.match(page.elements["payment-status"].textContent, /missing a result code/);
    assert.equal(page.payment.hidden, false);
    page.responses["/api/payments"] = { resultCode: "Refused" };
    await page.pay();
    assert.match(page.elements["payment-status"].textContent, /Refused/);
});

test("3DS forwards actions and unchanged details, including retry", async t => {
    const page = await setup(t);
    await page.start();
    const fingerprint = { type: "threeDS2", subtype: "fingerprint" };
    const challenge = { type: "threeDS2", subtype: "challenge" };
    page.responses["/api/payments"] = { resultCode: "IdentifyShopper", action: fingerprint };
    await page.pay();
    assert.deepEqual(page.actions, [fingerprint]);
    const data = { details: { threeDSResult: "synthetic+/=%25" }, paymentData: "synthetic-payment-data" };
    page.responses["/api/payments/details"] = { error: "Details failed" };
    await page.details(data);
    assert.equal(page.elements["retry-details"].hidden, false);
    page.responses["/api/payments/details"] = { resultCode: "ChallengeShopper", action: challenge };
    await page.elements["retry-details"].click();
    assert.deepEqual(page.actions, [fingerprint, challenge]);
    page.responses["/api/payments/details"] = { resultCode: "Authorised" };
    await page.details(data);
    assert.match(page.elements["payment-status"].textContent, /Authorised/);
    const detailsCalls = page.calls.filter(call => call.url === "/api/payments/details");
    assert.equal(detailsCalls.length, 3);
    detailsCalls.forEach(call => assert.deepEqual(call.data, data));
    assert.equal(page.calls.filter(call => call.url === "/api/payments").length, 1);
});

test("redirect return verifies its token automatically without a new payment", async t => {
    const token = "synthetic+/=%25";
    const page = await setup(t, `?redirectResult=${encodeURIComponent(token)}`);
    assert.deepEqual(page.calls.find(call => call.url === "/api/payments/details").data, {
        details: { redirectResult: token }
    });
    assert.equal(page.calls.some(call => call.url === "/api/payments"), false);
    assert.equal(page.calls.some(call => call.url === "/api/paymentMethods"), false);
    assert.match(page.elements["payment-status"].textContent, /Authorised/);
});

test("failed redirect verification retries only the unchanged details request", async t => {
    const token = "synthetic+/=%25";
    const page = await setup(t, `?redirectResult=${encodeURIComponent(token)}`, {
        "/api/payments/details": { error: "Verification failed" }
    });
    assert.equal(page.elements["retry-details"].hidden, false);
    assert.equal(page.payment.children[0].hidden, true);
    page.responses["/api/payments/details"] = { resultCode: "Authorised" };
    await page.elements["retry-details"].click();
    const requests = page.calls.filter(call => call.url === "/api/payments/details");
    assert.equal(requests.length, 2);
    requests.forEach(call => assert.deepEqual(call.data, { details: { redirectResult: token } }));
    assert.equal(page.calls.some(call => call.url === "/api/payments"), false);
    assert.match(page.elements["payment-status"].textContent, /Authorised/);
});

test("duplicate clicks and Enter do not submit concurrent payments", async t => {
    const page = await setup(t);
    await page.start();
    let finish;
    page.responses["/api/payments"] = new Promise(resolve => { finish = resolve; });
    const first = page.pay();
    await page.payment.children[0].click();
    await page.card.options.onEnterKeyPressed();
    assert.equal(page.calls.filter(call => call.url === "/api/payments").length, 1);
    finish({ resultCode: "Authorised" });
    await first;
    assert.match(page.elements["payment-status"].textContent, /Authorised/);
});

test("initialization failure and invalid amounts can be corrected", async t => {
    const page = await setup(t);
    page.elements.amount.value = "-1";
    await page.start();
    assert.equal(page.calls.length, 0);
    assert.equal(page.elements["start-payment"].disabled, false);
    page.elements.amount.value = "100";
    page.responses["/api/config"] = null;
    await page.start();
    assert.match(page.elements["payment-status"].textContent, /configuration/);
    assert.equal(page.inputs.style.display, "");
    page.responses["/api/config"] = { clientKey: "test_fixture", environment: "test" };
    await page.start();
    assert.ok(page.card);
});

test("local page assets resolve through the static server", async t => {
    const app = createApp();
    await new Promise(resolve => app.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise(resolve => app.close(resolve)));
    const base = `http://127.0.0.1:${app.address().port}`;
    const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
    const assets = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)]
        .map(match => match[1]).filter(path => !path.startsWith("https:"));
    assert.ok(assets.includes("./securedfields.js"));
    assert.ok(assets.includes("./customcards.style.css"));
    for (const asset of assets) {
        const response = await fetch(new URL(asset, `${base}/securedfields/index.html`));
        assert.equal(response.status, 200, asset);
        await response.arrayBuffer();
    }
});

async function runFingerprintScript(dfDo) {
    const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
    assert.match(html, /<input type="hidden" name="deviceFingerPrint" id="dfvalue">/);
    assert.match(html, /<script src="https:\/\/live\.adyen\.com\/hpp\/js\/df\.js\?v=20240111"><\/script>/);
    const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
        .find(match => match[1].includes('window.dfDo("dfvalue")'))?.[1];
    assert.ok(script, "device fingerprint initializer is present");
    const field = { value: "" };
    const logs = [];
    const warnings = [];
    const timers = [];
    let now = 0;
    runInNewContext(script, {
        window: {
            dfDo: dfDo && (id => {
                assert.equal(id, "dfvalue");
                dfDo(field);
            }),
            setTimeout: (callback, delay) => timers.push({ callback, delay })
        },
        document: {
            getElementById: id => {
                assert.equal(id, "dfvalue");
                return field;
            }
        },
        Date: { now: () => now },
        console: {
            log: (...args) => logs.push(args),
            warn: message => warnings.push(message)
        }
    });
    return {
        field, logs, warnings, timers,
        tick() {
            const timer = timers.shift();
            assert.ok(timer, "a retry is scheduled");
            now += timer.delay;
            timer.callback();
        }
    };
}

test("legacy device fingerprint logs once after asynchronous collection", async () => {
    const page = await runFingerprintScript(() => {});
    assert.equal(page.logs.length, 0);
    page.tick();
    assert.equal(page.logs.length, 0);
    page.field.value = "synthetic-device-fingerprint";
    page.tick();
    assert.deepEqual(page.logs, [["Device fingerprint (df.js):", "synthetic-device-fingerprint"]]);
    assert.equal(page.timers.length, 0);
    assert.equal(page.warnings.length, 0);
});

test("legacy device fingerprint handles missing scripts and collection failures", async () => {
    const unavailable = await runFingerprintScript();
    assert.match(unavailable.warnings[0], /script unavailable/);
    assert.equal(unavailable.timers.length, 0);
    const failed = await runFingerprintScript(() => { throw new Error("Blocked"); });
    assert.match(failed.warnings[0], /collection failed/);
    assert.equal(failed.timers.length, 0);
});

test("legacy device fingerprint stops waiting after ten seconds", async () => {
    const page = await runFingerprintScript(() => {});
    for (let attempt = 0; attempt < 100; attempt++) page.tick();
    assert.equal(page.logs.length, 0);
    assert.match(page.warnings[0], /collection timed out/);
    assert.equal(page.timers.length, 0);
});
