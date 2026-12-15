import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { createApp } from "../server.js";
import { createPaymentCallbacks } from "../src/dropin-advanced/payment-callbacks.js";

const recorder = () => ({
    resolved: [], rejected: 0,
    resolve(result) { this.resolved.push(result); },
    reject() { this.rejected++; }
});
const component = () => ({ statuses: [], setStatus(status) { this.statuses.push(status); } });

test("all methods and result/action codes use the same callback path", async () => {
    for (const type of ["scheme", "applepay", "googlepay", "paypal", "ideal", "new-method"]) {
        for (const resultCode of ["Authorised", "Refused", "Pending", "RedirectShopper", "IdentifyShopper", "ChallengeShopper", "PresentToShopper", "Received"]) {
            const result = { resultCode, action: { type: "arbitrary-action" }, order: { orderData: "fixture" }, donationToken: "fixture" };
            let request;
            const callbacks = createPaymentCallbacks({ orderId: "order", makePayment: async (...args) => { request = args; return result; } });
            const actions = recorder();
            const data = { paymentMethod: { type }, sdkData: "unchanged" };
            await callbacks.onSubmit({ data }, component(), actions);
            assert.deepEqual(request, [{ orderId: "order", stateData: data }, "/api/dropin-advanced/payments"]);
            assert.deepEqual(actions.resolved, [result]);
            assert.equal(actions.rejected, 0);
        }
    }
});

test("duplicate submissions stay blocked through the request and action/details flow", async () => {
    let finish;
    let calls = 0;
    const callbacks = createPaymentCallbacks({
        orderId: "order",
        makePayment: () => { calls++; return new Promise(resolve => { finish = resolve; }); },
        makeDetails: async data => { assert.equal(data.details.redirectResult, "opaque+/%="); return { resultCode: "Authorised" }; }
    });
    const state = { data: { paymentMethod: { type: "scheme" } } };
    const active = recorder();
    const card = component();
    const first = callbacks.onSubmit(state, card, active);
    assert.deepEqual(card.statuses, ["loading"]);
    const duplicate = recorder();
    await callbacks.onSubmit(state, card, duplicate);
    callbacks.onError();
    await callbacks.onSubmit(state, card, duplicate);
    assert.equal(calls, 1);
    assert.equal(duplicate.rejected, 2);
    finish({ resultCode: "ChallengeShopper", action: { type: "threeDS2" } });
    await first;
    await callbacks.onSubmit(state, card, duplicate);
    assert.equal(calls, 1);
    const details = recorder();
    await callbacks.onAdditionalDetails({ data: { details: { redirectResult: "opaque+/%=" } } }, undefined, details);
    assert.equal(details.resolved[0].resultCode, "Authorised");
    callbacks.onPaymentCompleted();
    await callbacks.onSubmit(state, card, duplicate);
    assert.equal(calls, 1);
});

test("request failures, missing resultCode and failed payments allow retry", async () => {
    for (const failure of [undefined, { error: "fixture" }, new Error("fixture")]) {
        let calls = 0;
        const callbacks = createPaymentCallbacks({ orderId: "order", makePayment: async () => {
            if (calls++ === 0) { if (failure instanceof Error) throw failure; return failure; }
            return { resultCode: "Refused" };
        } });
        const actions = recorder();
        const card = component();
        await callbacks.onSubmit({ data: {} }, card, actions);
        assert.equal(actions.rejected, 1);
        assert.equal(card.statuses.at(-1), "ready");
        await callbacks.onSubmit({ data: {} }, card, actions);
        callbacks.onPaymentFailed();
        await callbacks.onSubmit({ data: {} }, card, actions);
        assert.equal(calls, 3);
    }
});

test("details failures allow retry and duplicate details do not overlap", async () => {
    let finish;
    let calls = 0;
    const callbacks = createPaymentCallbacks({ makeDetails: () => { calls++; return new Promise(resolve => { finish = resolve; }); } });
    const actions = recorder();
    const first = callbacks.onAdditionalDetails({ data: { details: {} } }, undefined, actions);
    await callbacks.onAdditionalDetails({ data: { details: {} } }, undefined, actions);
    assert.equal(calls, 1);
    finish({ error: "fixture" });
    await first;
    assert.equal(actions.rejected, 2);
    const retry = callbacks.onAdditionalDetails({ data: { details: {} } }, undefined, actions);
    finish({ resultCode: "Authorised" });
    await retry;
    assert.equal(calls, 2);
});

test("Advanced checkout HTTP routes enforce CSP and server-owned payment fields", async t => {
    const realFetch = globalThis.fetch;
    const upstream = [];
    const oldMerchant = process.env.ADYEN_MERCHANT_ACCOUNT;
    process.env.ADYEN_MERCHANT_ACCOUNT = "fixture-merchant";
    globalThis.fetch = async (url, options) => {
        upstream.push({ url: String(url), body: JSON.parse(options.body) });
        return Response.json(String(url).endsWith("/paymentMethods")
            ? { paymentMethods: [{ type: "scheme" }, { type: "ideal" }, { type: "applepay" }], storedPaymentMethods: [{ type: "scheme", id: "stored-fixture" }] }
            : { resultCode: "Authorised" });
    };
    const app = createApp();
    await new Promise(resolve => app.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${app.address().port}`;
    t.after(async () => {
        globalThis.fetch = realFetch;
        if (oldMerchant === undefined) delete process.env.ADYEN_MERCHANT_ACCOUNT;
        else process.env.ADYEN_MERCHANT_ACCOUNT = oldMerchant;
        await new Promise(resolve => app.close(resolve));
    });
    const post = (route, body) => realFetch(origin + route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    for (const route of ["/dropin-advanced/", "/dropin-advanced/index.html", "/dropin-advanced", "/%64ropin-advanced/"]) {
        for (const method of ["GET", "HEAD"]) {
            const response = await realFetch(origin + route, { method });
            assert.equal(response.status, 200);
            const csp = response.headers.get("content-security-policy");
            assert.ok(csp.includes("script-src 'self' https://*.adyen.com"));
            assert.ok(csp.includes("frame-src *"));
            const fontSrc = csp.split("; ").find(directive => directive.startsWith("font-src "));
            assert.ok(fontSrc.split(" ").includes("https://applepay.cdn-apple.com"));
            assert.ok(!csp.includes("frame-ancestors"));
            if (method === "GET") {
                const html = await response.text();
                assert.ok(html.includes("checkoutshopper-test.cdn.adyen.com/checkoutshopper/sdk/6.50.0/adyen.js"));
                assert.ok(!html.includes("onclick="));
                assert.ok(!html.includes("6.18.0"));
            }
        }
    }
    assert.equal((await realFetch(origin + "/card-component/")).headers.get("content-security-policy"), null);
    const createResponse = await post("/api/dropin-advanced/orders", { amount: { value: 1, currency: "USD" }, reference: "tampered", returnUrl: "https://untrusted.example", nativeThreeDS: true });
    const order = await createResponse.json();
    assert.deepEqual(order.amount, { currency: "JPY", value: 100 });
    assert.equal(order.returnUrl, "http://localhost:3000/dropin-advanced/");
    const stateData = {
        paymentMethod: { type: "scheme", encryptedCardNumber: "opaque+/%=" },
        browserInfo: { userAgent: "fixture" }, sdkData: "opaque-sdk-data",
        bankAccount: { iban: "synthetic-fixture" }, beneficiaryId: "synthetic-beneficiary",
        billingAddress: { country: "JP" }, shopperEmail: "fixture@example.test",
        amount: { currency: "USD", value: 1 }, reference: "tampered",
        merchantAccount: "tampered", returnUrl: "https://untrusted.example",
        clientStateDataIndicator: true, harmlessInspectorProbe: "must-not-arrive",
        additionalData: { arbitrary: "must-not-arrive" }, authenticationData: { arbitrary: true }
    };
    const payment = await post("/api/dropin-advanced/payments", { orderId: order.orderId, stateData, amount: { value: 1 } });
    assert.equal(payment.status, 200);
    const forwarded = upstream.at(-1).body;
    assert.deepEqual(forwarded.amount, order.amount);
    assert.equal(forwarded.reference, order.reference);
    assert.equal(forwarded.merchantAccount, "fixture-merchant");
    assert.equal(forwarded.returnUrl, order.returnUrl);
    assert.deepEqual(forwarded.paymentMethod, stateData.paymentMethod);
    assert.deepEqual(forwarded.browserInfo, stateData.browserInfo);
    assert.equal(forwarded.sdkData, stateData.sdkData);
    assert.deepEqual(forwarded.bankAccount, stateData.bankAccount);
    assert.equal(forwarded.beneficiaryId, stateData.beneficiaryId);
    assert.equal(forwarded.shopperEmail, stateData.shopperEmail);
    assert.deepEqual(forwarded.authenticationData, { threeDSRequestData: { nativeThreeDS: "preferred" } });
    for (const field of ["clientStateDataIndicator", "harmlessInspectorProbe", "additionalData"]) assert.ok(!Object.hasOwn(forwarded, field));
    for (const body of [{ stateData }, { orderId: "unknown", stateData }, { orderId: order.orderId, stateData: { paymentMethod: { type: "not-offered" } } }, { orderId: order.orderId, stateData: { paymentMethod: { type: "scheme", storedPaymentMethodId: "not-offered" } } }, { orderId: order.orderId, stateData: {} }]) {
        const count = upstream.length;
        assert.equal((await post("/api/dropin-advanced/payments", body)).status, 400);
        assert.equal(upstream.length, count);
    }
    const droppedOrder = await (await post("/api/dropin-advanced/orders", { dropBrowserInfo: true })).json();
    await post("/api/dropin-advanced/payments", { orderId: droppedOrder.orderId, stateData: { paymentMethod: { type: "ideal", issuer: "fixture" }, browserInfo: { userAgent: "fixture" } } });
    assert.ok(!Object.hasOwn(upstream.at(-1).body, "browserInfo"));
    await post("/api/payments/details", { details: { redirectResult: "opaque+/%=" } });
    assert.equal(upstream.at(-1).body.details.redirectResult, "opaque+/%=");
    const realNow = Date.now;
    try {
        const now = realNow();
        Date.now = () => now + 31 * 60 * 1000;
        assert.equal((await post("/api/dropin-advanced/payments", { orderId: order.orderId, stateData })).status, 400);
    } finally {
        Date.now = realNow;
    }
});

test("live CDN origin matches each configured live environment", () => {
    for (const environment of ["live", "live-us", "live-au", "live-nea", "live-in"]) {
        const script = `
            const { createApp } = await import(${JSON.stringify(new URL("../server.js", import.meta.url).href)});
            const app = createApp();
            await new Promise(resolve => app.listen(0, '127.0.0.1', resolve));
            try {
                const response = await fetch('http://127.0.0.1:' + app.address().port + '/dropin-advanced/');
                console.log(JSON.stringify({ html: await response.text(), csp: response.headers.get('content-security-policy') }));
            } finally { await new Promise(resolve => app.close(resolve)); }
        `;
        const result = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], {
            env: { ...process.env, ADYEN_ENVIRONMENT: environment }, encoding: "utf8", timeout: 10000
        }));
        assert.ok(result.html.includes(`https://checkoutshopper-${environment}.cdn.adyen.com/checkoutshopper/sdk/6.50.0/adyen.js`));
        assert.ok(result.html.includes(`https://checkoutshopper-${environment}.cdn.adyen.com/checkoutshopper/sdk/6.50.0/adyen.css`));
        assert.ok(result.csp);
    }
});
