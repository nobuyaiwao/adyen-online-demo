import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createApp } from "../../server.js";

class Element {
    constructor(tag = "div") {
        this.tag = tag;
        this.hidden = false;
        this.disabled = false;
        this.textContent = "";
        this.className = "";
        this.children = [];
        this.attributes = {};
        this.listeners = {};
        const classes = new Set();
        this.classList = {
            toggle: (name, force) => (force ? classes.add(name) : classes.delete(name)),
            contains: name => classes.has(name)
        };
    }

    addEventListener(type, listener) {
        this.listeners[type] = listener;
    }

    appendChild(child) {
        this.children.push(child);
    }

    replaceChildren(...children) {
        this.children = children;
    }

    setAttribute(name, value) {
        this.attributes[name] = value;
    }

    async click() {
        if (!this.disabled) await this.listeners.click?.();
    }
}

const FIELDS = ["encryptedCardNumber", "encryptedExpiryDate", "encryptedSecurityCode"];
const IDS = [
    "card-form", "pay-button", "payment-status", "restart", "brand-logo", "dual-brand", "cvc-label",
    ...FIELDS.flatMap(field => [`field-${field}`, `error-${field}`])
];

const ORIGINAL_GLOBALS = Object.fromEntries(
    ["document", "window", "fetch"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
);

let moduleId = 0;

async function setup(t, { search = "", overrides = {} } = {}) {
    const elements = Object.fromEntries(IDS.map(id => [id, new Element()]));
    elements["pay-button"].disabled = true;
    elements.restart.hidden = true;
    elements["dual-brand"].hidden = true;
    const domListeners = [];
    const calls = [];
    const responses = {
        "/api/config": { clientKey: "test_fixture", environment: "test" },
        "/api/paymentMethods": { paymentMethods: [{ type: "scheme", brands: ["visa", "mc", "cartebancaire"] }] },
        "/api/payments": { resultCode: "Authorised" },
        "/api/payments/details": { resultCode: "Authorised" },
        ...overrides
    };
    const browserData = {
        paymentMethod: { type: "scheme", encryptedCardNumber: "synthetic-test-data" },
        browserInfo: { userAgent: "test-browser" },
        riskData: { clientData: "synthetic-risk-data" },
        origin: "https://example.test"
    };
    let checkoutOptions;
    let card;
    let task;
    const actions = [];

    // Mirrors Adyen Web v6: resolve() routes actions and final results; reject() ends quietly.
    function sdkActions() {
        return {
            resolve(result) {
                if (result.action) card.handleAction(result.action);
                else if (["Refused", "Cancelled", "Error"].includes(result.resultCode)) checkoutOptions.onPaymentFailed(result);
                else checkoutOptions.onPaymentCompleted(result);
            },
            reject() {}
        };
    }

    class CustomCard {
        constructor(checkout, options) {
            card = this;
            this.options = options;
            this.isValid = true;
            this.validationShown = false;
            this.selectedBrands = [];
        }

        mount(selector) {
            this.mountedAt = selector;
            return this;
        }

        submit() {
            if (!this.isValid) {
                this.validationShown = true;
                return;
            }
            task = checkoutOptions.onSubmit({ data: browserData, isValid: true }, this, sdkActions());
        }

        handleAction(action) {
            actions.push(action);
        }

        dualBrandingChangeHandler(brand) {
            this.selectedBrands.push(brand);
        }
    }

    const globals = {
        document: {
            addEventListener: (type, listener) => domListeners.push(listener),
            querySelectorAll: () => [],
            getElementById: id => elements[id],
            createElement: tag => new Element(tag)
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
            return { ok: true, json: async () => response };
        }
    };
    for (const [key, value] of Object.entries(globals)) {
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        t.after(() => {
            const previous = ORIGINAL_GLOBALS[key];
            if (previous) Object.defineProperty(globalThis, key, previous);
            else delete globalThis[key];
        });
    }

    await import(`./custom-card-min.js?test=${moduleId++}`);
    for (const listener of domListeners) await listener();

    const payButton = elements["pay-button"];
    return {
        elements, calls, responses, actions, browserData, payButton,
        get card() { return card; },
        get checkoutOptions() { return checkoutOptions; },
        status: () => elements["payment-status"].textContent,
        ready: () => card.options.onConfigSuccess({}),
        async pay() {
            task = undefined;
            await payButton.click();
            await task;
        },
        details: data => checkoutOptions.onAdditionalDetails({ data }, card, sdkActions()),
        paymentCalls: () => calls.filter(call => call.url === "/api/payments")
    };
}

test("mounts with brands from /paymentMethods and submits full state.data on Pay", async t => {
    const page = await setup(t);
    assert.deepEqual(page.calls.find(call => call.url === "/api/paymentMethods").data, {
        countryCode: "JP",
        amount: { currency: "JPY", value: 1000 },
        channel: "Web"
    });
    assert.equal(page.card.mountedAt, "#customCard-container");
    assert.deepEqual(page.card.options.brands, ["visa", "mc", "cartebancaire"]);
    assert.equal(typeof page.checkoutOptions.onSubmit, "function");
    assert.equal(page.payButton.textContent, "Pay ¥1,000");

    assert.equal(page.payButton.disabled, true, "Pay is disabled until fields are ready");
    page.ready();
    assert.equal(page.payButton.disabled, false);

    await page.pay();
    const [request] = page.paymentCalls().map(call => call.data);
    for (const [key, value] of Object.entries(page.browserData)) assert.deepEqual(request[key], value, key);
    assert.deepEqual(request.amount, { currency: "JPY", value: 1000 });
    assert.match(request.returnUrl, /\/custom-card-min\/index\.html$/);
    assert.ok(request.reference);
    assert.equal(request.authenticationData.threeDSRequestData.nativeThreeDS, "preferred");

    assert.match(page.status(), /successful.*Authorised/);
    assert.equal(page.elements["card-form"].hidden, true);
    assert.equal(page.elements.restart.hidden, false);
});

test("invalid fields show validation and make no payment", async t => {
    const page = await setup(t);
    page.ready();
    page.card.isValid = false;
    await page.pay();
    assert.equal(page.card.validationShown, true);
    assert.equal(page.paymentCalls().length, 0);
});

test("API errors keep the form usable for a retry", async t => {
    const page = await setup(t);
    page.ready();
    page.responses["/api/payments"] = { error: "Failed to process payment" };
    await page.pay();
    assert.equal(page.status(), "Failed to process payment");
    assert.equal(page.elements["card-form"].hidden, false);
    assert.equal(page.payButton.disabled, false);

    page.responses["/api/payments"] = { resultCode: "Authorised" };
    await page.pay();
    assert.equal(page.paymentCalls().length, 2);
    assert.match(page.status(), /Authorised/);
});

test("missing result codes are errors and refusals are final results", async t => {
    const page = await setup(t);
    page.ready();
    page.responses["/api/payments"] = {};
    await page.pay();
    assert.match(page.status(), /missing a result code/);
    assert.equal(page.elements["card-form"].hidden, false);

    page.responses["/api/payments"] = { resultCode: "Refused" };
    await page.pay();
    assert.match(page.status(), /refused.*Refused/);
    assert.equal(page.elements["card-form"].hidden, true);
    assert.equal(page.payButton.disabled, true);
});

test("3DS actions are forwarded and details are sent unchanged", async t => {
    const page = await setup(t);
    page.ready();
    const challenge = { type: "threeDS2", subtype: "challenge" };
    page.responses["/api/payments"] = { resultCode: "ChallengeShopper", action: challenge };
    await page.pay();
    assert.deepEqual(page.actions, [challenge]);

    const data = { details: { threeDSResult: "synthetic+/=%25" } };
    await page.details(data);
    assert.deepEqual(page.calls.find(call => call.url === "/api/payments/details").data, data);
    assert.match(page.status(), /Authorised/);
    assert.equal(page.paymentCalls().length, 1);
});

test("redirect return submits the unchanged token without a new payment", async t => {
    const token = "synthetic+/=%25";
    const page = await setup(t, { search: `?redirectResult=${encodeURIComponent(token)}` });
    assert.deepEqual(page.calls.find(call => call.url === "/api/payments/details").data, {
        details: { redirectResult: token }
    });
    assert.equal(page.calls.some(call => call.url === "/api/paymentMethods"), false);
    assert.equal(page.paymentCalls().length, 0);
    assert.equal(page.card, undefined);
    assert.match(page.status(), /Authorised/);
});

test("failed redirect verification shows an error and a restart link", async t => {
    const page = await setup(t, {
        search: "?redirectResult=synthetic",
        overrides: { "/api/payments/details": { error: "Failed to process additional details" } }
    });
    assert.equal(page.status(), "Failed to process additional details");
    assert.equal(page.elements.restart.hidden, false);
});

test("duplicate clicks and Enter do not submit concurrent payments", async t => {
    const page = await setup(t);
    page.ready();
    let finish;
    page.responses["/api/payments"] = new Promise(resolve => { finish = resolve; });
    const first = page.pay();
    await page.payButton.click();
    await page.card.options.onEnterKeyPressed();
    assert.equal(page.paymentCalls().length, 1);
    finish({ resultCode: "Authorised" });
    await first;
    assert.match(page.status(), /Authorised/);
});

test("missing configuration or card brands show an error and mount nothing", async t => {
    const noBrands = await setup(t, { overrides: { "/api/paymentMethods": { paymentMethods: [{ type: "paypal" }] } } });
    assert.equal(noBrands.card, undefined);
    assert.match(noBrands.status(), /not available/);
    assert.equal(noBrands.payButton.disabled, true);

    const noConfig = await setup(t, { overrides: { "/api/config": null } });
    assert.equal(noConfig.card, undefined);
    assert.match(noConfig.status(), /configuration/);
});

test("co-badged cards let the shopper pick a brand", async t => {
    const page = await setup(t);
    page.card.options.onBinLookup({
        supportedBrandsRaw: [
            { brand: "cartebancaire", brandImageUrl: "https://example.test/cb.svg", localeBrand: "Cartes Bancaires" },
            { brand: "visa", brandImageUrl: "https://example.test/visa.svg" }
        ]
    });
    const dualBrand = page.elements["dual-brand"];
    assert.equal(dualBrand.hidden, false);
    assert.deepEqual(dualBrand.children.map(button => button.attributes["data-value"]), ["cartebancaire", "visa"]);
    assert.deepEqual(dualBrand.children.map(button => button.attributes["aria-pressed"]), ["false", "false"]);

    await dualBrand.children[1].click();
    assert.deepEqual(page.card.selectedBrands, ["visa"]);
    assert.deepEqual(dualBrand.children.map(button => button.attributes["aria-pressed"]), ["false", "true"]);

    page.card.options.onBinLookup({ supportedBrandsRaw: [{ brand: "visa" }] });
    assert.equal(dualBrand.hidden, true);
    assert.equal(dualBrand.children.length, 0);
});

test("field validation errors are shown and cleared", async t => {
    const page = await setup(t);
    const field = page.elements["field-encryptedCardNumber"];
    const message = page.elements["error-encryptedCardNumber"];
    page.card.options.onValidationError([
        { fieldType: "encryptedCardNumber", error: "error.va.sf-cc-num.04", errorI18n: "Enter the complete card number" }
    ]);
    assert.equal(field.classList.contains("field--error"), true);
    assert.equal(message.textContent, "Enter the complete card number");
    page.card.options.onValidationError([{ fieldType: "encryptedCardNumber", error: "" }]);
    assert.equal(field.classList.contains("field--error"), false);
    assert.equal(message.textContent, "");
});

test("page markup has the secure field slots and its local assets are served", async t => {
    const app = createApp();
    await new Promise(resolve => app.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise(resolve => app.close(resolve)));
    const base = `http://127.0.0.1:${app.address().port}`;
    const html = await readFile(new URL("./index.html", import.meta.url), "utf8");
    for (const id of [...IDS, "customCard-container"]) assert.match(html, new RegExp(`id="${id}"`), id);
    for (const field of FIELDS) assert.match(html, new RegExp(`data-cse="${field}"`), field);
    const assets = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)]
        .map(match => match[1]).filter(path => !path.startsWith("https:"));
    assert.deepEqual(assets.sort(), ["./custom-card-min.js", "./styles.css"]);
    for (const asset of [...assets, "../util.js", "./index.html"]) {
        const response = await fetch(new URL(asset, `${base}/custom-card-min/index.html`));
        assert.equal(response.status, 200, asset);
        await response.arrayBuffer();
    }
});
