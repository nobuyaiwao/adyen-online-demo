import {
    getClientConfig,
    fetchPaymentMethods,
    makePayment,
    makeDetails,
    updateStateContainer,
    generateReference,
    handleTestCardCopying
} from "../util.js";

import {
    onConfigSuccess,
    onBrand,
    onFocus,
    setCCErrors
} from "./securedfields-config.js";

handleTestCardCopying();

document.addEventListener("DOMContentLoaded", async () => {
    const referenceField = document.getElementById("reference");
    const returnUrlField = document.getElementById("returnUrl");
    const startPaymentButton = document.getElementById("start-payment");
    const status = document.getElementById("payment-status");
    const retryDetailsButton = document.getElementById("retry-details");
    const inputContainer = document.querySelector(".input-container");
    const paymentContainer = document.querySelector(".payment-method");
    const defaultReturnUrl = new URL("./index.html", import.meta.url).href;
    const redirectResult = new URLSearchParams(window.location.search).get("redirectResult");

    referenceField.value = generateReference();
    returnUrlField.placeholder = defaultReturnUrl;

    let securedFieldsComponent;
    let payButton;
    let pending = false;
    let pendingDetails;
    let completed = false;

    function setPending(value) {
        pending = value;
        startPaymentButton.disabled = value;
        retryDetailsButton.disabled = value;
        if (payButton) payButton.disabled = value;
    }

    function showError(error) {
        status.textContent = error.message || "Payment could not be processed. Please retry.";
        setPending(false);
    }

    function showResult(result) {
        if (!result?.resultCode) return;
        completed = true;
        pendingDetails = undefined;
        retryDetailsButton.hidden = true;
        paymentContainer.hidden = true;
        status.textContent = `Payment Result: ${result.resultCode}`;
        setPending(false);
    }

    async function requestPayment(request, data) {
        const result = await request(data);
        if (result?.error || !result?.resultCode) {
            throw new Error(result?.error || "Payment response is missing a result code.");
        }
        return result;
    }

    function handleResult(result, component) {
        if (result.action) {
            payButton.hidden = true;
            component.handleAction(result.action);
        } else {
            showResult(result);
        }
    }

    // Keep failed details in memory so verification can be retried without a new payment.
    async function retryDetails() {
        if (pending || !pendingDetails) return;
        setPending(true);
        status.textContent = "Verifying payment...";
        try {
            const result = await requestPayment(makeDetails, pendingDetails);
            pendingDetails = undefined;
            retryDetailsButton.hidden = true;
            handleResult(result, securedFieldsComponent);
        } catch (error) {
            showError(error);
            retryDetailsButton.hidden = false;
        }
    }

    retryDetailsButton.addEventListener("click", retryDetails);

    async function startPayment() {
        if (pending || securedFieldsComponent) return;

        const countryCode = document.getElementById("countryCode").value || "JP";
        const currency = document.getElementById("currency").value || "JPY";
        const value = Number(document.getElementById("amount").value);
        const reference = referenceField.value;
        const returnUrl = returnUrlField.value || defaultReturnUrl;
        const nativeThreeDS = document.getElementById("nativeThreeDS").checked ? "preferred" : undefined;
        const shopperReference = document.getElementById("shopperReference").value || "guest";
        const shopperEmail = document.getElementById("shopperEmail").value || "test@example.com";
        const recurringProcessingModel = document.getElementById("recurringProcessingModel").value || "CardOnFile";
        const challengeWindowSize = document.getElementById("challengeWindowSize").value || "02";

        if (!redirectResult && (!Number.isSafeInteger(value) || value < 0)) {
            showError(new Error("Enter a non-negative integer amount in minor units."));
            return;
        }

        setPending(true);
        status.textContent = "";

        try {
            const config = await getClientConfig();
            if (!config) throw new Error("Unable to load checkout configuration. Please retry.");

            const paymentMethodsResponse = redirectResult ? undefined : await fetchPaymentMethods({
                countryCode,
                amount: { currency, value },
                shopperEmail,
                shopperReference
            });
            if (!redirectResult && !paymentMethodsResponse) {
                throw new Error("Unable to load payment methods. Please retry.");
            }

            const { AdyenCheckout, CustomCard } = window.AdyenWeb;
            const checkout = await AdyenCheckout({
                paymentMethodsResponse,
                clientKey: config.clientKey,
                locale: "ja-JP",
                environment: config.environment,
                countryCode,
                onChange: updateStateContainer,
                onSubmit: async (state, component, actions) => {
                    setPending(true);
                    status.textContent = "Processing payment...";
                    try {
                        const result = await requestPayment(makePayment, {
                            ...state.data,
                            reference,
                            amount: { currency, value },
                            shopperReference,
                            shopperEmail,
                            returnUrl,
                            channel: "Web",
                            ...(nativeThreeDS && {
                                authenticationData: { threeDSRequestData: { nativeThreeDS } }
                            }),
                            storePaymentMethod: true,
                            recurringProcessingModel
                        });
                        if (result.action) payButton.hidden = true;
                        actions.resolve(result);
                    } catch (error) {
                        actions.reject();
                        showError(error);
                    }
                },
                onAdditionalDetails: async (state, component, actions) => {
                    setPending(true);
                    try {
                        const result = await requestPayment(makeDetails, state.data);
                        actions.resolve(result);
                    } catch (error) {
                        pendingDetails = state.data;
                        actions.reject();
                        showError(error);
                        retryDetailsButton.hidden = false;
                    }
                },
                onPaymentCompleted: showResult,
                onPaymentFailed: showResult,
                onError: showError
            });

            securedFieldsComponent = new CustomCard(checkout, {
                //brands: ["visa", "mc", "cut"],
                challengeWindowSize,
                onConfigSuccess: event => onConfigSuccess(event, securedFieldsComponent),
                onBrand,
                onFocus,
                onEnterKeyPressed: () => payButton.click(),
                onValidationError: errors => errors.forEach(setCCErrors)
            });

            payButton = document.createElement("button");
            payButton.textContent = "Pay";
            payButton.className = "adyen-checkout__button js-securedfields-pay-button";
            payButton.addEventListener("click", () => {
                if (pending || completed) return;
                securedFieldsComponent.submit();
            });

            securedFieldsComponent.mount("#card-container");
            paymentContainer.appendChild(payButton);
            inputContainer.style.display = "none";
            startPaymentButton.style.display = "none";
            setPending(false);

            if (redirectResult) {
                payButton.hidden = true;
                pendingDetails = { details: { redirectResult } };
                await retryDetails();
            }
        } catch (error) {
            securedFieldsComponent?.unmount();
            securedFieldsComponent = undefined;
            payButton?.remove();
            payButton = undefined;
            inputContainer.style.display = "";
            startPaymentButton.style.display = "";
            showError(error);
        }
    }

    startPaymentButton.addEventListener("click", startPayment);
    if (redirectResult) await startPayment();
});
