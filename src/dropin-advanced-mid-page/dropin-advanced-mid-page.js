import {
    getClientConfig,
    fetchPaymentMethods,
    makeDetails,
    updatePaymentsLog,
    generateReference,
    generateReturnUrl,
    handleTestCardCopying,
    overrideConsoleLog,
    setupGlobalErrorHandler
} from "../util.js";

const STORAGE_KEY = "dropin-advanced-mid-page.payment";
const RETRY_SETTINGS_KEY = "dropin-advanced-mid-page.retry-settings";

document.addEventListener("DOMContentLoaded", () => {
    overrideConsoleLog();
    setupGlobalErrorHandler();
});

handleTestCardCopying();

const setStatus = (message, isError = false) => {
    const status = document.getElementById("flow-status");
    if (!status) return;
    status.textContent = message;
    status.style.color = isError ? "#b00020" : "";
};

const showPaymentResult = (result) => {
    const container = document.getElementById("dropin-container");
    if (!container) return;
    container.replaceChildren();

    const heading = document.createElement("h2");
    heading.textContent = "Payment Result";
    const resultText = document.createElement("p");
    resultText.textContent = `Status: ${result?.resultCode || "Unknown"}`;
    container.append(heading, resultText);
};

const getQueryParam = (name) => new URLSearchParams(window.location.search).get(name);

document.addEventListener("DOMContentLoaded", async () => {
    const redirectResult = getQueryParam("redirectResult");
    if (!redirectResult) return;

    const inputContainer = document.querySelector(".input-container");
    if (inputContainer) inputContainer.style.display = "none";
    const startPaymentButton = document.getElementById("start-payment");
    if (startPaymentButton) startPaymentButton.style.display = "none";
    document.getElementById("dropin-container").textContent = "Processing your payment...";

    try {
        const detailsResult = await makeDetails({ details: { redirectResult } });
        updatePaymentsLog("Details Response", detailsResult);
        showPaymentResult(detailsResult);
    } catch (error) {
        setStatus(`Could not process the payment result: ${error.message}`, true);
    }
});

document.addEventListener("DOMContentLoaded", () => {
    const referenceField = document.getElementById("reference");
    const returnUrlField = document.getElementById("returnUrl");
    const startPaymentButton = document.getElementById("start-payment");
    const stateContainer = document.getElementById("state-container");

    if (referenceField && returnUrlField) {
        referenceField.value = generateReference();
        returnUrlField.placeholder = generateReturnUrl();
    }
    if (!startPaymentButton) return;

    let issuingCountryCode = null;

    startPaymentButton.addEventListener("click", async () => {
        const countryCode = document.getElementById("countryCode")?.value.trim().toUpperCase() || "JP";
        const currency = document.getElementById("currency")?.value.trim().toUpperCase() || "JPY";
        const value = Number.parseInt(document.getElementById("amount")?.value || "5000", 10);
        const reference = referenceField?.value;
        const returnUrl = returnUrlField?.value || generateReturnUrl();
        const shopperEmail = document.getElementById("shopperEmail")?.value || "user@test.local";
        const billingAddressRequired = document.getElementById("billingAddressRequired")?.checked || false;
        const dropBrowserInfo = document.getElementById("dropBrowserInfo")?.checked || false;
        const nativeThreeDS = document.getElementById("nativeThreeDS")?.checked ? "preferred" : undefined;
        const retryConfiguration = {
            countryCode,
            currency,
            value,
            reference,
            returnUrl,
            shopperEmail,
            billingAddressRequired,
            dropBrowserInfo,
            nativeThreeDS: Boolean(nativeThreeDS)
        };

        if (!Number.isFinite(value) || value < 0) {
            setStatus("Enter a valid amount in minor units.", true);
            return;
        }

        startPaymentButton.disabled = true;
        setStatus("Loading card payment methods...");
        sessionStorage.removeItem(STORAGE_KEY);
        sessionStorage.removeItem(RETRY_SETTINGS_KEY);

        try {
            const config = await getClientConfig();
            if (!config) throw new Error("Failed to load client configuration.");

            const paymentMethodsResponse = await fetchPaymentMethods({
                countryCode,
                amount: { currency, value },
                allowedPaymentMethods: ["scheme"],
                shopperEmail
            });
            if (!paymentMethodsResponse) throw new Error("Failed to load payment methods.");

            const cardPaymentMethodsResponse = {
                ...paymentMethodsResponse,
                paymentMethods: (paymentMethodsResponse.paymentMethods || [])
                    .filter((paymentMethod) => paymentMethod.type === "scheme"),
                storedPaymentMethods: []
            };
            if (!cardPaymentMethodsResponse.paymentMethods.length) {
                throw new Error("No card payment methods are available for this configuration.");
            }

            const cardConfiguration = {
                brands: ["discover", "visa", "jcb", "mc"],
                hasHolderName: true,
                showStoredPaymentMethods: false,
                ...(billingAddressRequired && { billingAddressRequired }),
                onBinLookup: (lookup) => {
                    console.log(lookup);
                    const country = lookup?.issuingCountryCode;
                    issuingCountryCode = typeof country === "string" && /^[A-Za-z]{2}$/.test(country)
                        ? country.toUpperCase()
                        : null;
                    document.getElementById("bin-lookup-status").textContent = issuingCountryCode
                        ? `Card issuing country: ${issuingCountryCode}`
                        : "Card issuing country: not available yet";
                }
            };

            const checkoutConfig = {
                paymentMethodsResponse: cardPaymentMethodsResponse,
                clientKey: config.clientKey,
                locale: "en-US",
                environment: config.environment,
                countryCode,
                onChange: (state) => {
                    if (!stateContainer) return;
                    stateContainer.textContent = JSON.stringify({
                        isValid: state.isValid,
                        valid: state.valid,
                        errors: state.errors,
                        issuingCountryCode
                    }, null, 2);
                },
                onSubmit: async (state, component, actions) => {
                    try {
                        const { browserInfo, ...dataWithoutBrowserInfo } = state.data;
                        const paymentRequest = {
                            ...(dropBrowserInfo ? dataWithoutBrowserInfo : state.data),
                            reference,
                            amount: { currency, value },
                            returnUrl,
                            origin: window.location.origin,
                            channel: "Web",
                            ...(nativeThreeDS && {
                                authenticationData: {
                                    threeDSRequestData: { nativeThreeDS }
                                }
                            }),
                            shopperInteraction: "Ecommerce"
                        };

                        sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
                            version: 1,
                            paymentRequest,
                            issuingCountryCode,
                            paymentMethodsResponse: cardPaymentMethodsResponse,
                            countryCode,
                            retryConfiguration
                        }));
                        window.location.assign(new URL("./mid-page.html", window.location.href));
                    } catch (error) {
                        console.error("Could not continue to the mid page:", error);
                        setStatus("Could not save the encrypted payment details for the next step.", true);
                        actions.reject();
                    }
                },
                onAdditionalDetails: async (state, component, actions) => {
                    try {
                        const result = await makeDetails(state.data);
                        if (!result.resultCode) {
                            actions.reject();
                            setStatus("Additional payment details could not be processed.", true);
                            return;
                        }
                        actions.resolve({
                            resultCode: result.resultCode,
                            action: result.action,
                            order: result.order,
                            donationToken: result.donationToken
                        });
                    } catch (error) {
                        console.error("Additional details processing error:", error);
                        actions.reject();
                    }
                },
                onError: (error) => {
                    console.error("Drop-in error:", error);
                    setStatus("The card form encountered an error. Check the console for details.", true);
                }
            };

            const { AdyenCheckout, Dropin } = window.AdyenWeb;
            const checkout = await AdyenCheckout(checkoutConfig);
            new Dropin(checkout, {
                paymentMethodsConfiguration: {
                    card: cardConfiguration
                }
            }).mount("#dropin-container");
            document.querySelector(".input-container").style.display = "none";
            startPaymentButton.style.display = "none";
            setStatus("Enter card details to continue to the purchase page.");
        } catch (error) {
            console.error("Error initializing card payment:", error);
            setStatus(error.message || "Could not initialize the card form.", true);
            startPaymentButton.disabled = false;
        }
    });

    if (getQueryParam("retryCard") === "1") {
        try {
            const retryConfiguration = JSON.parse(sessionStorage.getItem(RETRY_SETTINGS_KEY) || "null");
            if (!retryConfiguration) throw new Error("The previous checkout settings are unavailable.");

            document.getElementById("countryCode").value = retryConfiguration.countryCode;
            document.getElementById("currency").value = retryConfiguration.currency;
            document.getElementById("amount").value = retryConfiguration.value;
            document.getElementById("reference").value = retryConfiguration.reference;
            document.getElementById("returnUrl").value = retryConfiguration.returnUrl;
            document.getElementById("shopperEmail").value = retryConfiguration.shopperEmail;
            document.getElementById("billingAddressRequired").checked = retryConfiguration.billingAddressRequired;
            document.getElementById("dropBrowserInfo").checked = retryConfiguration.dropBrowserInfo;
            document.getElementById("nativeThreeDS").checked = retryConfiguration.nativeThreeDS;
            sessionStorage.removeItem(RETRY_SETTINGS_KEY);

            setStatus("Reopening card entry...");
            startPaymentButton.click();
        } catch (error) {
            console.error("Could not restore card-entry settings:", error);
            sessionStorage.removeItem(RETRY_SETTINGS_KEY);
            setStatus("Could not reopen card entry. Start a new payment instead.", true);
        }
    }
});
