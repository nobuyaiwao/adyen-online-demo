export const createPaymentCallbacks = ({ orderId, makePayment, makeDetails }) => {
    let paymentInProgress = false;
    let requestInProgress = false;
    let paymentCompleted = false;

    const reset = () => {
        if (!requestInProgress && !paymentCompleted) paymentInProgress = false;
    };

    const submit = async (call, component, actions) => {
        requestInProgress = true;
        try {
            component?.setStatus("loading");
            const result = await call();
            requestInProgress = false;
            if (!result?.resultCode) {
                paymentInProgress = false;
                actions.reject();
                component?.setStatus("ready");
                return;
            }
            const { resultCode, action, order, donationToken } = result;
            actions.resolve({ resultCode, action, order, donationToken });
        } catch (error) {
            requestInProgress = false;
            paymentInProgress = false;
            console.error("Payment callback failed:", error);
            actions.reject();
            component?.setStatus("ready");
        }
    };

    return {
        onSubmit: async (state, component, actions) => {
            if (paymentInProgress || paymentCompleted) {
                actions.reject();
                return;
            }
            paymentInProgress = true;
            await submit(() => makePayment({ orderId, stateData: state.data }, "/api/dropin-advanced/payments"), component, actions);
        },
        onAdditionalDetails: async (state, component, actions) => {
            if (requestInProgress) {
                actions.reject();
                return;
            }
            paymentInProgress = true;
            await submit(() => makeDetails(state.data), component, actions);
        },
        onError: reset,
        onPaymentFailed: reset,
        onPaymentCompleted: () => {
            paymentCompleted = true;
            paymentInProgress = false;
        }
    };
};
