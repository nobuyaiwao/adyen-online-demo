import {
    getClientConfig,
    fetchPaymentMethods,
    makePayment,
    makeDetails,
    generateReference
} from "../util.js";

const COUNTRY_CODE = "JP";
const LOCALE = "en-US";
const AMOUNT = { currency: "JPY", value: 1000 }; // minor units

const RESULT_MESSAGES = {
    Authorised: "Payment successful.",
    Pending: "Payment is pending. The final result will be confirmed by webhook.",
    Received: "Payment received. The final result will be confirmed by webhook.",
    Refused: "Payment refused. Please try again with a different card.",
    Cancelled: "Payment cancelled.",
    Error: "There was an error processing the payment."
};
const SUCCESS_CODES = ["Authorised", "Pending", "Received"];

const formatAmount = ({ currency, value }) => {
    const format = new Intl.NumberFormat(LOCALE, { style: "currency", currency });
    return format.format(value / 10 ** format.resolvedOptions().maximumFractionDigits);
};

const requireResultCode = (result) => {
    if (result?.error || !result?.resultCode) {
        throw new Error(result?.error || "Payment response is missing a result code.");
    }
    return result;
};

document.addEventListener("DOMContentLoaded", async () => {
    const cardForm = document.getElementById("card-form");
    const payButton = document.getElementById("pay-button");
    const status = document.getElementById("payment-status");
    const restartLink = document.getElementById("restart");
    const brandLogo = document.getElementById("brand-logo");
    const dualBrand = document.getElementById("dual-brand");
    const cvcField = document.getElementById("field-encryptedSecurityCode");
    const cvcLabel = document.getElementById("cvc-label");
    const returnUrl = new URL("./index.html", import.meta.url).href;
    const redirectResult = new URLSearchParams(window.location.search).get("redirectResult");

    let customCard;
    let ready = false;
    let pending = false;
    let completed = false;

    payButton.textContent = `Pay ${formatAmount(AMOUNT)}`;

    function setStatus(message, state = "") {
        status.textContent = message;
        status.className = state ? `status status--${state}` : "status";
    }

    function setPending(value) {
        pending = value;
        payButton.disabled = value || !ready || completed;
    }

    function showError(error) {
        setStatus(error?.message || "Payment could not be processed. Please try again.", "error");
        setPending(false);
    }

    function showResult(result) {
        if (!result?.resultCode) {
            showError(new Error("Payment could not be completed. Please try again."));
            return;
        }
        completed = true;
        cardForm.hidden = true;
        restartLink.hidden = false;
        const message = RESULT_MESSAGES[result.resultCode] || "Payment finished.";
        setStatus(`${message} (${result.resultCode})`, SUCCESS_CODES.includes(result.resultCode) ? "success" : "error");
        setPending(false);
    }

    function showFieldErrors(errors) {
        for (const { fieldType, error, errorI18n } of errors) {
            const field = document.getElementById(`field-${fieldType}`);
            const message = document.getElementById(`error-${fieldType}`);
            if (!field || !message) continue;
            field.classList.toggle("field--error", Boolean(error));
            message.textContent = error ? errorI18n || "Invalid input." : "";
        }
    }

    function onFocus({ fieldType, focus }) {
        document.getElementById(`field-${fieldType}`)?.classList.toggle("field--focus", Boolean(focus));
    }

    function onBrand({ brand, brandImageUrl, cvcPolicy }) {
        if (brandImageUrl) {
            brandLogo.src = brandImageUrl;
            brandLogo.alt = brand || "";
        }
        cvcField.hidden = cvcPolicy === "hidden";
        cvcLabel.textContent = cvcPolicy === "optional" ? "CVC (optional)" : "CVC";
    }

    // Co-badged cards: the shopper must be able to choose the brand.
    function onBinLookup({ supportedBrandsRaw }) {
        const brands = supportedBrandsRaw?.length > 1 ? supportedBrandsRaw : [];
        const buttons = brands.map(({ brand, brandImageUrl, localeBrand }) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "dual-brand__option";
            button.setAttribute("data-value", brand);
            button.setAttribute("aria-pressed", "false");
            const logo = document.createElement("img");
            logo.src = brandImageUrl;
            logo.alt = localeBrand || brand;
            button.appendChild(logo);
            button.addEventListener("click", () => {
                customCard.dualBrandingChangeHandler(brand);
                buttons.forEach(other => other.setAttribute("aria-pressed", String(other === button)));
            });
            return button;
        });
        dualBrand.replaceChildren(...buttons);
        dualBrand.hidden = buttons.length === 0;
    }

    async function completeRedirect() {
        cardForm.hidden = true;
        setStatus("Verifying payment...");
        try {
            showResult(requireResultCode(await makeDetails({ details: { redirectResult } })));
        } catch (error) {
            showError(error);
            restartLink.hidden = false;
        }
    }

    async function initialize() {
        try {
            const config = await getClientConfig();
            if (!config) throw new Error("Unable to load checkout configuration.");

            const paymentMethodsResponse = await fetchPaymentMethods({
                countryCode: COUNTRY_CODE,
                amount: AMOUNT,
                channel: "Web"
            });
            const brands = paymentMethodsResponse?.paymentMethods
                ?.find(method => method.type === "scheme")?.brands;
            if (!brands?.length) throw new Error("Card payments are not available for this merchant account.");

            const { AdyenCheckout, CustomCard } = window.AdyenWeb;
            const checkout = await AdyenCheckout({
                clientKey: config.clientKey,
                environment: config.environment,
                locale: LOCALE,
                countryCode: COUNTRY_CODE,
                amount: AMOUNT,
                paymentMethodsResponse,
                onSubmit: async (state, component, actions) => {
                    setPending(true);
                    setStatus("Processing payment...");
                    try {
                        const result = requireResultCode(await makePayment({
                            ...state.data,
                            amount: AMOUNT,
                            reference: generateReference(),
                            returnUrl,
                            channel: "Web",
                            authenticationData: { threeDSRequestData: { nativeThreeDS: "preferred" } }
                        }));
                        if (result.action) setStatus("Authenticating...");
                        actions.resolve(result);
                    } catch (error) {
                        actions.reject();
                        showError(error);
                    }
                },
                onAdditionalDetails: async (state, component, actions) => {
                    setPending(true);
                    setStatus("Verifying payment...");
                    try {
                        actions.resolve(requireResultCode(await makeDetails(state.data)));
                    } catch (error) {
                        actions.reject();
                        showError(error);
                    }
                },
                onPaymentCompleted: showResult,
                onPaymentFailed: showResult,
                onError: showError
            });

            customCard = new CustomCard(checkout, {
                brands,
                onConfigSuccess: () => {
                    ready = true;
                    setStatus("");
                    setPending(false);
                },
                onBrand,
                onBinLookup,
                onFocus,
                onValidationError: showFieldErrors,
                onEnterKeyPressed: () => payButton.click()
            }).mount("#customCard-container");
        } catch (error) {
            showError(error);
        }
    }

    // Custom Card renders no Pay button: submit() validates the fields and then calls onSubmit.
    payButton.addEventListener("click", () => {
        if (pending || completed || !customCard) return;
        customCard.submit();
    });

    if (redirectResult) await completeRedirect();
    else await initialize();
});
