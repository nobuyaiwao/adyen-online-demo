import {
    getClientConfig,
    fetchPaymentMethods,
    makePayment,
    makeDetails,
    updateStateContainer,
    updatePaymentsLog,
    generateReference,
    generateReturnUrl,
    handleTestCardCopying,
    overrideConsoleLog,
    setupGlobalErrorHandler
} from "../util.js";

// Coonsole override
document.addEventListener("DOMContentLoaded", () => {
    overrideConsoleLog(); 
    setupGlobalErrorHandler(); 
});

// 🔹 Enable test card copying
handleTestCardCopying();

if (window.location.protocol !== "https:") {
    alert("Warning : You need HTTPS to run Apple Pay component. With this code you can run on Heroku alternatively.");
}


// 🔹 Function to get URL query parameters
const getQueryParam = (param) => {
    const urlParams = new URLSearchParams(window.location.search);
    return urlParams.get(param);
};

// 🔹 Function to initialize the Card Component
document.addEventListener("DOMContentLoaded", async () => {
    console.log("DOM fully loaded and parsed.");

    // Keep the collapsible debug console open on desktop; collapsed on phones
    const debugConsole = document.getElementById("debug-console");
    if (debugConsole && window.matchMedia("(min-width: 769px)").matches) {
        debugConsole.open = true;
    }

    // 🔹 Prefill demo controls from URL query params, e.g.
    // ?amount=100&currency=USD&countryCode=US&shipping=all&billingContact=true
    const setControlFromUrl = (id, value) => {
        if (value === null) return;
        const el = document.getElementById(id);
        if (!el) return;
        if (el.tagName === "SELECT" && ![...el.options].some(option => option.value === value)) return;
        if (el.type === "checkbox") {
            el.checked = ["true", "1", "on"].includes(value.toLowerCase());
            return;
        }
        el.value = value;
    };
    setControlFromUrl("countryCode", getQueryParam("countryCode"));
    setControlFromUrl("currency", getQueryParam("currency"));
    setControlFromUrl("amount", getQueryParam("amount"));
    setControlFromUrl("shopperReference", getQueryParam("shopperReference"));
    setControlFromUrl("shippingContact", getQueryParam("shipping"));
    setControlFromUrl("billingContact", getQueryParam("billingContact"));
    setControlFromUrl("shippingMethods", getQueryParam("shippingMethods"));
    setControlFromUrl("authorizeTiming", getQueryParam("authorizeTiming"));
    setControlFromUrl("buttonType", getQueryParam("buttonType"));
    setControlFromUrl("buttonColor", getQueryParam("buttonColor"));
    setControlFromUrl("totalLabel", getQueryParam("totalLabel"));

    const referenceField = document.getElementById("reference");
    const returnUrlField = document.getElementById("returnUrl");

    if (referenceField && returnUrlField) {
        const reference = generateReference();
        referenceField.value = reference;
        returnUrlField.placeholder = generateReturnUrl(reference);
    }

    const startPaymentButton = document.getElementById("start-payment");
    if (!startPaymentButton) {
        console.error("Start payment button not found!");
        return;
    }

    startPaymentButton.addEventListener("click", async () => {
        console.log("Here we go! button clicked.");

        document.querySelector(".input-container").style.display = "none";
        startPaymentButton.style.display = "none";

        const countryCode = document.getElementById("countryCode")?.value || "JP";
        const currency = document.getElementById("currency")?.value || "JPY";
        const value = parseInt(document.getElementById("amount")?.value || "5000", 10);
        const reference = document.getElementById("reference")?.value;
        const returnUrl = document.getElementById("returnUrl")?.value || generateReturnUrl(reference);
        const origin = window.location.origin;
        const shopperReference = document.getElementById("shopperReference")?.value || "guest";
        const shippingContactMode = document.getElementById("shippingContact")?.value || "postal";
        const includeBillingContact = document.getElementById("billingContact")?.checked || false;
        const shippingMethodsEnabled = document.getElementById("shippingMethods")?.checked || false;
        const authorizeTiming = document.getElementById("authorizeTiming")?.value || "immediate";
        const buttonType = document.getElementById("buttonType")?.value || "buy";
        const buttonColor = document.getElementById("buttonColor")?.value || "black";
        const totalLabel = document.getElementById("totalLabel")?.value || "Total";

        if (isNaN(value) || value <= 0) {
            console.error("Invalid amount value. Please enter a valid number.");
            return;
        }

        const pmReqConfig = {
            countryCode,
            amount: { currency, value },
            shopperReference
        };

        console.log("Payment request configuration:", pmReqConfig);

        try {
            const config = await getClientConfig();
            if (!config) throw new Error("Failed to load client config");

            const paymentMethodsResponse = await fetchPaymentMethods(pmReqConfig);
            if (!paymentMethodsResponse) throw new Error("Failed to load payment methods");

            // Shared express-flow state, closed over by the callbacks below.
            // paymentCall guarantees a single /payments request even when both
            // onPaymentAuthorized (wait mode) and onSubmit want to pay.
            let selectedShippingFee = 0;
            let paymentCall = null;
            let redactedShippingAddress = null; // captured during sheet interaction

            // Shipping methods offered in the Apple Pay sheet when enabled.
            // "amount" is a string in minor units, like all sheet amounts.
            const shippingMethods = [
                { identifier: "standard", label: "Standard Shipping", detail: "3-5 business days", amount: "0", type: "final" },
                { identifier: "express", label: "Express Shipping", detail: "1-2 business days", amount: "10", type: "final" },
            ];

            const applepayConfiguration = {
                amount: {
                    value,
                    currency,
                },
                countryCode,
                isExpress: true,
                buttonType,
                buttonColor,
                onClick: (resolve, reject) => {
                    console.log("onClick is called :)");
                    resolve();
                },
                onShippingContactSelected: async (resolve, reject, event) => {
                    console.log("onShippingContactSelected called.");

                    if (shippingContactMode !== "off") {
                        console.log("Shipping Contact Data:", event.shippingContact);

                        const shippingAddress = {
                            country: event.shippingContact.countryCode,
                            city: event.shippingContact.locality,
                            postalCode: event.shippingContact.postalCode,
                            addressLine1: event.shippingContact.addressLines ? event.shippingContact.addressLines[0] : "",
                            addressLine2: event.shippingContact.addressLines ? event.shippingContact.addressLines[1] : "",
                        };

                        console.log("Extracted Shipping Address:", shippingAddress);
                        redactedShippingAddress = shippingAddress;

                        const shippingOutputElement = document.getElementById("shippingAddressOutput");
                        if (shippingOutputElement) {
                            shippingOutputElement.style.display = "block";
                            shippingOutputElement.innerText = JSON.stringify(shippingAddress, null, 2);
                        }
                    }

                    resolve({
                        newTotal: {
                            label: totalLabel,
                            amount: `${value + selectedShippingFee}`,
                            type: "final",
                        },
                        ...(shippingMethodsEnabled ? {
                            newLineItems: [
                                { label: "Subtotal", amount: `${value}`, type: "final" },
                                { label: "Shipping", amount: `${selectedShippingFee}`, type: "final" },
                            ],
                        } : {}),
                    });
                },
                onShippingMethodSelected: async (resolve, reject, event) => {
                    console.log("onShippingMethodSelected called.");
                    console.log("Shipping Method Data:", event.shippingMethod);

                    selectedShippingFee = parseInt(event.shippingMethod?.amount ?? "0", 10) || 0;
                    console.log("Selected shipping fee:", selectedShippingFee);

                    resolve({
                        newTotal: {
                            label: totalLabel,
                            amount: `${value + selectedShippingFee}`,
                            type: "final",
                        },
                        newLineItems: [
                            { label: "Subtotal", amount: `${value}`, type: "final" },
                            { label: event.shippingMethod?.label || "Shipping", amount: `${selectedShippingFee}`, type: "final" },
                        ],
                    });
                },
                onPaymentAuthorized: async (resolve, reject, event) => {
                    console.log("### onPaymentAuthorized called ###");
                    console.log("Full Payment Authorization Event:", event);

                    const paymentData = event.payment;
                    console.log("Payment Token:", paymentData.token);
                    console.log("Transaction Identifier:", paymentData.transactionIdentifier);
                    console.log("Billing Contact:", paymentData.billingContact);
                    console.log("Shipping Contact:", paymentData.shippingContact);
                    console.log("Full Payment Data (JSON):", JSON.stringify(paymentData, null, 2));

                    // The full shipping contact only exists after authentication.
                    // Show it before the /payments request is made, next to the
                    // redacted version captured during sheet interaction.
                    const fullShippingContact = paymentData.shippingContact;
                    if (fullShippingContact) {
                        const fullAddress = {
                            country: fullShippingContact.countryCode,
                            stateOrProvince: fullShippingContact.administrativeArea,
                            city: fullShippingContact.locality,
                            postalCode: fullShippingContact.postalCode,
                            addressLines: fullShippingContact.addressLines,
                            name: `${fullShippingContact.givenName || ""} ${fullShippingContact.familyName || ""}`.trim(),
                            email: fullShippingContact.emailAddress,
                            phone: fullShippingContact.phoneNumber,
                        };

                        console.log("Full Shipping Address (after authentication):", fullAddress);

                        const shippingOutputElement = document.getElementById("shippingAddressOutput");
                        if (shippingOutputElement) {
                            shippingOutputElement.style.display = "block";
                            shippingOutputElement.innerText =
                                "Shipping contact BEFORE authentication (redacted):\n" +
                                JSON.stringify(redactedShippingAddress ?? "not captured", null, 2) +
                                "\n\nShipping contact AFTER authentication (full):\n" +
                                JSON.stringify(fullAddress, null, 2);
                        }
                    } else {
                        console.log("No shipping contact in the authorization event (mode may be off).");
                    }

                    if (authorizeTiming === "wait") {
                        // "Wait" mode: keep the Apple Pay sheet open until /payments
                        // answers, then close it with success or failure.
                        console.log("Waiting for /payments result before closing the sheet...");

                        if (!paymentCall) {
                            const paymentsReqData = {
                                reference,
                                amount: { currency, value: value + selectedShippingFee },
                                paymentMethod: { type: "applepay", applepayToken: paymentData.token },
                                shopperReference,
                                returnUrl,
                                origin,
                                channel: "Web"
                            };
                            updatePaymentsLog("Payment Request", paymentsReqData);
                            paymentCall = makePayment(paymentsReqData);
                        } else {
                            console.log("Reusing the in-flight /payments request from onSubmit.");
                        }

                        const result = await paymentCall;
                        updatePaymentsLog("Payment Response", result);

                        const success = result.resultCode === "Authorised";
                        console.log(`Closing the sheet with ${success ? "STATUS_SUCCESS" : "STATUS_FAILURE"} (resultCode: ${result.resultCode})`);
                        resolve({
                            status: success ? ApplePaySession.STATUS_SUCCESS : ApplePaySession.STATUS_FAILURE
                        });
                        return;
                    }

                    resolve({
                        status: ApplePaySession.STATUS_SUCCESS
                    });
                }
            };

            // Toggleable Apple Pay sheet options. "Off" simply omits them
            // from the configuration instead of sending empty values.
            if (shippingContactMode !== "off") {
                applepayConfiguration.requiredShippingContactFields =
                    shippingContactMode === "all"
                        ? ["postalAddress", "name", "email", "phone"]
                        : ["postalAddress"];
            }
            if (includeBillingContact) {
                applepayConfiguration.requiredBillingContactFields = ["postalAddress"];
            }
            if (shippingMethodsEnabled) {
                applepayConfiguration.shippingMethods = shippingMethods;
            }


            const configObj = {
                // Global Configuration
                // https://docs.adyen.com/online-payments/build-your-integration/advanced-flow/?platform=Web&integration=Components&version=6.5.1#add
                paymentMethodsResponse,
                clientKey: config.clientKey,
                locale: "en-US",
                countryCode,
                environment: config.environment,
                onSubmit: async (state, component, actions) => {
                    console.log('### applepay::onSubmit:: calling');

                    try {
                        document.getElementById("state-container").style.display = "none";

                        // The full address the component mapped from the Apple Pay
                        // shipping contact — exactly what /payments will receive.
                        console.log("deliveryAddress that will be sent to /payments:", state.data?.deliveryAddress);

                        // "Wait" authorize-timing may have already fired /payments
                        // from onPaymentAuthorized; reuse it instead of paying twice.
                        let result;
                        if (paymentCall) {
                            console.log("Reusing the in-flight /payments request from onPaymentAuthorized.");
                            result = await paymentCall;
                        } else {
                            // Payment Request Data for /payments
                            const paymentsReqData = {
                                ...state.data,
                                reference,
                                amount: { currency, value: value + selectedShippingFee },
                                shopperReference,
                                returnUrl,
                                origin,
                                channel: "Web"
                            };

                            updatePaymentsLog("Payment Request", paymentsReqData);
                            paymentCall = makePayment(paymentsReqData);
                            result = await paymentCall;
                        }

                        updatePaymentsLog("Payment Response", result);

                        if (!result.resultCode) {
                            console.error("Payment failed, missing resultCode.");
                            actions.reject();
                            return;
                        }

                        const {
                            resultCode,
                            action,
                            order,
                            donationToken
                        } = result;

                        actions.resolve({
                            resultCode,
                            action,
                            order,
                            donationToken,
                        });

                    } catch (error) {
                        console.error("Payment error:", error);
                        actions.reject();
                    }
                },
                onAdditionalDetails: async (state, component, actions) => {
                    console.log("### applepay::onAdditionalDetails:: calling");

                    try {
                        updatePaymentsLog("Details Request", state.data);
                        const result = await makeDetails(state.data);
                        updatePaymentsLog("Details Response", result);

                        if (!result.resultCode) {
                            console.error("Additional details processing failed: Missing resultCode.");
                            actions.reject();
                            return;
                        }

                        const { resultCode, action } = result;

                        console.log("Handling additional details:", { resultCode, action });
                        actions.resolve({ resultCode });

                    } catch (error) {
                        console.error("Additional details processing error:", error);
                        actions.reject();
                    }
                },
                onPaymentCompleted: async (result, component) => {

                    console.log("### applepay::onPaymentCompleted:: calling");
                    console.log(result);

                    const applepayContainer = document.getElementById("applepay-container");
                    applepayContainer.innerHTML = `
                        <h2>Payment Result</h2>
                        <p><strong>Status:</strong> ${result.resultCode}</p>
                    `;

                },
                onPaymentFailed: async (result, component) => {

                    console.log("### applepay::onPaymentFailed:: calling");
                    console.log(result);

                    const applepayContainer = document.getElementById("applepay-container");
                    applepayContainer.innerHTML = `
                        <h2>Payment Result</h2>
                        <p><strong>Status:</strong> ${result.resultCode}</p>
                    `;

                },
                onError: (error, component) => {
                    console.error(error.name, error.message, error.stack, component);
                },
                onChange: updateStateContainer,
            };

            // Load Required Module from AdyenWeb
            const { AdyenCheckout, ApplePay } = window.AdyenWeb;
            // Initiate AdyenCheckout with global configuration
            const checkout = await AdyenCheckout(configObj);
            // Create component object to mount to DOM
            const applePayComponent = new ApplePay(checkout, applepayConfiguration);

            applePayComponent
               .isAvailable()
               .then(() => {
                   applePayComponent.mount("#applepay-container");
               })
               .catch(e => {
                   console.error("Apple Pay is not available.");
                   //Apple Pay is not available
               });

        } catch (error) {
            console.error("Error during initialization:", error);
        }
    });
});

