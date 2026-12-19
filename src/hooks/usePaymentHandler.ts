import { appConfig } from "@/lib/config/app.config";
import { logger } from "@/lib/logger/logger";
import { isInAppBrowser } from "@/lib/utils/inApp";
import { clearPendingPayment, readPendingPayment, savePendingPayment } from "@/lib/utils/pendingPayment";
import { trackEvent } from "@/services/analytics/events";
import { buildDevicePayload } from "@/shared/analytics/utils/buildDevicePayload";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { PurchaseStatus } from "../enums/enums";
import api from "../utils/apiClient";
import { getUserGeoLocation } from "../utils/userUtil";

// ─── Types ────────────────────────────────────────────────────────────────────

interface PricingData {
  price: number;
  currency: string;
  currencySymbol: string;
  type: "SVOD" | "TVOD";
  skuId: string;
  pricing: any;
  billingCycle: string;
  duration: number;
  maxAmount?: number;
  offerId?: string | null;
}

interface PaymentInitData {
  ePaymentGateway: string;
  sToken: string;
  oOrderDetails: any;
  skuId: string;
  paymentMethod: string;
  sIin?: string;
  expiresAt?: number;
  createdAt?: number;
  version?: string;
  sOrderId?: string;
  // Free (paymentType "free") flow: backend activates the subscription in initiate-payment itself
  isFreeSuccess?: boolean;
  oVerifyRes?: any;
  oOfferDetails?: any;
}

interface InitiateOptions {
  paymentMethod?: string;
  upiId?: string;
  card?: CardDetails;
}

interface CardDetails {
  number: string;
  month: string;
  year: string;
  cvv: string;
  name: string;
}

// Extend Window to include Razorpay
declare global {
  interface Window {
    Razorpay: any;
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Resolves the correct pricing structure from any supported plan shape.
 */
export const getPricingData = (selectedPlan: any): PricingData | null => {
  if (!selectedPlan) return null;

  // Special offer plan: { oSubscriptionGroup: { aSubscriptionProducts: [{ aProviderSkus, oOfferDetails }] } }
  if (selectedPlan?.oSubscriptionGroup?.aSubscriptionProducts?.[0]) {
    const product = selectedPlan.oSubscriptionGroup.aSubscriptionProducts[0];
    const providerSku = product?.aProviderSkus?.[0];
    const pricing = providerSku?.oPricing;
    if (pricing) {
      const finalPrice = providerSku?.oCouponDetails?.nFinalAmount ?? selectedPlan.finalPrice ?? pricing.nPrice;
      return {
        price: finalPrice,
        currency: pricing.sCurrency,
        currencySymbol: pricing.sCurrencySymbol,
        type: "SVOD",
        skuId: providerSku?.sUniqueSkuId,
        pricing,
        billingCycle: providerSku?.sBillingCycle || "yearly",
        duration: providerSku?.nDuration || 12,
        maxAmount: providerSku?.nMaxAmount || finalPrice,
        offerId: product?.oOfferDetails?.sOfferId || providerSku?.oOfferDetails?.sOfferId || providerSku?.oCouponDetails?.sOfferId || null,
      };
    }
  }

  // SVOD plan with providerSku
  if (selectedPlan?.providerSku?.oPricing) {
    const providerSku = selectedPlan.providerSku;
    const pricing = providerSku.oPricing;
    const finalPrice = providerSku?.oCouponDetails?.nFinalAmount ?? selectedPlan.finalPrice ?? pricing.nPrice;
    return {
      price: finalPrice,
      currency: pricing.sCurrency,
      currencySymbol: pricing.sCurrencySymbol,
      type: "SVOD",
      skuId: providerSku?.sUniqueSkuId,
      pricing: pricing,
      billingCycle: providerSku?.sBillingCycle || "monthly",
      duration: providerSku?.nDuration || 1,
      maxAmount: providerSku?.nMaxAmount || finalPrice * 12,
      offerId: providerSku?.oOfferDetails?.sOfferId || providerSku?.oCouponDetails?.sOfferId || null,
    };
  }

  // TVOD plan with pricing + aProviderSkus
  if (selectedPlan?.pricing) {
    const providerSku = selectedPlan?.aProviderSkus?.[0];
    const skuId = providerSku?.sUniqueSkuId;
    if (!skuId) {
      logger.warn("TVOD: sUniqueSkuId not found");
      return null;
    }
    const finalPrice = providerSku?.oCouponDetails?.nFinalAmount ?? selectedPlan.finalPrice ?? selectedPlan.pricing.nPrice;
    return {
      price: finalPrice,
      currency: selectedPlan.pricing.sCurrency,
      currencySymbol: selectedPlan.pricing.sCurrencySymbol,
      type: "TVOD",
      skuId,
      pricing: selectedPlan.pricing,
      billingCycle: "one_time",
      duration: 1,
      offerId: providerSku?.oOfferDetails?.sOfferId || providerSku?.oCouponDetails?.sOfferId || null,
    };
  }

  // TVOD plan with aProviderSkus only
  if (selectedPlan?.aProviderSkus?.[0]?.oPricing) {
    const providerSku = selectedPlan.aProviderSkus[0];
    const pricing = providerSku.oPricing;
    const finalPrice = providerSku?.oCouponDetails?.nFinalAmount ?? selectedPlan.finalPrice ?? pricing.nPrice;
    return {
      price: finalPrice,
      currency: pricing.sCurrency,
      currencySymbol: pricing.sCurrencySymbol,
      type: "TVOD",
      skuId: providerSku?.sUniqueSkuId,
      pricing,
      billingCycle: "one_time",
      duration: 1,
      offerId: providerSku?.oOfferDetails?.sOfferId || providerSku?.oCouponDetails?.sOfferId || null,
    };
  }

  logger.warn("No valid pricing structure found");
  return null;
};

/**
 * Dynamically loads the Razorpay checkout script.
 * Returns true immediately if already loaded.
 */
let razorpayLoading: Promise<boolean> | null = null;

export const loadRazorpayScript = (): Promise<boolean> => {
  if (razorpayLoading) return razorpayLoading;
  const loading = new Promise<boolean>((resolve) => {
    if (typeof window === "undefined") { resolve(false); return; }
    if (typeof window.Razorpay === "function") { resolve(true); return; }
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/razorpay.js";
    script.onload = () => resolve(true);
    script.onerror = () => { script.remove(); resolve(false); };
    document.body.appendChild(script);
  });
  razorpayLoading = loading;
  // a failed load can be retried
  loading.then((ok) => { if (!ok) razorpayLoading = null; });
  return loading;
};

// ─── Hook ─────────────────────────────────────────────────────────────────────

export const usePaymentHandler = () => {
  const router = useRouter();

  const [userId, setUserId] = useState<string | null>(null);
  const [selectedProfile, setSelectedProfile] = useState<any>(null);

  useEffect(() => {
    if (typeof window !== "undefined") {
      setUserId(localStorage.getItem("user_id"));
      const profile = localStorage.getItem("selectedProfile");
      if (profile) {
        try { setSelectedProfile(JSON.parse(profile)); } catch { /* ignore */ }
      }

      // On page refresh / mount, clear the cached order so the next tap starts a new one.
      // The payment tokens stay: a payment may still be waiting to be verified.
      localStorage.removeItem("payment_init_data");
    }
  }, []);

  const [isProcessing, setIsProcessing] = useState(false);
  const [isPreparing, setIsPreparing] = useState(false);
  const [preparedData, setPreparedData] = useState<PaymentInitData | null>(null);
  const [pollingAttempt, setPollingAttempt] = useState(0);
  const [pollingMaxAttempts, setPollingMaxAttempts] = useState(0);
  const [showProcessingOverlay, setShowProcessingOverlay] = useState(false);
  const [overlayError, setOverlayError] = useState<string | null>(null);

  const RAZORPAY_KEY = process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || "";

  const POLLING_CONFIG = { MAX_ATTEMPTS: 10, RETRY_DELAY_MS: 2000 };
  // UPI intent (GPay / PhonePe / etc.) verify-payment is capped at 5 calls
  const INTENT_POLLING_CONFIG = { MAX_ATTEMPTS: 5, RETRY_DELAY_MS: 3000 };

  // Bumped whenever a new intent poll starts (or on cleanup/unmount) so stale loops stop
  const activePollIdRef = useRef(0);
  useEffect(() => () => { activePollIdRef.current++; }, []);

  // Only the newest checkout may release the Pay button
  const checkoutRef = useRef(0);
  const releaseCheckout = () => {
    checkoutRef.current++;
    setIsProcessing(false);
  };

  // Re-runs verification for the current UPI-app payment
  const recheckRef = useRef<() => void>(() => {});
  const recheckPayment = () => recheckRef.current();

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  // ── LocalStorage helpers ───────────────────────────────────────────────────

  const setPaymentInitData = (data: PaymentInitData | null) => {
    try {
      if (data) {
        localStorage.setItem("payment_init_data", JSON.stringify({
          ...data,
          expiresAt: Date.now() + 30 * 60 * 1000,
          createdAt: Date.now(),
          version: "1.0",
        }));
      } else {
        localStorage.removeItem("payment_init_data");
      }
    } catch (error) {
      logger.error("Failed to store payment data:", error);
    }
  };

  const getPaymentInitData = (): PaymentInitData | null => {
    try {
      const raw = localStorage.getItem("payment_init_data");
      if (!raw) return null;
      const parsed: PaymentInitData & { expiresAt?: number } = JSON.parse(raw);
      if (!parsed.ePaymentGateway || !parsed.sToken) {
        localStorage.removeItem("payment_init_data");
        return null;
      }
      if (parsed.expiresAt && Date.now() > parsed.expiresAt) {
        localStorage.removeItem("payment_init_data");
        return null;
      }
      return parsed;
    } catch (error) {
      logger.error("Failed to retrieve payment data:", error);
      localStorage.removeItem("payment_init_data");
      return null;
    }
  };

  // ── Cleanup ────────────────────────────────────────────────────────────────

  const cleanupPaymentState = () => {
    try {
      setPaymentInitData(null);
      localStorage.removeItem("payment_sToken");
      localStorage.removeItem("payment_sProviderToken");
      localStorage.removeItem("payment_status");
      localStorage.removeItem("payment_razorpay_id");
      localStorage.removeItem("payment_subscription_id");
      localStorage.removeItem("payment_order_id");
    } catch (error) {
      logger.error("Error during payment state cleanup:", error);
    }
    setIsProcessing(false);
    setIsPreparing(false);
    setPreparedData(null);
    setPollingAttempt(0);
    setPollingMaxAttempts(0);
    activePollIdRef.current++;
    setShowProcessingOverlay(false);
    setOverlayError(null);
  };

  const registerPaymentStatus = async (sStatus: PurchaseStatus, sToken: string, ePaymentGateway = "RZP") => {
    try {
      const sessionId = localStorage.getItem("session_id") || "";
      const currentGeoData = getUserGeoLocation();

      const sCountryCode3 = currentGeoData?.country_code || "IN";

      const payload = {
        sStatus,
        sToken,
        ePaymentGateway,
        sCountryCode3,
      };

      logger.info("[registerPaymentStatus] Request payload:", payload);

      await api.post("subscription/register-payment-status", payload, {
        headers: { sessionid: sessionId },
      });
    } catch (err) {
      logger.error("[registerPaymentStatus] Failed to call register-payment-status:", err);
    }
  };

  // ── Polling ────────────────────────────────────────────────────────────────

  const pollVerifyPayment = async (
    verifyPayload: any,
    maxAttempts = POLLING_CONFIG.MAX_ATTEMPTS,
    delayMs = POLLING_CONFIG.RETRY_DELAY_MS,
    shouldStop?: () => boolean
  ) => {
    setPollingMaxAttempts(maxAttempts);
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (shouldStop?.()) {
        setPollingAttempt(0);
        return { success: false, stopped: true, error: "Polling stopped" };
      }
      setPollingAttempt(attempt);
      try {
        const sessionId = localStorage.getItem("session_id");
        const response = await api.post("subscription/verify-payment", verifyPayload, {
          headers: { sessionid: sessionId || "" },
        });

        const verificationData = response.data?.data;
        const metaStatus = response.data?.["meta-data"]?.status;
        const sStatus = verificationData?.sStatus;

        if (sStatus === "SUCCESS" && metaStatus === 200) {
          setPollingAttempt(0);
          return { success: true, data: response.data };
        }
        if (sStatus === "FAILED") {
          setPollingAttempt(0);
          return { success: false, error: "Payment failed" };
        }
        if (sStatus === "CANCELLED") {
          setPollingAttempt(0);
          return { success: false, error: "Payment was cancelled" };
        }

        if (attempt < maxAttempts) {
          await sleep(delayMs);
          continue;
        }
      } catch (error) {
        logger.error(`Polling attempt ${attempt} failed:`, error);
        if (attempt < maxAttempts) {
          await sleep(delayMs);
          continue;
        }
      }
    }
    setPollingAttempt(0);
    return { success: false, timeout: true, error: "Payment verification timeout" };
  };

  // ── Payment success handler ────────────────────────────────────────────────

  const handlePaymentSuccess = async (
    razorpayResponse: any,
    selectedPlan: any,
    pricingData: PricingData,
    paymentMethod = "upi"
  ) => {
    const isSvodPayment = !pricingData?.type || pricingData?.type === "SVOD";

    setShowProcessingOverlay(true);
    setOverlayError(null);

    setPaymentInitData(null);
    localStorage.setItem("payment_status", "PENDING");

    const paymentId = razorpayResponse.razorpay_payment_id;
    localStorage.setItem("payment_razorpay_id", paymentId);
    localStorage.setItem("payment_order_id", razorpayResponse.razorpay_order_id);

    // Retrieve analytics parameters early for reuse in success/failure/error paths
    let campaignId = "";
    let campaignName = "";
    try {
      const rawCampaign = localStorage.getItem("campaign_decoded_data");
      if (rawCampaign) {
        const parsed = JSON.parse(rawCampaign);
        const decoded = parsed.decoded_data;
        campaignId = decoded?.campaign_id || decoded?.id || "";
        campaignName = decoded?.campaign_name || decoded?.name || decoded?.nameAnalytic || "";
      }
    } catch (e) {
      logger.warn("Failed to parse campaign details:", e);
    }
    const devicePayload = buildDevicePayload();
    const sessionId = localStorage.getItem("session_id") || "";

    try {
      const sToken = localStorage.getItem("payment_sToken");
      const sProviderToken = localStorage.getItem("payment_sProviderToken");

      const result = await pollVerifyPayment({
        ePaymentProvider: "RZP",
        sOrderId: paymentId,
        sProviderToken: sProviderToken,
        sToken: sToken,
      });

      if (result.success || !("timeout" in result)) clearPendingPayment();

      if (result.success) {
        const verificationData = result.data?.data;
        localStorage.setItem("payment_status", "SUCCESS");
        setShowProcessingOverlay(false);

        // Match initiated sToken against verify response
        let matchedType: string = pricingData?.type || "SVOD";
        let matchedRecord: any = null;

        if (verificationData && sToken) {
          if (verificationData.subscription?.sToken === sToken) {
            matchedType = "SVOD";
            matchedRecord = verificationData.subscription;
          } else if (Array.isArray(verificationData.oneTime)) {
            const tvodMatch = verificationData.oneTime.find((item: any) => item.sToken === sToken);
            if (tvodMatch) { matchedType = "TVOD"; matchedRecord = tvodMatch; }
          }
          if (!matchedRecord) {
            matchedType = verificationData.planType || pricingData?.type || "SVOD";
            matchedRecord = matchedType === "TVOD"
              ? verificationData.oneTime?.[0] || null
              : verificationData.subscription || null;
          }
        }

        // TVOD optimistic update (localStorage, no Redux)
        if (pricingData?.type === "TVOD" && selectedPlan?.assetId) {
          try {
            localStorage.setItem(`tvod_optimistic_${selectedPlan.assetId}`, JSON.stringify({
              validityDays: selectedPlan.nRentalValidityDays || selectedPlan.nInitialValidityDays || 30,
              purchaseAmount: pricingData.price,
              currency: pricingData.currency,
              paymentId,
            }));
          } catch (error) {
            logger.warn("Optimistic TVOD update failed:", error);
          }
        }

        // Track new unified payment_success event
        try {
          trackEvent("payment_success", {
            payment_id: paymentId,
            order_id: razorpayResponse.razorpay_order_id,
            transaction_id: paymentId,
            amount: pricingData.price,
            currency: pricingData.currency,
            payment_method: paymentMethod,
            payment_provider: "Razorpay",
            campaign_id: campaignId,
            campaign_name: campaignName,
            user_id: userId || "",
            session_id: sessionId,
            deviceTypeCode: devicePayload.deviceTypeCode,
            platform: "web",
            timestamp: new Date().toISOString(),
            payment_status: "success",
          });
        } catch (analyticsErr) {
          logger.error("Failed to track payment success event:", analyticsErr);
        }

        localStorage.removeItem("payment_sToken");
        localStorage.removeItem("payment_sProviderToken");

        // Persist subscription data (replaces Redux updateSubscription)
        if (matchedType === "SVOD" && matchedRecord) {
          localStorage.setItem("subscriptionData", JSON.stringify({
            planType: verificationData?.planType || "SVOD",
            subscriptionData: matchedRecord,
          }));
        }

        localStorage.setItem("payment_success_state", JSON.stringify({
          planModel: selectedPlan,
          userData: { user_id: localStorage.getItem("user_id") },
          // lets /success ask the server again before showing anything
          verifyPayload: { ePaymentProvider: "RZP", sOrderId: paymentId, sProviderToken, sToken },
          paymentType: matchedType,
          matchedType,
          matchedRecord,
          verificationData,
          sToken,
        }));

        return { success: true };
      }

      // Verification failed
      localStorage.setItem("payment_status", "FAILED");
      // No answer is not the same as a failed payment: warn against paying twice
      const errorMessage = "timeout" in result
        ? "We couldn't confirm your payment yet. If money was deducted, please don't pay again."
        : (result as any).error || "Payment verification failed";

      // Track new unified payment_failure event
      try {
        trackEvent("payment_failure", {
          payment_id: paymentId,
          order_id: razorpayResponse.razorpay_order_id,
          transaction_id: paymentId,
          amount: pricingData.price,
          currency: pricingData.currency,
          payment_method: paymentMethod,
          payment_provider: "Razorpay",
          failure_reason: errorMessage,
          error_code: "verification_failed",
          campaign_id: campaignId,
          campaign_name: campaignName,
          user_id: userId || "",
          session_id: sessionId,
          deviceTypeCode: devicePayload.deviceTypeCode,
          platform: "web",
          timestamp: new Date().toISOString(),
          payment_status: "failure",
        });
      } catch (analyticsErr) {
        logger.error("Failed to track payment failure (verification failed):", analyticsErr);
      }

      setOverlayError(errorMessage);
      setTimeout(() => {
        setShowProcessingOverlay(false);
        setOverlayError(null);
      }, 2000);
      return { success: false, error: errorMessage };

    } catch (err: unknown) {
      logger.error("Payment handling error:", err);
      localStorage.setItem("payment_status", "ERROR");
      const errorMessage = err instanceof Error ? err.message : "Payment verification failed";

      // Track new unified payment_failure event
      try {
        trackEvent("payment_failure", {
          payment_id: paymentId,
          order_id: razorpayResponse.razorpay_order_id,
          transaction_id: paymentId,
          amount: pricingData.price,
          currency: pricingData.currency,
          payment_method: paymentMethod,
          payment_provider: "Razorpay",
          failure_reason: errorMessage,
          error_code: "handling_error",
          campaign_id: campaignId,
          campaign_name: campaignName,
          user_id: userId || "",
          session_id: sessionId,
          deviceTypeCode: devicePayload.deviceTypeCode,
          platform: "web",
          timestamp: new Date().toISOString(),
          payment_status: "failure",
        });
      } catch (analyticsErr) {
        logger.error("Failed to track payment failure (handling error):", analyticsErr);
      }

      setOverlayError(errorMessage);
      setTimeout(() => {
        setShowProcessingOverlay(false);
        setOverlayError(null);
      }, 2000);
      toast.error(errorMessage);
      return { success: false, error: errorMessage };
    }
  };

  // Other pages and Back remove the tokens, so put the saved ones back before verifying
  const restorePendingPayment = (skuId: string) => {
    const pending = readPendingPayment(localStorage.getItem("user_id"), skuId);
    if (pending) {
      localStorage.setItem("payment_sToken", pending.sToken);
      localStorage.setItem("payment_sProviderToken", pending.sProviderToken);
    }
    return pending;
  };

  // ── Payment interrupted by a reload ────────────────────────────────────────
  // Returns null when there is nothing to report.
  const resumePendingPayment = async (selectedPlan: any, pricingData: PricingData) => {
    const pending = restorePendingPayment(pricingData.skuId);
    if (!pending) return null;

    const pollId = ++activePollIdRef.current;
    const result = await pollVerifyPayment({
      ePaymentProvider: pending.gateway,
      sOrderId: pending.orderId,
      sProviderToken: pending.sProviderToken,
      sToken: pending.sToken,
    }, INTENT_POLLING_CONFIG.MAX_ATTEMPTS, INTENT_POLLING_CONFIG.RETRY_DELAY_MS,
      () => pollId !== activePollIdRef.current);

    // a newer payment took over
    if ("stopped" in result) return null;
    if ("timeout" in result) return { success: false, pending: true };
    if (!result.success) {
      clearPendingPayment();
      return { success: false, error: result.error };
    }
    await registerPaymentStatus(PurchaseStatus.SUCCESS, pending.sToken, pending.gateway);
    return handlePaymentSuccess(
      { razorpay_payment_id: pending.orderId, razorpay_order_id: pending.orderId },
      selectedPlan,
      pricingData,
      pending.method
    );
  };

  // ── Return from redirect checkout ──────────────────────────────────────────
  // Without a redirect result in the URL, looks for an interrupted payment instead.
  const completeRedirectPayment = async (selectedPlan: any, pricingData: PricingData) => {
    const url = new URL(window.location.href);
    const paymentId = url.searchParams.get("razorpay_payment_id");
    const paymentError = url.searchParams.get("payment_error");
    if (!paymentId && !paymentError) return resumePendingPayment(selectedPlan, pricingData);

    const orderId = url.searchParams.get("razorpay_order_id") || "";
    ["razorpay_payment_id", "razorpay_order_id", "razorpay_signature", "payment_error"]
      .forEach((key) => url.searchParams.delete(key));
    window.history.replaceState(null, "", url.toString());

    const pending = restorePendingPayment(pricingData.skuId);
    const sToken = localStorage.getItem("payment_sToken");
    if (!paymentId) {
      // An error can arrive for a payment that went through, so verify before recording it
      const checked = await resumePendingPayment(selectedPlan, pricingData);
      if (checked?.success) return checked;
      // no answer yet: keep the record, so the next visit checks again
      if (pending && !(checked && "pending" in checked)) await registerPaymentStatus(PurchaseStatus.FAILED, pending.sToken, pending.gateway);
      return { success: false, error: paymentError as string };
    }
    if (sToken) await registerPaymentStatus(PurchaseStatus.SUCCESS, sToken);
    return handlePaymentSuccess(
      { razorpay_payment_id: paymentId, razorpay_order_id: orderId },
      selectedPlan,
      pricingData,
      sessionStorage.getItem("redirect_payment_method") || "card"
    );
  };

  // ── STEP 1: preparePayment ─────────────────────────────────────────────────
  // Call on page load / before button click (async — no gesture needed).
  // Also loads the Razorpay script so executePayment can run synchronously.

  const preparePayment = async (selectedPlan: any, paymentMethod: string, cardNumber?: string, nAmountOverride?: number): Promise<PaymentInitData | null> => {
    try {
      setIsPreparing(true);

      // Card IIN = first 6 digits of the card number (sent only for card payments)
      const sIin = paymentMethod === "card" ? (cardNumber || "").replace(/\D/g, "").slice(0, 6) : "";

      const pricingData = getPricingData(selectedPlan);
      if (!pricingData) throw new Error("Invalid pricing");

      // Pre-load Razorpay script while we're already in async territory
      const scriptLoaded = await loadRazorpayScript();
      if (!scriptLoaded) throw new Error("Failed to load Razorpay SDK. Please check your network and try again.");

      // Use cache if same SKU, same payment method and (for card) same IIN
      const cached = getPaymentInitData();
      if (
        cached?.oOrderDetails &&
        cached?.skuId === pricingData.skuId &&
        cached?.paymentMethod === paymentMethod &&
        (cached?.sIin || "") === sIin
      ) {
        setPreparedData(cached);
        setIsPreparing(false);
        return cached;
      }

      setPaymentInitData(null);

      const userPhone = localStorage.getItem("user_phone") || selectedProfile?.sPhone || "";
      const userPhoneCode = localStorage.getItem("user_phone_code") || selectedProfile?.sPhoneCode || appConfig.DEFAULT_MOBILE_NUMBER_CODE;
      const currentGeoData = getUserGeoLocation();

      let sUtmSource = "";
      if (typeof window !== "undefined") {
        const sourceLink = localStorage.getItem("source_link") || window.location.href;
        try {
          const urlObj = new URL(sourceLink);
          sUtmSource = urlObj.searchParams.get("utm_source") || "";
        } catch (e) {
          // Fallback if URL parsing fails
          const match = sourceLink.match(/[?&]utm_source=([^&]+)/);
          if (match) sUtmSource = match[1];
        }
      }

      const appliedCoupon = new URLSearchParams(window.location.search).get("sCouponCode") || null;

      let finalOfferId = pricingData.offerId ||
        selectedPlan?.providerSku?.oOfferDetails?.sOfferId ||
        selectedPlan?.oSubscriptionGroup?.aSubscriptionProducts?.[0]?.oOfferDetails?.sOfferId ||
        selectedPlan?.oSubscriptionGroup?.aSubscriptionProducts?.[0]?.aProviderSkus?.[0]?.oOfferDetails?.sOfferId ||
        null;

      if (appliedCoupon) {
        finalOfferId = null;
      }

      const payload = {
        iProviderSkuId: pricingData.skuId,
        nAmount: nAmountOverride ?? pricingData.price,
        sCity: currentGeoData?.city || "",
        sCountryCode2: currentGeoData?.country_code || appConfig.DEFAULT_COUNTRY_NAME,
        sCurrencyCode: pricingData.currency || "INR",
        sState: currentGeoData?.region || "",
        sUserId: userId || "",
        sPaymentMethod: paymentMethod,
        sPhone: userPhone,
        sPhoneCode: userPhoneCode,
        sOfferId: finalOfferId,
        sEmail: localStorage.getItem("user_email") || null,
        sCouponCode: appliedCoupon,
        sUtmSource: sUtmSource,
        ...(sIin ? { sIin } : {}),
      };

      const sessionId = localStorage.getItem("session_id");
      const response: any = await api.post("subscription/initiate-payment", payload, {
        headers: { sessionid: sessionId || "" },
      });

      logger.info("Initiate Payment Response:", response);

      const metaData = response?.data?.["meta-data"] || response?.data?.metaData;
      if (metaData?.status && metaData.status >= 400) {
        throw new Error(metaData.message || "Failed to initiate payment");
      }

      const newInitiateData = response?.data?.data?.initiateData || response?.data?.initiateData || response?.initiateData;
      if (!newInitiateData) {
        throw new Error(`Invalid initiate response: ${JSON.stringify(response?.data || response)}`);
      }

      // Register status as INITIATED
      registerPaymentStatus(PurchaseStatus.INITIATED, newInitiateData.sToken, newInitiateData.ePaymentProvider || "RZP");

      localStorage.setItem("payment_sToken", newInitiateData.sToken);
      localStorage.setItem("payment_sProviderToken", newInitiateData.sProviderToken);

      const data: PaymentInitData = {
        ePaymentGateway: newInitiateData?.ePaymentProvider,
        sToken: newInitiateData?.sToken,
        oOrderDetails: newInitiateData?.oOrderDetails,
        skuId: pricingData.skuId,
        paymentMethod: paymentMethod,
        ...(sIin ? { sIin } : {}),
      };

      setPaymentInitData(data);
      setPreparedData(data);
      setIsPreparing(false);
      // Free-flow fields are returned only, not persisted with the cached init data
      return {
        ...data,
        isFreeSuccess: newInitiateData?.isFreeSuccess,
        oVerifyRes: newInitiateData?.oVerifyRes,
        oOfferDetails: newInitiateData?.oOfferDetails,
      };
    } catch (err: unknown) {
      logger.error("preparePayment failed:", err);
      setIsPreparing(false);
      const isAlreadyActive = err instanceof Error && err.message === "Your subscription plan is already active";
      if (isAlreadyActive) {
        return { isAlreadyActive: true } as any;
      }
      toast.error(err instanceof Error ? err.message : "Failed to prepare payment. Please try again.");
      return null;
    }
  };

  // ── STEP 2: executePayment ─────────────────────────────────────────────────
  // Call synchronously inside the button click handler.
  // No await here — createPayment must fire within the same user gesture tick.

  const executePayment = (
    selectedPlan: any, paymentMethod: string, paymentDetails: any, pricingData: PricingData, initiateData: PaymentInitData, intentApp?: string, onPending?: () => void): Promise<any> => {
    const checkout = ++checkoutRef.current;
    // A redirect checkout leaves the page on purpose, so it must not arm the leave-page warning
    const redirects = !intentApp && !!process.env.NEXT_PUBLIC_RAZORPAY_CALLBACK_URL && isInAppBrowser();
    if (!redirects) setIsProcessing(true);

    return new Promise((resolve, reject) => {
      let isResolved = false;
      try {
        // Script must already be loaded by preparePayment
        if (typeof window.Razorpay !== "function") {
          reject(new Error("Razorpay is not available. Please tap 'Pay' again."));
          return;
        }

        const orderDetails = initiateData.oOrderDetails;
        const notes = orderDetails?.notes || {};

        const paymentData: Record<string, any> = {
          amount: orderDetails.amount,
          currency: orderDetails.currency || "INR",
          order_id: orderDetails.order_id,
          email: notes.email || localStorage.getItem("user_email") || "customer@razorpay.com",
          contact: notes.contact || localStorage.getItem("user_phone") || "9999999999",
        };
        if (orderDetails.customer_id) paymentData.customer_id = orderDetails.customer_id;
        if (pricingData?.type === "SVOD") paymentData.recurring = 1;

        if (paymentMethod === "upi") {
          paymentData.method = "upi";
          if (intentApp) {
            paymentData.upi = { flow: "intent" };
            // Note: `recurring = 1` is already set above if SVOD
          } else {
            paymentData.vpa = paymentDetails.upiId;
          }
        } else if (paymentMethod === "card") {
          paymentData.method = "card";
          paymentData["card[number]"] = paymentDetails.card.number.replace(/\s/g, "");
          paymentData["card[expiry_month]"] = paymentDetails.card.month;
          paymentData["card[expiry_year]"] = paymentDetails.card.year;
          paymentData["card[cvv]"] = paymentDetails.card.cvv;
          paymentData["card[name]"] = paymentDetails.card.name;
        }

        // In-app browsers block the bank's pop-up, so redirect. The callback is a backend URL that
        // verifies the signature and sends the browser back to return_url.
        const callbackUrl = process.env.NEXT_PUBLIC_RAZORPAY_CALLBACK_URL;
        if (callbackUrl && !intentApp && isInAppBrowser()) {
          const url = new URL(callbackUrl);
          url.searchParams.set("return_url", window.location.href);
          paymentData.callback_url = url.toString();
          paymentData.redirect = true;
          sessionStorage.setItem("redirect_payment_method", paymentMethod);
        }

        savePendingPayment({
          userId: localStorage.getItem("user_id") || "",
          skuId: pricingData.skuId,
          orderId: orderDetails.order_id || "",
          sToken: initiateData.sToken,
          sProviderToken: localStorage.getItem("payment_sProviderToken") || "",
          gateway: initiateData.ePaymentGateway || "RZP",
          method: paymentMethod,
        });

        // Synchronous construction — preserves user gesture ✅
        const rzp = new window.Razorpay({ key: RAZORPAY_KEY });

        if (typeof rzp.createPayment !== "function") {
          reject(new Error("Razorpay createPayment not available. Please refresh and try again."));
          return;
        }



        rzp.on("payment.success", async (response: any) => {
          if (isResolved) return;
          isResolved = true;
          console.log("Successs---->> response---->>", response)
          toast.success("Payment successful! Verifying...");
          // window.alert("Congratulation! Payment successful.");

          if (initiateData?.sToken) {
            await registerPaymentStatus(PurchaseStatus.SUCCESS, initiateData.sToken, initiateData.ePaymentGateway || "RZP");
          }

          resolve(await handlePaymentSuccess({
            razorpay_payment_id: response.razorpay_payment_id,
            razorpay_order_id: response.razorpay_order_id,
            razorpay_signature: response.razorpay_signature,
          }, selectedPlan, pricingData, paymentMethod));
        });

        rzp.on("payment.error", async (error: any) => {
          if (isResolved) return;
          isResolved = true;
          const errPayload = error instanceof Error ? error.message : JSON.stringify(error);
          logger.error(`Payment error: ${errPayload}`);
          const msg = error?.error?.description || error?.error?.reason || "Payment failed. Please try again.";
          const errPaymentId = error?.error?.metadata?.payment_id || error?.metadata?.payment_id;
          const errOrderId = error?.error?.metadata?.order_id || error?.metadata?.order_id || orderDetails?.order_id;
          const errCode = error?.error?.code || error?.code;

          // FULL-PROOF FIX for intent issues:
          // In intent flows, the modal might close and fire an error (like 'payment_cancelled') 
          // while the payment actually succeeded or is pending verification. 
          // We must check our verify API first before throwing an error.
          if (initiateData?.sToken) {
            try {
              const sProviderToken = localStorage.getItem("payment_sProviderToken");
              if (sProviderToken) {
                // Poll using the payment ID if available, otherwise order ID
                const result = await pollVerifyPayment({
                  ePaymentProvider: initiateData.ePaymentGateway || "RZP",
                  sOrderId: errPaymentId || errOrderId || initiateData.oOrderDetails?.order_id || "",
                  sProviderToken,
                  sToken: initiateData.sToken,
                }, INTENT_POLLING_CONFIG.MAX_ATTEMPTS, 2000); // 5 attempts for error fallback

                if (result.success) {
                  // It actually succeeded!
                  toast.success("Payment successful! Verified.");
                  await registerPaymentStatus(PurchaseStatus.SUCCESS, initiateData.sToken, initiateData.ePaymentGateway || "RZP");

                  resolve(await handlePaymentSuccess({
                    razorpay_payment_id: errPaymentId || errOrderId || initiateData.oOrderDetails?.order_id || "",
                    razorpay_order_id: errOrderId || initiateData.oOrderDetails?.order_id || "",
                    razorpay_signature: "",
                  }, selectedPlan, pricingData, paymentMethod));
                  return; // Don't proceed to fail the payment
                }
              }
            } catch (pollErr) {
              logger.warn("Fallback polling during error failed", pollErr);
            }

            const isCancelled = msg.toLowerCase().includes("cancel") ||
              (error?.error?.reason === "payment_cancelled") ||
              (error?.reason === "payment_cancelled");
            const finalStatus = isCancelled ? PurchaseStatus.CANCELLED : PurchaseStatus.FAILED;
            await registerPaymentStatus(finalStatus, initiateData.sToken, initiateData.ePaymentGateway || "RZP");
          }

          clearPendingPayment();
          toast.error(msg);
          setIsProcessing(false);

          // Track new unified payment_failure event
          try {
            const rawCampaign = localStorage.getItem("campaign_decoded_data");
            let campaignId = "";
            let campaignName = "";
            if (rawCampaign) {
              const parsed = JSON.parse(rawCampaign);
              const decoded = parsed.decoded_data;
              campaignId = decoded?.campaign_id || decoded?.id || "";
              campaignName = decoded?.campaign_name || decoded?.name || decoded?.nameAnalytic || "";
            }

            const devicePayload = buildDevicePayload();
            const sessionId = localStorage.getItem("session_id") || "";

            trackEvent("payment_failure", {
              payment_id: errPaymentId || null,
              order_id: errOrderId || null,
              transaction_id: errPaymentId || null,
              amount: pricingData.price,
              currency: pricingData.currency,
              payment_method: paymentMethod,
              payment_provider: "Razorpay",
              failure_reason: msg,
              error_code: errCode ? String(errCode) : null,
              campaign_id: campaignId,
              campaign_name: campaignName,
              user_id: userId || "",
              session_id: sessionId,
              deviceTypeCode: devicePayload.deviceTypeCode,
              platform: "web",
              timestamp: new Date().toISOString(),
              payment_status: "failure",
            });
          } catch (analyticsErr) {
            logger.error("Failed to track payment failure (checkout error):", analyticsErr);
          }

          reject(new Error(msg));
        });

        if (initiateData?.sToken) {
          registerPaymentStatus(PurchaseStatus.PENDING, initiateData.sToken, initiateData.ePaymentGateway || "RZP");
        }

        if (intentApp) {
          if (intentApp === "any") {
            rzp.createPayment(paymentData);
          } else {
            rzp.createPayment(paymentData, { app: intentApp === "google_pay" ? "gpay" : intentApp });
          }

          // Proactive polling for intent (since Razorpay callbacks may never fire upon return)
          if (initiateData?.sToken) {
            const sProviderToken = localStorage.getItem("payment_sProviderToken");
            if (sProviderToken) {
              // Max 5 verify-payment calls; stops early once a Razorpay callback
              // resolves this payment or a newer intent payment starts
              const pollId = ++activePollIdRef.current;
              const isStale = () => isResolved || pollId !== activePollIdRef.current;
              let checking = false;
              const check = () => {
                if (checking || isStale()) return;
                checking = true;
                pollVerifyPayment({
                ePaymentProvider: initiateData.ePaymentGateway || "RZP",
                sOrderId: initiateData.oOrderDetails?.order_id || initiateData.sOrderId,
                sProviderToken,
                sToken: initiateData.sToken,
              },
                INTENT_POLLING_CONFIG.MAX_ATTEMPTS,
                INTENT_POLLING_CONFIG.RETRY_DELAY_MS,
                isStale
              )
                .then(async (result) => {
                  if (isResolved || result.stopped) return;
                  // The user may still be entering their PIN: keep listening, don't report a failure
                  // ("Other" reports success only: we can't tell which app the user ended up in)
                  if (!result.success && (intentApp === "any" || "timeout" in result)) {
                    onPending?.();
                    return;
                  }

                  if (result.success) {
                    isResolved = true;
                    toast.success("Payment successful! Verified.");
                    await registerPaymentStatus(PurchaseStatus.SUCCESS, initiateData.sToken, initiateData.ePaymentGateway || "RZP");
                    resolve(await handlePaymentSuccess({
                      razorpay_payment_id: initiateData.oOrderDetails?.order_id || "",
                      razorpay_order_id: initiateData.oOrderDetails?.order_id || "",
                      razorpay_signature: "",
                    }, selectedPlan, pricingData, paymentMethod));
                  } else {
                    clearPendingPayment();
                    isResolved = true;
                    toast.error(result.error || "Payment verification failed or timed out.");
                    reject(new Error(result.error || "Payment verification failed or timed out."));
                  }
                })
                .catch(() => { /* ignore */ })
                  .finally(() => { checking = false; });
              };
              // Coming back from the UPI app is when the answer is most likely to have changed
              const onReturn = () => {
                if (isStale()) document.removeEventListener("visibilitychange", onReturn);
                else if (document.visibilityState === "visible") check();
              };
              document.addEventListener("visibilitychange", onReturn);
              recheckRef.current = check;
              check();
            }
          }
        } else {
          rzp.createPayment(paymentData);
        }
      } catch (error) {
        logger.error("executePayment error:", error);
        clearPendingPayment();

        // Track new unified payment_failure event
        try {
          const rawCampaign = localStorage.getItem("campaign_decoded_data");
          let campaignId = "";
          let campaignName = "";
          if (rawCampaign) {
            const parsed = JSON.parse(rawCampaign);
            const decoded = parsed.decoded_data;
            campaignId = decoded?.campaign_id || decoded?.id || "";
            campaignName = decoded?.campaign_name || decoded?.name || decoded?.nameAnalytic || "";
          }

          const devicePayload = buildDevicePayload();
          const sessionId = localStorage.getItem("session_id") || "";

          trackEvent("payment_failure", {
            payment_id: null,
            order_id: initiateData?.oOrderDetails?.order_id || null,
            transaction_id: null,
            amount: pricingData.price,
            currency: pricingData.currency,
            payment_method: paymentMethod,
            payment_provider: "Razorpay",
            failure_reason: error instanceof Error ? error.message : "Execution error",
            error_code: "execution_error",
            campaign_id: campaignId,
            campaign_name: campaignName,
            user_id: userId || "",
            session_id: sessionId,
            device_type: devicePayload.deviceTypeCode,
            platform: "web",
            timestamp: new Date().toISOString(),
            payment_status: "failure",
          });
        } catch (analyticsErr) {
          logger.error("Failed to track payment failure (execute error):", analyticsErr);
        }

        reject(error);
      }
    }).finally(() => {
      if (checkout === checkoutRef.current) setIsProcessing(false);
    });
  };

  // ── initiatePayment (backward compat) ─────────────────────────────────────

  const initiatePayment = async (selectedPlan: any, options: InitiateOptions = {}): Promise<any> => {
    try {
      setIsProcessing(true);

      const pricingData = getPricingData(selectedPlan);
      if (!pricingData) {
        toast.error("Invalid pricing");
        setIsProcessing(false);
        return { success: false, error: "Invalid pricing" };
      }

      let initiateData: PaymentInitData | null = preparedData || getPaymentInitData();
      if (!initiateData?.oOrderDetails) {
        initiateData = await preparePayment(selectedPlan, options?.paymentMethod || "upi", options?.card?.number);
        if (!initiateData) {
          setIsProcessing(false);
          return { success: false, error: "Failed to prepare payment" };
        }
        if ((initiateData as any).isAlreadyActive) {
          setIsProcessing(false);
          return { success: false, error: "Your subscription plan is already active", isAlreadyActive: true };
        }
      }

      const result = await executePayment(
        selectedPlan,
        options?.paymentMethod || "upi",
        { upiId: options?.upiId, card: options?.card },
        pricingData,
        initiateData
      );
      return result;

    } catch (err: unknown) {
      logger.error("Payment initiation failed:", err);
      toast.error(err instanceof Error ? err.message : "Payment failed");
      setIsProcessing(false);

      // Track new unified payment_failure event
      try {
        const rawCampaign = localStorage.getItem("campaign_decoded_data");
        let campaignId = "";
        let campaignName = "";
        if (rawCampaign) {
          const parsed = JSON.parse(rawCampaign);
          const decoded = parsed.decoded_data;
          campaignId = decoded?.campaign_id || decoded?.id || "";
          campaignName = decoded?.campaign_name || decoded?.name || decoded?.nameAnalytic || "";
        }

        const devicePayload = buildDevicePayload();
        const sessionId = localStorage.getItem("session_id") || "";
        const pricing = selectedPlan ? getPricingData(selectedPlan) : null;

        trackEvent("payment_failure", {
          payment_id: null,
          order_id: null,
          transaction_id: null,
          amount: pricing?.price || null,
          currency: pricing?.currency || null,
          payment_method: options?.paymentMethod || "upi",
          payment_provider: "Razorpay",
          failure_reason: err instanceof Error ? err.message : "Initiation error",
          error_code: "initiation_error",
          campaign_id: campaignId,
          campaign_name: campaignName,
          user_id: userId || "",
          session_id: sessionId,
          device_type: devicePayload.deviceTypeCode,
          platform: "web",
          timestamp: new Date().toISOString(),
          payment_status: "failure",
        });
      } catch (analyticsErr) {
        logger.error("Failed to track payment failure (initiate error):", analyticsErr);
      }

      return { success: false, error: err instanceof Error ? err.message : "Payment failed" };
    }
  };

  return {
    preparePayment,
    executePayment,
    initiatePayment,
    isProcessing,
    completeRedirectPayment,
    releaseCheckout,
    recheckPayment,
    isPreparing,
    preparedData,
    pollingAttempt,
    pollingMaxAttempts,
    cleanupPaymentState,
    showPaymentDetailsModal: false,
    setShowPaymentDetailsModal: () => { },
    showCardTypeMismatchModal: false,
    setShowCardTypeMismatchModal: () => { },
    mismatchCardType: "",
    setMismatchCardType: () => { },
    showProcessingOverlay,
    overlayError,
  };
};

// ─── Card recurring eligibility check ────────────────────────────────────────

export const checkCardRecurringEligibility = async (
  cardNumber: string
): Promise<{ eligible: boolean; error: string | null; cardDetails: any }> => {
  try {
    const iin = cardNumber.replace(/\s/g, "").slice(0, 6);
    if (iin.length < 6) {
      return { eligible: false, error: "Please enter a valid card number", cardDetails: null };
    }

    const sessionId = localStorage.getItem("session_id") || "";
    if (!sessionId) return { eligible: true, error: null, cardDetails: null };

    const response = await api.post(
      "subscription/check-card-recurring-eligibility",
      { iin },
      { headers: { sessionid: sessionId } }
    );

    const cardDetails = (response as any).data?.data?.oCardDetails
      || (response as any).data?.oCardDetails
      || null;

    if (!cardDetails) return { eligible: true, error: null, cardDetails: null };

    if (cardDetails?.recurring?.available !== true) {
      return {
        eligible: false,
        error: "This card does not support recurring payments. Please use a different card.",
        cardDetails,
      };
    }

    return { eligible: true, error: null, cardDetails };

  } catch (err: unknown) {
    logger.warn("Card eligibility check failed, proceeding with payment:", err instanceof Error ? err.message : err);
    return { eligible: true, error: null, cardDetails: null };
  }
};

export default usePaymentHandler;
