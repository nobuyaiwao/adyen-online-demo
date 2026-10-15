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

// 🔹 MPAN presets: ready-made recurringPaymentRequest defaults per use case
const MPAN_PRESETS = {
    payPerUse: {
        recurringProcessingModel: "UnscheduledCardOnFile",
        pendingTotal: true,
        request: () => ({
            paymentDescription: "今回および次回以降のタクシー乗車料金のお支払い",
            billingAgreement: "今回の乗車料金は概算金額で承認され、降車時に確定した運賃に基づいて請求されます。また、次回以降の乗車についても、実際にご利用いただいた際に確定した運賃を登録済みのお支払い方法に請求します。定額料金や月額料金は発生しません。",
            managementURL: "https://example.com/payment-methods",
            regularBilling: {
                label: "次回以降の乗車料金（利用時のみ請求）",
                type: "pending",
                amount: "0",
                paymentTiming: "recurring"
            }
        })
    },
    subscription: {
        recurringProcessingModel: "Subscription",
        pendingTotal: false,
        request: () => ({
            paymentDescription: "Exclusive Membership（月額プラン）",
            billingAgreement: "Exclusive Membership は月額 ¥3,980 のサブスクリプションです。解約するまで毎月自動的に請求されます。",
            managementURL: "https://example.com/payment-methods",
            regularBilling: {
                label: "Exclusive Membership",
                type: "final",
                amount: "3980",
                paymentTiming: "recurring",
                recurringPaymentStartDate: new Date().toISOString(),
                recurringPaymentIntervalUnit: "month",
                recurringPaymentIntervalCount: 1
            }
        })
    }
};

// 🔹 JSON has no Date type: revive date strings into Date objects for ApplePaySession
const reviveBillingDates = (billing) => {
    if (!billing) return;
    ["recurringPaymentStartDate", "recurringPaymentEndDate"].forEach(key => {
        if (billing[key]) billing[key] = new Date(billing[key]);
    });
};

// 🔹 Poll the server for Apple Pay merchant token life-cycle notifications (demo)
const startTokenNotificationPolling = () => {
    const container = document.getElementById("token-notifications-container");
    if (!container) return;

    container.textContent = "Listening for Apple Pay token notifications...";

    const poll = async () => {
        try {
            const response = await fetch("/api/applepay/token-notification-check");
            if (!response.ok) return;

            const { notifications } = await response.json();
            if (notifications?.length) {
                container.textContent = JSON.stringify(notifications, null, 2);
            }
        } catch (error) {
            console.error("Failed to fetch token notifications:", error);
        }
    };

    poll();
    setInterval(poll, 15000);
};

// 🔹 Function to initialize the Card Component
document.addEventListener("DOMContentLoaded", async () => {
    console.log("DOM fully loaded and parsed.");

    const referenceField = document.getElementById("reference");
    const returnUrlField = document.getElementById("returnUrl");

    if (referenceField && returnUrlField) {
        const reference = generateReference();
        referenceField.value = reference;
        returnUrlField.placeholder = generateReturnUrl(reference);
    }

    // 🔹 DPAN/MPAN token type wiring
    const mpanConfig = document.getElementById("mpan-config");
    const rprTextarea = document.getElementById("recurringPaymentRequestJson");

    const fillDefaultRecurringPaymentRequest = () => {
        const preset = MPAN_PRESETS[document.getElementById("mpanPreset")?.value] || MPAN_PRESETS.payPerUse;
        rprTextarea.value = JSON.stringify(preset.request(), null, 2);
    };

    // 🔹 Apply the selected MPAN preset: recurring model, pending total, and default JSON
    const applyMpanPreset = ({ overwrite = true } = {}) => {
        const preset = MPAN_PRESETS[document.getElementById("mpanPreset")?.value] || MPAN_PRESETS.payPerUse;

        const modelSelect = document.getElementById("recurringProcessingModel");
        if (modelSelect) modelSelect.value = preset.recurringProcessingModel;

        const pendingCheckbox = document.getElementById("pendingTotal");
        if (pendingCheckbox) pendingCheckbox.checked = preset.pendingTotal;

        if (overwrite || !rprTextarea.value.trim()) fillDefaultRecurringPaymentRequest();
    };

    document.querySelectorAll('input[name="applePayTokenType"]').forEach(radio =>
        radio.addEventListener("change", () => {
            const isMpan = document.querySelector('input[name="applePayTokenType"]:checked')?.value === "MPAN";
            mpanConfig.style.display = isMpan ? "block" : "none";

            if (isMpan) {
                // MPAN only makes sense when the payment method is stored with a recurring model
                const storeCheckbox = document.getElementById("storePaymentMethod");
                if (storeCheckbox) storeCheckbox.checked = true;
                applyMpanPreset({ overwrite: false });
            }
        })
    );

    document.getElementById("mpanPreset")?.addEventListener("change", () => applyMpanPreset());
    document.getElementById("reset-rpr")?.addEventListener("click", fillDefaultRecurringPaymentRequest);

    const startPaymentButton = document.getElementById("start-payment");
    if (!startPaymentButton) {
        console.error("Start payment button not found!");
        return;
    }

    startPaymentButton.addEventListener("click", async () => {
        console.log("Here we go! button clicked.");

        const countryCode = document.getElementById("countryCode")?.value || "JP";
        const currency = document.getElementById("currency")?.value || "JPY";
        const value = parseInt(document.getElementById("amount")?.value || "5000", 10);
        const reference = document.getElementById("reference")?.value;
        const returnUrl = document.getElementById("returnUrl")?.value || generateReturnUrl(reference);
        //const nativeThreeDS = document.getElementById("nativeThreeDS")?.checked ? "preferred" : undefined;
        const isMpan = document.querySelector('input[name="applePayTokenType"]:checked')?.value === "MPAN";
        // MPAN only makes sense when the payment method is stored with a recurring model
        const storePaymentMethod = isMpan ? true : document.getElementById("storePaymentMethod")?.checked === true;
        // 🔹 "pending" marks the total as an estimate on the Apple Pay sheet
        const totalPriceStatus = document.getElementById("pendingTotal")?.checked ? "pending" : "final";
        const origin = window.location.origin;
        const shopperReference = document.getElementById("shopperReference")?.value || "guest";
        const recurringProcessingModel = document.getElementById("recurringProcessingModel")?.value || "CardOnFile";

        if (isNaN(value) || value <= 0) {
            console.error("Invalid amount value. Please enter a valid number.");
            return;
        }

        // 🔹 Build recurringPaymentRequest (MPAN only).
        // This is client-side Apple Pay config and is never sent to /payments.
        let recurringPaymentRequest;
        if (isMpan) {
            if (window.ApplePaySession && !ApplePaySession.supportsVersion(4)) {
                console.warn("Apple Pay merchant tokens (MPAN) require Apple Pay JS version 4+ (iOS 16 / macOS 13 or later).");
            }

            try {
                recurringPaymentRequest = JSON.parse(document.getElementById("recurringPaymentRequestJson")?.value || "{}");
            } catch (error) {
                console.error("Invalid recurringPaymentRequest JSON:", error);
                alert(`Invalid recurringPaymentRequest JSON: ${error.message}`);
                return;
            }

            reviveBillingDates(recurringPaymentRequest.regularBilling);
            reviveBillingDates(recurringPaymentRequest.trialBilling);

            // 🔹 Demo: receive Apple's merchant token life-cycle notifications on this server.
            // Apple sends GET {tokenNotificationURL}/{eventId}, so the reference goes in the path.
            // Apple can only reach a public HTTPS origin (e.g. Heroku); the editable JSON above can override this.
            if (origin.startsWith("https:")) {
                recurringPaymentRequest.tokenNotificationURL =
                    recurringPaymentRequest.tokenNotificationURL ||
                    `${origin}/api/applepay/token-notification/${encodeURIComponent(reference)}`;
            } else {
                console.warn("Skipping tokenNotificationURL injection: origin is not HTTPS:", origin);
            }

            console.log("recurringPaymentRequest:", recurringPaymentRequest);
        }

        document.querySelector(".input-container").style.display = "none";
        startPaymentButton.style.display = "none";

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

            const applepayConfiguration = {
                amount: {
                    value,
                    currency,
                },
                countryCode,
                totalPriceStatus,
                // 🔹 MPAN: shows recurring billing on the Apple Pay sheet and makes Apple issue a merchant token
                ...(recurringPaymentRequest ? { recurringPaymentRequest } : {}),
                //supportedNetworks: ["visa", "amex"],
                //isExpress: true,
                //requiredShippingContactFields: ["postalAddress"],
                onClick: (resolve, reject) => {
                    console.log("onClick is called :)");
                    resolve();
                },
                //onShippingContactSelected: async (resolve, reject, event) => {
                //    console.log("onShippingContactSelected called.");
                //    console.log("Shipping Contact Data:", event.shippingContact);
            
                //    const shippingAddress = {
                //        country: event.shippingContact.countryCode,
                //        city: event.shippingContact.locality,
                //        postalCode: event.shippingContact.postalCode,
                //        addressLine1: event.shippingContact.addressLines ? event.shippingContact.addressLines[0] : "",
                //        addressLine2: event.shippingContact.addressLines ? event.shippingContact.addressLines[1] : "",
                //    };
            
                //    console.log("Extracted Shipping Address:", shippingAddress);
            
                //    const shippingOutputElement = document.getElementById("shippingAddressOutput");
                //    if (shippingOutputElement) {
                //        shippingOutputElement.style.display = "block";
                //        shippingOutputElement.innerText = JSON.stringify(shippingAddress, null, 2);
                //    }
            
                //    resolve({
                //        newTotal: {
                //            label: "Total",
                //            amount: `${value}`,
                //            type: "final",
                //        },
                //    });
                //},
                //onPaymentAuthorized: async (resolve, reject, event) => {
                //    console.log("### onPaymentAuthorized called ###");
                //    console.log("Full Payment Authorization Event:", event);
            
                //    const paymentData = event.payment;
                //    console.log("Payment Token:", paymentData.token);
                //    console.log("Transaction Identifier:", paymentData.transactionIdentifier);
                //    console.log("Billing Contact:", paymentData.billingContact);
                //    console.log("Shipping Contact:", paymentData.shippingContact);
                //    console.log("Full Payment Data (JSON):", JSON.stringify(paymentData, null, 2));
            
                //    resolve({
                //        status: ApplePaySession.STATUS_SUCCESS
                //    });
                //}
            };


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

                        // Payment Request Data for /payments
                        const paymentsReqData = {
                            ...state.data,
                            reference,
                            amount: { currency, value },
                            shopperReference,
                            returnUrl,
                            storePaymentMethod,
                            recurringProcessingModel,
                            origin,
                            channel: "Web"
                        };

                        updatePaymentsLog("Payment Request", paymentsReqData);
                        const result = await makePayment(paymentsReqData);
                        updatePaymentsLog("Payment Response", result );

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

                    // 🔹 MPAN demo: start listening for Apple Pay token life-cycle notifications
                    if (isMpan) startTokenNotificationPolling();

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

