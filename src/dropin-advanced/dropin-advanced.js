import { createPaymentCallbacks } from "./payment-callbacks.js";
import {
    getClientConfig,
    fetchPaymentMethods,
    makePayment,
    makeDetails,
    updateStateContainer,
    updatePaymentsLog,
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

// 🔹 Function to get URL query parameters
const getQueryParam = (param) => {
    const urlParams = new URLSearchParams(window.location.search);
    return urlParams.get(param);
};

// 🔹 Handle redirection back to call /details
document.addEventListener("DOMContentLoaded", async () => {
    console.log("DOM fully loaded, processing redirect result...");

    const redirectResult = getQueryParam("redirectResult");
    if (!redirectResult) return;

    // Hide input fields, button, and state-container
    const inputContainer = document.querySelector(".input-container");
    const startPaymentButton = document.getElementById("start-payment");
    const stateContainer = document.getElementById("state-container");

    if (inputContainer) inputContainer.style.display = "none";
    if (startPaymentButton) startPaymentButton.style.display = "none";
    if (stateContainer) stateContainer.style.display = "none";

    const dropinContainer = document.getElementById("dropin-container");
    if (!dropinContainer) {
        console.error("dropin-container not found in the DOM.");
        return;
    }

    dropinContainer.innerHTML = "<p>Processing your payment...</p>";

    try {
        // Call /payments/details with redirectResult
        const detailsResult = await makeDetails({ details: { redirectResult } });

        // Log details response in debug console
        updatePaymentsLog("Details Response", detailsResult);

        // Show final result in dropin-container
        dropinContainer.innerHTML = `
            <h2>Payment Result</h2>
            <p><strong>Status:</strong> ${detailsResult.resultCode}</p>
        `;

        console.log("Details processed successfully:", detailsResult);
    } catch (error) {
        console.error("Error processing redirect result:", error);
    }
});

document.addEventListener("DOMContentLoaded", () => {
    console.log("DOM fully loaded and parsed.");

    document.getElementById("go-back").addEventListener("click", () => { window.location.href = "../index.html"; });
    document.getElementById("reload-page").addEventListener("click", () => window.location.reload());

    const startPaymentButton = document.getElementById("start-payment");
    if (!startPaymentButton) {
        console.error("Start payment button not found!");
        return;
    }

    startPaymentButton.addEventListener("click", async () => {
        if (startPaymentButton.disabled) return;
        startPaymentButton.disabled = true;
        console.log("Here we go! button clicked.");

        document.querySelector(".input-container").style.display = "none";
        startPaymentButton.style.display = "none";

        const billingAddressRequired = document.getElementById("billingAddressRequired").checked;
        const settings = {
            shopperReference: document.getElementById("shopperReference").value || "guest",
            shopperEmail: document.getElementById("shopperEmail").value,
            recurringProcessingModel: document.getElementById("recurringProcessingModel").value,
            storePaymentMethod: document.getElementById("storePaymentMethod").checked,
            dropBrowserInfo: document.getElementById("dropBrowserInfo").checked,
            nativeThreeDS: document.getElementById("nativeThreeDS").checked
        };

        try {
            const config = await getClientConfig();
            if (!config) throw new Error("Failed to load client config");

            const demoOrder = await fetchPaymentMethods(settings, "/api/dropin-advanced/orders");
            if (!demoOrder?.orderId) throw new Error("Failed to create demo order");
            const { orderId, amount: { currency, value }, countryCode, paymentMethodsResponse } = demoOrder;
            document.getElementById("reference").value = demoOrder.reference;
            document.getElementById("returnUrl").value = demoOrder.returnUrl;

            // card configuration
            const cardConfiguration = {
                brands : [ 'discover', 'visa', 'jcb' , 'mc' ],
                hasHolderName: true,
                showStoredPaymentMethods: true, 
                enableStoreDetails: true,
                ...(billingAddressRequired && { billingAddressRequired })
                //enableClickToPay: true,
                //clickToPayConfiguration: {
                //    merchantDisplayName : "Click To Pay Merchant Name",
                //    shopperEmail
                //}
            };
            console.log(cardConfiguration);

            // Apple Pay configuration with shipping address collection
            const applepayConfiguration = {
                countryCode,
                amount: { currency, value },
                isExpress: true,
                requiredShippingContactFields: ["postalAddress"], // 住所情報を取得
                onShippingContactSelected: async (resolve, reject, event) => {
                    console.log("onShippingContactSelected called.");
                    console.log("Shipping Contact Data:", event.shippingContact);
                
                    // 住所情報の取得
                    const shippingContact = event.shippingContact;
                    const shippingAddress = {
                        country: shippingContact.countryCode,
                        city: shippingContact.locality,
                        postalCode: shippingContact.postalCode,
                        addressLine1: shippingContact.addressLines ? shippingContact.addressLines[0] : "",
                        addressLine2: shippingContact.addressLines ? shippingContact.addressLines[1] : "",
                    };
                
                    console.log("Extracted Shipping Address:", shippingAddress);
                
                    // HTML要素が存在する場合のみ表示
                    const shippingOutputElement = document.getElementById("shippingAddressOutput");
                    if (shippingOutputElement) {
                        shippingOutputElement.innerText = JSON.stringify(shippingAddress, null, 2);
                    } else {
                        console.warn("shippingAddressOutput element not found in DOM.");
                    }
                
                    // Apple Pay の UI を更新
                    resolve({
                        newTotal: {
                            label: "Total",
                            amount: `${value}`,
                            type: "final",
                        },
                    });
                }
                
                //onShippingContactSelected: async (resolve, reject, event) => {
                //    console.log("onShippingContactSelected called.");
                //    console.log("Shipping Contact Data:", event.shippingContact);
            
                //    // 住所情報の取得
                //    const shippingContact = event.shippingContact;
                //    const shippingAddress = {
                //        country: shippingContact.countryCode,
                //        city: shippingContact.locality,
                //        postalCode: shippingContact.postalCode,
                //        addressLine1: shippingContact.addressLines ? shippingContact.addressLines[0] : "",
                //        addressLine2: shippingContact.addressLines ? shippingContact.addressLines[1] : "",
                //    };
            
                //    console.log("Extracted Shipping Address:", shippingAddress);
            
                //    // 取得した住所をHTMLに反映 (デバッグ用)
                //    document.getElementById("shippingAddressOutput").innerText = JSON.stringify(shippingAddress, null, 2);
            
                //    // Apple Pay の UI を更新 (例えば、送料を変更)
                //    resolve({
                //        newTotal: {
                //            label: "Total",
                //            amount: `${value}`,
                //            type: "final",
                //        },
                //    });
                //}
            };

            // dropin configuration
            const dropinConfiguration = {
                //paymentMethodComponents: [Card, PayPal, GooglePay, ApplePay, Ideal],
                instantPaymentTypes: ['applepay', 'googlepay'],
                //showPaymentMethods: false,
                paymentMethodsConfiguration : {
                    card : cardConfiguration,
                    applepay : applepayConfiguration
                }
            };

            const configObj = {
                paymentMethodsResponse,
                clientKey: config.clientKey,
                locale: "en-US",
                environment: config.environment,
                countryCode,
                onChange: updateStateContainer,
                ...createPaymentCallbacks({ orderId, makePayment, makeDetails })
            };

            const { AdyenCheckout, Dropin } = window.AdyenWeb;
            const checkout = await AdyenCheckout(configObj);
            new Dropin(checkout,dropinConfiguration).mount("#dropin-container");

        } catch (error) {
            console.error("Error during initialization:", error);
            document.querySelector(".input-container").style.display = "";
            startPaymentButton.style.display = "";
            startPaymentButton.disabled = false;
        }
    });
});

