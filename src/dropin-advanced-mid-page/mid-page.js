import {
    getClientConfig,
    makePayment,
    makeDetails,
    updatePaymentsLog
} from "../util.js";

const STORAGE_KEY = "dropin-advanced-mid-page.payment";
const RETRY_SETTINGS_KEY = "dropin-advanced-mid-page.retry-settings";

const setStatus = (message, isError = false) => {
    const status = document.getElementById("purchase-status");
    status.textContent = message;
    status.style.color = isError ? "#b00020" : "";
};

const readPendingPayment = () => {
    try {
        const raw = sessionStorage.getItem(STORAGE_KEY);
        console.log(raw);
        return raw ? JSON.parse(raw) : null;
    } catch (error) {
        console.error("Could not read the pending payment:", error);
        return null;
    }
};

const showPaymentResult = (result) => {
    const status = result?.resultCode || "Unknown";
    setStatus(`Payment result: ${status}`);
};

const initializeActionHandler = async (paymentMethodsResponse, countryCode, action) => {
    const clientConfig = await getClientConfig();
    if (!clientConfig) throw new Error("Could not load the Adyen client configuration.");

    const { AdyenCheckout, Dropin } = window.AdyenWeb;
    const checkout = await AdyenCheckout({
        paymentMethodsResponse,
        clientKey: clientConfig.clientKey,
        environment: clientConfig.environment,
        countryCode,
        locale: "en-US",
        onSubmit: (_state, _component, actions) => {
            actions.reject();
            setStatus("A payment is already in progress. Please complete its authentication.", true);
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
                if (!result.action) showPaymentResult(result);
            } catch (error) {
                console.error("Additional details processing error:", error);
                actions.reject();
                setStatus("Additional payment details could not be processed.", true);
            }
        },
        onPaymentCompleted: (result) => showPaymentResult(result),
        onPaymentFailed: (result) => showPaymentResult(result),
        onError: (error) => {
            console.error("Drop-in action error:", error);
            setStatus("The payment authentication step encountered an error.", true);
        }
    });

    const dropin = new Dropin(checkout, {
        paymentMethodsConfiguration: {
            card: {
                brands: ["discover", "visa", "jcb", "mc"],
                hasHolderName: true,
                showStoredPaymentMethods: false
            }
        }
    }).mount("#action-container");
    dropin.handleAction(action);
};

document.addEventListener("DOMContentLoaded", () => {
    const pendingPayment = readPendingPayment();
    const purchaseButton = document.getElementById("purchase-button");
    const useAnotherCardButton = document.getElementById("use-another-card");
    const consentCheckbox = document.getElementById("terms-consent");
    const orderSummary = document.getElementById("order-summary");

    useAnotherCardButton.addEventListener("click", () => {
        const hasRetrySettings = Boolean(sessionStorage.getItem(RETRY_SETTINGS_KEY));
        const nextPage = hasRetrySettings ? "./index.html?retryCard=1" : "./index.html";
        window.location.assign(new URL(nextPage, window.location.href));
    });

    if (!pendingPayment?.paymentRequest) {
        orderSummary.textContent = "No payment is waiting for purchase. Return to the card payment page and try again.";
        setStatus("The payment session is missing or expired.", true);
        return;
    }

    const { amount, reference } = pendingPayment.paymentRequest;
    orderSummary.textContent = `Reference: ${reference} | Amount: ${amount.value} ${amount.currency}`;

    consentCheckbox.addEventListener("change", () => {
        purchaseButton.disabled = !consentCheckbox.checked;
    });

    purchaseButton.addEventListener("click", async () => {
        if (!consentCheckbox.checked || purchaseButton.disabled) return;

        purchaseButton.disabled = true;
        sessionStorage.removeItem(STORAGE_KEY);

        const issuingCountryCode = pendingPayment.issuingCountryCode;
        if (!issuingCountryCode) {
            setStatus("Sorry, we could not verify the card's issuing country. No payment was submitted.", true);
            return;
        }

        if (issuingCountryCode === "US") {
            setStatus("Sorry, this purchase was cancelled. Reason: this regional-control demo blocks cards issued in the United States.");
            if (pendingPayment.retryConfiguration) {
                try {
                    sessionStorage.setItem(
                        RETRY_SETTINGS_KEY,
                        JSON.stringify(pendingPayment.retryConfiguration)
                    );
                } catch (error) {
                    console.error("Could not preserve card-entry settings for retry:", error);
                }
            }
            useAnotherCardButton.hidden = false;
            return;
        }

        setStatus("Submitting your payment...");
        try {
            const result = await makePayment(pendingPayment.paymentRequest);
            if (!result?.resultCode) {
                throw new Error(result?.error || "The payment response did not include a result.");
            }

            if (result.action) {
                setStatus("Continue with the payment authentication step.");
                await initializeActionHandler(
                    pendingPayment.paymentMethodsResponse,
                    pendingPayment.countryCode,
                    result.action
                );
                return;
            }

            showPaymentResult(result);
            updatePaymentsLog("Payment Result", result);
        } catch (error) {
            console.error("Payment submission failed:", error);
            setStatus(error.message || "The payment could not be submitted.", true);
        }
    });
});
