"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { toast } from "react-hot-toast";
import { FiChevronUp, FiChevronDown, FiChevronLeft, FiEye, FiEyeOff } from "react-icons/fi";
import SubscriptionPlanCard from "./SubscriptionPlanCard";
import { usePaymentHandler, getPricingData, checkCardRecurringEligibility, loadRazorpayScript } from "../../hooks/usePaymentHandler";
import { getUserGeoLocation, clearUserDataAndReload } from "../../utils/userUtil";
import { PAYMENT_METHOD, PaymentType, PurchaseStatus } from "@/enums/enums";
import { redirectAfterPurchaseSuccess } from "@/utils/successRedirect";
import { fetchOfferByCampaignCached } from "@/features/offer/hooks/useOfferByCampaign";
import PhoneCollectModal from "./PhoneCollectModal";
import { GoldRestrictionModal } from "@/components/GoldRestrictionModal";
import { SuccessScreen } from "@/components/SuccessScreen";
import { FailureScreen } from "@/components/FailureScreen";
import { trackEvent } from "@/services/analytics/events";
import "./payment.css";
import { appConfig } from "@/lib/config/app.config";
import { useBootstrap } from "@/lib/bootstrap/BootstrapContext";
import { logger } from "@/lib/logger/logger";
import api from "@/utils/apiClient";

function PaymentPage() {
  const router = useRouter();
  const { isAppReady } = useBootstrap();
  const [selectedPlan, setSelectedPlan] = useState<any>(null);
  const [isMounted, setIsMounted] = useState(false);
  const [isAuthorized, setIsAuthorized] = useState(false);
  const [countryCode, setCountryCode] = useState(appConfig.DEFAULT_COUNTRY_NAME);
  const [osPlatform, setOsPlatform] = useState<"android" | "ios" | "web">("web");
  const [upiApps, setUpiApps] = useState<any[]>([]);
  const [activeAppLoader, setActiveAppLoader] = useState<string | null>(null);
  const [appliedCoupon, setAppliedCoupon] = useState<string | null>(null);
  const [lockTimeLeft, setLockTimeLeft] = useState<number | null>(null);
  const [isNavigating, setIsNavigating] = useState(false);
  // paymentType is read from the GET_OFFER_BY_CAMPAIGN response, or from the validate-code
  // response (sessionStorage "coupon_payment_type") when a coupon was redeemed
  const [isFreePayment, setIsFreePayment] = useState(false);
  const [isPaymentTypeResolved, setIsPaymentTypeResolved] = useState(false);
  // Success details for the free flow, taken from the initiate-payment response
  const [freeSuccessData, setFreeSuccessData] = useState<{
    planTitle: string;
    discountLabel: string;
    offerName: string;
    validTill: string;
  } | null>(null);
  const [isCheckingGold, setIsCheckingGold] = useState(false);

  const getCouponFromUrl = () => new URLSearchParams(window.location.search).get("sCouponCode");

  const handleCouponExpire = () => {
    const expiredCoupon = getCouponFromUrl();
    const pendingCampaignId = sessionStorage.getItem("pending_campaign_id");
    trackEvent("event_expired", {
      coupon_code: expiredCoupon || "",
      plan_id: selectedPlan?.iSubscriptionGroupId || "",
      plan_name: selectedPlan?.sTitle || selectedPlan?.sProductName || "",
      campaign_id: pendingCampaignId || "",
    });

    sessionStorage.removeItem("coupon_lock_minutes");
    sessionStorage.removeItem("coupon_lock_timestamp");
    sessionStorage.removeItem("coupon_payment_type");
    setAppliedCoupon(null);
    setLockTimeLeft(null);
    toast.dismiss();
    toast.error("Your coupon code has expired. The price has been updated.");

    if (pendingCampaignId) {
      router.push(`/campaign/${pendingCampaignId}`);
    } else {
      router.push("/");
    }
  };

  const getSuccessPath = () => {
    const sCouponCode = getCouponFromUrl();
    return sCouponCode ? `/success?sCouponCode=${encodeURIComponent(sCouponCode)}` : "/success";
  };

  const formatTime = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  const RAZORPAY_KEY = process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || "";

  const {
    preparePayment,
    executePayment,
    isProcessing,
    isPreparing,
    preparedData,
    showProcessingOverlay,
    pollingAttempt,
    pollingMaxAttempts,
    overlayError,
    completeRedirectPayment,
  } = usePaymentHandler();

  const redirectHandled = useRef(false);
  useEffect(() => {
    if (redirectHandled.current || !isAppReady || !isAuthorized || !selectedPlan) return;
    const pricing = getPricingData(selectedPlan);
    if (!pricing) return;
    redirectHandled.current = true;
    completeRedirectPayment(selectedPlan, pricing).then((res) => {
      if (!res) return;
      if (res.success) {
        setIsNavigating(true);
        router.push(getSuccessPath());
      } else {
        setFailedErrorMsg(res.error || "Payment failed. Please try again.");
        setShowFailedPopup(true);
      }
    });
  }, [isAppReady, isAuthorized, selectedPlan]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const sessionId = localStorage.getItem("session_id");
      const userId = localStorage.getItem("user_id");
      const stored = localStorage.getItem("selectedPlan");

      if (!sessionId || !userId || !stored) {
        toast.dismiss();
        toast.error("Please log in first.");
        router.push("/");
        return;
      }

      setIsAuthorized(true);

      const historyRaw = localStorage.getItem("screen_history");
      let history = historyRaw ? JSON.parse(historyRaw) : [];
      const currentScreen = "/payment";
      
      if (history[history.length - 1] !== currentScreen) {
        history.push(currentScreen);
        localStorage.setItem("screen_history", JSON.stringify(history));
      }

      // Removed trackLoginCompleted from here


      if (stored) {
        try {
          const parsed = JSON.parse(stored);
          setSelectedPlan(parsed);
        } catch (e) {
          // console.error("Failed to parse selected plan:", e);
        }
      }
      const geoData = getUserGeoLocation();
      if (geoData?.country_code) {
        setCountryCode(geoData.country_code);
      }

      // OS Detection for UPI Intent
      const ua = navigator.userAgent.toLowerCase();
      let platform: "android" | "ios" | "web" = "web";
      if (/android/.test(ua)) platform = "android";
      else if (/iphone|ipad|ipod/.test(ua)) platform = "ios";
      setOsPlatform(platform);

      if (platform === "ios") {
        setUpiApps(["google_pay", "phonepe", "paytm", "bhim", "cred"]);
      }
    }
    setIsMounted(true);

    // Read applied coupon from search params
    const urlCoupon = getCouponFromUrl();
    if (urlCoupon) {
      setAppliedCoupon(urlCoupon);

      const lockMinutesStr = sessionStorage.getItem("coupon_lock_minutes");
      const lockTimestampStr = sessionStorage.getItem("coupon_lock_timestamp");
      if (lockMinutesStr && lockTimestampStr) {
        const lockMinutes = parseInt(lockMinutesStr, 10);
        const lockTimestamp = parseInt(lockTimestampStr, 10);
        const expireTime = lockTimestamp + (lockMinutes * 60 * 1000);
        const remainingMs = expireTime - Date.now();
        if (remainingMs > 0) {
          setLockTimeLeft(Math.floor(remainingMs / 1000));
        } else {
          handleCouponExpire();
        }
      }
    }
  }, [router, RAZORPAY_KEY]);

  // Resolve paymentType for the campaign this payment came from
  useEffect(() => {
    if (!isAppReady || !isAuthorized) return;
    // Validate-code response for the redeemed coupon marked the campaign as free
    const isCouponFree =
      !!getCouponFromUrl() && sessionStorage.getItem("coupon_payment_type") === PaymentType.FREE;
    const pendingCampaignId = sessionStorage.getItem("pending_campaign_id");
    if (!pendingCampaignId) {
      setIsFreePayment(isCouponFree);
      setIsPaymentTypeResolved(true);
      return;
    }
    fetchOfferByCampaignCached(pendingCampaignId, getCouponFromUrl() || "")
      .then((res: any) => {
        const offerData = res?.data?.data || res?.data || res || {};
        setIsFreePayment(isCouponFree || offerData?.campaignDetails?.paymentType === PaymentType.FREE);
      })
      .catch(() => setIsFreePayment(isCouponFree))
      .finally(() => setIsPaymentTypeResolved(true));
  }, [isAppReady, isAuthorized]);

  // Countdown Timer for Coupon Lock
  useEffect(() => {
    if (lockTimeLeft === null) return;
    if (isProcessing || isPreparing) {
      setLockTimeLeft(null);
      return;
    }

    if (lockTimeLeft <= 0) {
      handleCouponExpire();
      return;
    }

    const timer = setInterval(() => {
      setLockTimeLeft(prev => {
        if (prev === null) return null;
        const next = prev - 1;
        if (next <= 0) {
          clearInterval(timer);
          return 0;
        }
        return next;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [lockTimeLeft, router, isProcessing, isPreparing]);

  const isOverseasUser = countryCode !== appConfig.DEFAULT_COUNTRY_NAME;

  const [upiId, setUpiId] = useState("");
  const [card, setCard] = useState({
    number: "",
    month: "",
    year: "",
    cvv: "",
    name: ""
  });
  const [showCvv, setShowCvv] = useState(false);
  const [upiError, setUpiError] = useState("");
  const [expiryDisplay, setExpiryDisplay] = useState("");
  const [cardErrors, setCardErrors] = useState({
    number: "",
    expiry: "",
    cvv: "",
    name: ""
  });
  const [showPhoneModal, setShowPhoneModal] = useState(false);
  const [isAutoPhoneModal, setIsAutoPhoneModal] = useState(false);
  const clickedIntentAppRef = useRef<string | null>(null);
  const [activeMethod, setActiveMethod] = useState<string | null>(PAYMENT_METHOD.UPI);
  const [paymentMethod, setPaymentMethod] = useState("upi");
  const [showGoldPopup, setShowGoldPopup] = useState(false);
  const [showSuccessPopup, setShowSuccessPopup] = useState(false);
  const [showFailedPopup, setShowFailedPopup] = useState(false);
  const [failedErrorMsg, setFailedErrorMsg] = useState<string | null>(null);
  // Method the user is switching to, pending confirmation (null = no popup)
  const [pendingMethod, setPendingMethod] = useState<string | null>(null);

  // Overseas users can't use UPI — default to card
  useEffect(() => {
    if (isOverseasUser) {
      setActiveMethod(PAYMENT_METHOD.CARD);
      setPaymentMethod("card");
    }
  }, [isOverseasUser]);

  // If email logged in and has no phone, show PhoneCollectModal immediately when ready
  // (not for free plans — no mobile number is needed to activate them)
  useEffect(() => {
    if (isMounted && isAuthorized && selectedPlan && isPaymentTypeResolved && !isFreePayment) {
      const pricingData = getPricingData(selectedPlan);
      if (!pricingData) return;

      const storedPhone = localStorage.getItem("user_phone");
      const userData = (() => {
        try {
          return JSON.parse(localStorage.getItem("userData") || "{}");
        } catch {
          return {};
        }
      })();
      const phoneFromUserData =
        userData?.phone ||
        userData?.sPhone ||
        userData?.phone_number ||
        userData?.mobile ||
        "";
      const emailFromUserData =
        userData?.email || localStorage.getItem("user_email") || "";

      if (emailFromUserData && !storedPhone && !phoneFromUserData && !showPhoneModal) {
        setIsAutoPhoneModal(true);
        setShowPhoneModal(true);
      }
    }
  }, [isMounted, isAuthorized, selectedPlan, showPhoneModal, isPaymentTypeResolved, isFreePayment]);

  // Query installed UPI Apps on Android
  useEffect(() => {
    if (osPlatform === "android" && RAZORPAY_KEY) {
      loadRazorpayScript().then((loaded) => {
        if (loaded && window.Razorpay) {
          const rzp = new window.Razorpay({
            key: RAZORPAY_KEY
          });
          if (rzp.getSupportedUpiIntentApps) {
            rzp.getSupportedUpiIntentApps()
              .then((apps: any) => {
                let appsArray: any[] = [];
                if (Array.isArray(apps)) appsArray = apps;
                else if (apps && typeof apps === "object") {
                  appsArray = Object.keys(apps).filter((k) => apps[k]);
                }
                setUpiApps(appsArray);
              })
              .catch((err: any) => {
                console.error("Failed to detect UPI apps:", err);
              });
          }
        }
      });
    }
  }, [osPlatform, preparedData, RAZORPAY_KEY]);

  const hasCardDetails = Object.values(card).some((v) => v.trim()) || !!expiryDisplay.trim();

  const toggleMethod = (method: string) => {
    // Switching away from filled-in details needs confirmation, since those details get cleared
    if (method === PAYMENT_METHOD.CARD && activeMethod !== PAYMENT_METHOD.CARD && upiId.trim()) {
      setPendingMethod(PAYMENT_METHOD.CARD);
      return;
    }
    if (method === PAYMENT_METHOD.UPI && activeMethod !== PAYMENT_METHOD.UPI && hasCardDetails) {
      setPendingMethod(PAYMENT_METHOD.UPI);
      return;
    }
    setActiveMethod(activeMethod === method ? null : method);
    setPaymentMethod(method);
  };

  const confirmMethodChange = () => {
    if (!pendingMethod) return;
    if (pendingMethod === PAYMENT_METHOD.CARD) {
      setUpiId("");
      setUpiError("");
    } else {
      setCard({ number: "", month: "", year: "", cvv: "", name: "" });
      setExpiryDisplay("");
      setShowCvv(false);
      setCardErrors({ number: "", expiry: "", cvv: "", name: "" });
    }
    setActiveMethod(pendingMethod);
    setPaymentMethod(pendingMethod);
    setPendingMethod(null);
  };

  const pricingData = getPricingData(selectedPlan);

  useEffect(() => {
    if (isMounted && !selectedPlan) {
      toast.dismiss();
      toast.error("Please select a plan first");
      router.push("/");
      return;
    }
    if (isMounted && selectedPlan && !pricingData) {
      toast.dismiss();
      toast.error("Invalid plan pricing. Please try again.");
      router.push("/");
      return;
    }
  }, [selectedPlan, isMounted, pricingData, router]);

  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isProcessing) {
        e.preventDefault();
        e.returnValue = "Payment is being processed. Are you sure you want to leave?";
        return e.returnValue;
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isProcessing]);

  const luhnCheck = (num: string) => {
    const digits = num.replace(/\s/g, '').split('').reverse();
    let sum = 0;
    digits.forEach((d, i) => {
      let n = parseInt(d);
      if (i % 2 === 1) { n *= 2; if (n > 9) n -= 9; }
      sum += n;
    });
    return sum % 10 === 0;
  };

  const validateCard = () => {
    const errors = { number: "", expiry: "", cvv: "", name: "" };
    let valid = true;

    const rawNumber = card.number.replace(/\s/g, '');
    if (!rawNumber) {
      errors.number = "Card number is required";
      valid = false;
    } else if (rawNumber.length < 15 || rawNumber.length > 16) {
      errors.number = "Card number must be 15–16 digits";
      valid = false;
    } else if (!luhnCheck(rawNumber)) {
      errors.number = "Invalid card number";
      valid = false;
    }

    if (!card.month || !card.year) {
      errors.expiry = "Expiry date is required";
      valid = false;
    } else {
      const month = parseInt(card.month);
      const year = parseInt("20" + card.year);
      const now = new Date();
      const expiry = new Date(year, month - 1, 1);
      if (month < 1 || month > 12) {
        errors.expiry = "Invalid month (01–12)";
        valid = false;
      } else if (expiry < new Date(now.getFullYear(), now.getMonth(), 1)) {
        errors.expiry = "Card has expired";
        valid = false;
      }
    }

    if (!card.cvv) {
      errors.cvv = "CVV is required";
      valid = false;
    } else if (card.cvv.length < 3) {
      errors.cvv = "CVV must be 3–4 digits";
      valid = false;
    }

    if (!card.name.trim()) {
      errors.name = "Cardholder name is required";
      valid = false;
    } else if (card.name.trim().length < 2) {
      errors.name = "Enter a valid name";
      valid = false;
    }

    setCardErrors(errors);
    return valid;
  };





  //*********************************************** */
  const handlePaymentClick = async () => {

    if (isFreePayment) {
      // Free plans don't need a mobile number, so no PhoneCollectModal here

      // Gold users can't redeem a free plan — check before calling initiate-payment
      if (isCheckingGold) return;
      setIsCheckingGold(true);
      let isGoldUser = false;
      try {
        const geoDataVerify = getUserGeoLocation();
        const subResponse = await api.post(
          "subscription/verify-subscription",
          { countryCode: geoDataVerify?.country_code || "IN" },
          { headers: { sessionid: localStorage.getItem("session_id") || "" } }
        );
        logger.info("[Verify Subscription] Response:", subResponse.data);
        isGoldUser = subResponse.data?.data?.planType === "SVOD";
      } catch (subErr) {
        logger.error("[Verify Subscription] Failed to verify subscription status:", subErr);
      } finally {
        setIsCheckingGold(false);
      }

      if (isGoldUser) {
        setShowGoldPopup(true);
        return;
      }

      const data = await preparePayment(selectedPlan, PAYMENT_METHOD.UPI, undefined, 0);
      if (!data) return;

      if ((data as any).isAlreadyActive) {
        setShowGoldPopup(true);
        return;
      }

      if (data.isFreeSuccess && data.oVerifyRes?.sStatus === PurchaseStatus.SUCCESS) {
        const subscription = data.oVerifyRes?.subscription || {};
        const offer = data.oOfferDetails || {};
        const endDate = subscription.dEndDate ? new Date(subscription.dEndDate) : null;

        setFreeSuccessData({
          planTitle: subscription.sSubProductLabel || subscription.oProductTranslation?.sName?.trim() || "",
          discountLabel:
            offer.eOfferType === "PERCENTAGE_DISCOUNT"
              ? `${offer.nDiscountValue}% OFF`
              : offer.nCalculatedDiscount
                ? `${pricingData?.currencySymbol || "₹"}${offer.nCalculatedDiscount} OFF`
                : "",
          offerName: offer.sCode || "",
          validTill: endDate && !isNaN(endDate.getTime())
            ? endDate.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })
            : "",
        });
        return;
      }

      setFailedErrorMsg("Unable to activate your subscription. Please try again.");
      setShowFailedPopup(true);
      return;
    }

    if (paymentMethod === "upi") {
      if (!upiId) {
        setUpiError("UPI ID is required");
        return;
      }
      if (!upiId.includes("@")) {
        setUpiError("Enter valid UPI ID (example: name@bank)");
        return;
      }
      setUpiError("");
    }
    if (paymentMethod === "card") {
      if (!validateCard()) return;

      if (pricingData?.type === "SVOD") {
        const eligibility = await checkCardRecurringEligibility(card.number);
        if (!eligibility.eligible) {
          setCardErrors((prev) => ({ ...prev, number: eligibility.error || "Card not eligible" }));
          return;
        }
      }
    }

    const storedPhone = localStorage.getItem("user_phone");
    const userData = (() => { try { return JSON.parse(localStorage.getItem("userData") || "{}"); } catch { return {}; } })();
    const phoneFromUserData = userData?.phone || userData?.sPhone || userData?.phone_number || userData?.mobile || "";
    if (!storedPhone && !phoneFromUserData) {
      setShowPhoneModal(true);
      return;
    }

    const data = await preparePayment(selectedPlan, paymentMethod, paymentMethod === "card" ? card.number : undefined);
    if (!data) return;

    if ((data as any).isAlreadyActive) {
      setShowGoldPopup(true);
      return;
    }

    if (!data.oOrderDetails) return;

    if (!pricingData) return; // narrowed: pricingData is PricingData from here

    const paymentDetails = {
      upiId: paymentMethod === "upi" ? upiId : null,
      card: paymentMethod === "card" ? card : null,
    };

    trackEvent("initiate_checkout", {
      amount: pricingData.price,
      plan_id: selectedPlan.iSubscriptionGroupId,
      plan_name: selectedPlan.sTitle,
    });

    executePayment(selectedPlan, paymentMethod, paymentDetails, pricingData, data)
      .then((res: any) => {
        if (res?.success) {
          setIsNavigating(true);
          router.push(getSuccessPath());
        } else {
          setFailedErrorMsg(res?.error || "Payment verification failed. Please try again.");
          setShowFailedPopup(true);
        }
      })
      .catch((err: any) => {
        // console.error("Payment failed:", err);
        setFailedErrorMsg(err?.message || "Payment failed. Please try again.");
        setShowFailedPopup(true);
      });
  };
  //*********************************************** */

  const handleCardNumberChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    let value = e.target.value.replace(/\D/g, '');
    if (value.length > 16) value = value.slice(0, 16);
    const formatted = value.replace(/(\d{4})/g, '$1 ').trim();
    setCard({ ...card, number: formatted });
    if (cardErrors.number) setCardErrors({ ...cardErrors, number: "" });
  };

  const handleExpiryChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    let digits = raw.replace(/\D/g, '');
    if (digits.length > 4) digits = digits.slice(0, 4);
    let formatted = digits;
    if (digits.length >= 2) {
      formatted = digits.slice(0, 2) + '/' + digits.slice(2);
    }
    setExpiryDisplay(formatted);
    const split = digits.length >= 2
      ? [digits.slice(0, 2), digits.slice(2)]
      : [digits, ""];
    setCard({
      ...card,
      month: split[0] || "",
      year: split[1] || ""
    });
    if (cardErrors.expiry) setCardErrors({ ...cardErrors, expiry: "" });
  };

  const landscapeUrl =
    selectedPlan?.aMediaUrls?.[0] ||
    selectedPlan?.LandScapUrl ||
    selectedPlan?.oSubscriptionGroup?.aMediaUrls?.[0] ||
    null;

  if (!isMounted || !isAuthorized || !selectedPlan || !pricingData || !isAppReady || !isPaymentTypeResolved) {
    return (
      <div className="payment_wrapper">
        <p style={{ color: "rgba(255,255,255,0.5)" }}>Loading plan details...</p>
      </div>
    );
  }

  return (
    <>
      {showPhoneModal && (
        <PhoneCollectModal
          onComplete={() => {
            setShowPhoneModal(false);
            const intentApp = clickedIntentAppRef.current;
            clickedIntentAppRef.current = null;

            if (isAutoPhoneModal) {
              setIsAutoPhoneModal(false);
              return;
            }

            if (!pricingData) {
              toast.dismiss();
              toast.error("Pricing data not available");
              return;
            }

            if (intentApp) {
              setActiveAppLoader(intentApp);
              preparePayment(selectedPlan, "upi")
                .then((data) => {
                  if (!data) {
                    setActiveAppLoader(null);
                    return;
                  }
                  executePayment(selectedPlan, "upi", { upiId: null }, pricingData, data, intentApp, () => setActiveAppLoader(null))
                    .then((res: any) => {
                      if (!res) return;
                      setActiveAppLoader(null);
                      if (res?.success) {
                        setIsNavigating(true);
                        router.push(getSuccessPath());
                      } else {
                        setFailedErrorMsg(res?.error || "Payment verification failed.");
                        setShowFailedPopup(true);
                      }
                    })
                    .catch((err: any) => {
                      setActiveAppLoader(null);
                      setFailedErrorMsg(err?.message || "Payment failed.");
                      setShowFailedPopup(true);
                    });
                })
                .catch((err) => {
                  setActiveAppLoader(null);
                  toast.dismiss();
                  toast.error(err?.message || "Failed to prepare payment.");
                });
            } else {
              handlePaymentClick();
            }
          }}
        />
      )}

      {showGoldPopup && (
        <div className="success-overlay">
          <GoldRestrictionModal
            subscription={null}
            title="You are already a Gold Member!"
            description="An active subscription (JOJO Gold Premium) is already running on your account. You cannot purchase another trial at this moment."
            onClose={() => {
              setShowGoldPopup(false);
              router.push("/");
            }}
            onPurchaseAnother={() => {
              clearUserDataAndReload();
            }}
          />
        </div>
      )}

      {showSuccessPopup && (
        <div className="success-overlay">
          <SuccessScreen
            onReset={() => {
              setShowSuccessPopup(false);
              router.push("/");
            }}
          />
        </div>
      )}

      {freeSuccessData && (
        <div className="success-overlay">
          <SuccessScreen
            isCouponApplied
            planTitle={freeSuccessData.planTitle}
            discountLabel={freeSuccessData.discountLabel}
            offerName={freeSuccessData.offerName}
            validTill={freeSuccessData.validTill}
            onReset={redirectAfterPurchaseSuccess}
          />
        </div>
      )}

      {isNavigating && (
        <div className="pay-overlay">
          <div className="pay-overlay-card">
            <div className="pay-spinner" />
            <p className="pay-overlay-title">Redirecting to Success</p>
            <p className="pay-overlay-subtitle">Please wait...</p>
          </div>
        </div>
      )}


      {showFailedPopup && (
        <div className="success-overlay">
          <FailureScreen
            errorMsg={failedErrorMsg}
            onClose={() => {
              setShowFailedPopup(false);
            }}
          />
        </div>
      )}

      {/* Change payment method confirmation */}
      {pendingMethod && (
        <div className="pay-overlay" onClick={() => setPendingMethod(null)}>
          <div className="pay-overlay-card" onClick={(e) => e.stopPropagation()}>
            <p className="pay-overlay-title">Change Payment Method?</p>
            <p className="pay-overlay-subtitle">
              Are you sure you want to change your payment method?{" "}
              {pendingMethod === PAYMENT_METHOD.UPI
                ? "The card details you entered will be cleared."
                : "The UPI ID you entered will be cleared."}
            </p>
            <div style={{ display: "flex", gap: "12px", marginTop: "24px" }}>
              <button
                onClick={() => setPendingMethod(null)}
                style={{
                  flex: 1,
                  padding: "12px",
                  background: "transparent",
                  border: "1px solid rgba(255, 255, 255, 0.3)",
                  color: "#fff",
                  borderRadius: "16px",
                  cursor: "pointer",
                  fontSize: "16px",
                  fontWeight: 500,
                }}
              >
                No
              </button>
              <button
                onClick={confirmMethodChange}
                className="btn-primary active"
                style={{ flex: 1, padding: "12px", fontSize: "16px" }}
              >
                Yes
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Processing overlay */}
      {showProcessingOverlay && (
        <div className="pay-overlay">
          <div className="pay-overlay-card">
            <div className="pay-spinner" />
            <p className="pay-overlay-title">Processing Payment</p>
            <p className="pay-overlay-subtitle">
              {pollingAttempt > 0
                ? `Verifying payment... (${pollingAttempt}/${pollingMaxAttempts})`
                : "Please wait..."}
            </p>
            {overlayError && (
              <div className="pay-overlay-error">{overlayError}</div>
            )}
          </div>
        </div>
      )}

      {/* Intent App Loading overlay */}
      {activeAppLoader && (
        <div className="pay-overlay">
          <div className="pay-overlay-card">
            <div className="pay-spinner" />
            <p className="pay-overlay-title">
              {activeAppLoader === "any" ? "Redirecting to UPI App" : `Redirecting to ${activeAppLoader.charAt(0).toUpperCase() + activeAppLoader.slice(1)}`}
            </p>
            <p className="pay-overlay-subtitle">
              Connecting secure bridge to your mobile app. Please authorize the UPI transaction request.
            </p>
            <button
              onClick={() => setActiveAppLoader(null)}
              style={{
                marginTop: "16px",
                padding: "8px 16px",
                background: "transparent",
                border: "1px solid rgba(255, 255, 255, 0.3)",
                color: "#fff",
                borderRadius: "8px",
                cursor: "pointer",
                fontSize: "14px",
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Main payment page */}
      <div className={`payment_wrapper ${showPhoneModal ? "blurred" : ""}`}>
        <div className="payment-wrapper-b">

          {/* Back header */}
          <div
            className="pay-head"
            style={{ opacity: (isProcessing || isPreparing) ? 0.5 : 1, pointerEvents: (isProcessing || isPreparing) ? "none" : "auto" }}
            onClick={() => {
              if (isProcessing || isPreparing) return;
              localStorage.removeItem("payment_init_data");
              localStorage.removeItem("payment_sToken");
              localStorage.removeItem("payment_sProviderToken");
              
              if (typeof window !== "undefined") {
                const historyRaw = localStorage.getItem("screen_history");
                let history = historyRaw ? JSON.parse(historyRaw) : [];
                // Pop the current /payment screen
                if (history[history.length - 1] === "/payment") {
                  history.pop();
                }
                localStorage.setItem("screen_history", JSON.stringify(history));

                if (window.history.length > 1) {
                  router.back();
                } else {
                  router.push("/");
                }
              }
            }}
          >
            <div className="pay-head-text">
              <FiChevronLeft size={26} />
              <span>Payment</span>
            </div>
            <div>
              {lockTimeLeft !== null && lockTimeLeft > 0 && !isProcessing && !isPreparing && (
                <span style={{ fontSize: "12px", fontWeight: "700", color: "#ff4a4a", background: "rgba(255, 74, 74, 0.1)", padding: "4px 8px", borderRadius: "6px", display: "flex", alignItems: "center", gap: "4px" }}>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#ff4a4a" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="10"></circle>
                    <polyline points="12 6 12 12 16 14"></polyline>
                  </svg>
                  Expires in {formatTime(lockTimeLeft)}
                </span>
              )}
            </div>
          </div>

          {/* Selected plan card */}
          <SubscriptionPlanCard
            plan={selectedPlan}
            isActive
            landscapeUrl={landscapeUrl}
            hideRenewalLine={isFreePayment}
          />

          {/* Applied Coupon Badge */}
          {appliedCoupon && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "10px",
                marginBottom: "4px",
              }}
            >
              {/* Tag icon */}
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#f26e24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
                <line x1="7" y1="7" x2="7.01" y2="7" />
              </svg>
              <span style={{ flex: 1, fontSize: "13px", fontWeight: "600", color: "#f26e24", letterSpacing: "0.3px" }}>
                Coupon Applied: <span style={{ color: "#ffffff", fontWeight: "700", letterSpacing: "1px" }}>{appliedCoupon}</span>
              </span>
            </div>
          )}

          {/* Payment methods */}
          <div style={{ marginTop: "24px" }}>
            {!isFreePayment && (
            <div className="payment-methods">

              {/* UPI — hidden for overseas users */}
              {!isOverseasUser && (
                <div className={`payment-section${activeMethod === PAYMENT_METHOD.UPI ? " active" : ""}`}>
                  <div
                    className="payment-header"
                    onClick={() => toggleMethod(PAYMENT_METHOD.UPI)}
                  >
                    <span style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                      <img src="/assets/images/upi-icon.svg" alt="UPI" style={{ width: "36px", height: "36px" }} />
                      <span>UPI</span>
                    </span>
                    <span style={{ color: "rgba(255,255,255,0.5)" }}>
                      {activeMethod === PAYMENT_METHOD.UPI
                        ? <FiChevronUp size={20} />
                        : <FiChevronDown size={20} />}
                    </span>
                  </div>

                  {activeMethod === PAYMENT_METHOD.UPI && (
                    <div className="payment-content">
                      {osPlatform !== "web" ? (
                        <>
                          <div className="apps-container" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "10px" }}>
                            {upiApps
                              .filter((appCode) => ["phonepe", "gpay", "google_pay", "paytm", "cred"].includes(appCode.toLowerCase()))
                              .slice(0, 4)
                              .map((appCode) => {
                                const metadata: Record<string, any> = {
                                  phonepe: { name: "PhonePe", img: "/assets/upi/phone-pe.jpg" },
                                  gpay: { name: "GPay", img: "/assets/upi/gpay.png" },
                                  google_pay: { name: "GPay", img: "/assets/upi/gpay.png" },
                                  paytm: { name: "Paytm", img: "/assets/upi/paytm.webp" },
                                  bhim: { name: "BHIM", img: "/assets/upi/bhim.png" },
                                  cred: { name: "Cred", img: "/assets/upi/cred.webp" },
                                };
                                const cleanCode = appCode.toLowerCase();
                                const meta = metadata[cleanCode] || { name: appCode, img: "/assets/upi/other_upis.png" };
                                const isThisLoading = activeAppLoader === cleanCode;

                                return (
                                  <div
                                    key={cleanCode}
                                    className={`app-card ${activeAppLoader && !isThisLoading ? "opacity-50 pointer-events-none" : ""}`}
                                    style={{ padding: "12px 6px", gap: "8px", borderRadius: "12px" }}
                                    onClick={async () => {
                                      if (isPreparing || activeAppLoader) return;

                                      const storedPhone = localStorage.getItem("user_phone");
                                      const userData = (() => { try { return JSON.parse(localStorage.getItem("userData") || "{}"); } catch { return {}; } })();
                                      const phoneFromUserData = userData?.phone || userData?.sPhone || userData?.phone_number || userData?.mobile || "";
                                      if (!storedPhone && !phoneFromUserData) {
                                        clickedIntentAppRef.current = cleanCode;
                                        setShowPhoneModal(true);
                                        return;
                                      }

                                      if (!pricingData) {
                                        toast.dismiss();
                                        toast.error("Pricing data not available");
                                        return;
                                      }

                                      setActiveAppLoader(cleanCode);
                                      try {
                                        const data = await preparePayment(selectedPlan, "upi");
                                        if (!data) {
                                          setActiveAppLoader(null);
                                          return;
                                        }

                                        if ((data as any).isAlreadyActive) {
                                          setActiveAppLoader(null);
                                          setShowGoldPopup(true);
                                          return;
                                        }

                                        executePayment(selectedPlan, "upi", { upiId: null }, pricingData, data, cleanCode, () => setActiveAppLoader(null))
                                          .then((res: any) => {
                                            if (!res) return; // if it was aborted earlier
                                            setActiveAppLoader(null);
                                            if (res?.success) {
                                              setIsNavigating(true);
                                              router.push(getSuccessPath());
                                            } else {
                                              setFailedErrorMsg(res?.error || "Payment verification failed.");
                                              setShowFailedPopup(true);
                                            }
                                          })
                                          .catch((err: any) => {
                                            setActiveAppLoader(null);
                                            setFailedErrorMsg(err?.message || "Payment failed.");
                                            setShowFailedPopup(true);
                                          });
                                      } catch (err) {
                                        setActiveAppLoader(null);
                                      }
                                    }}
                                  >
                                    <div className="app-icon-wrapper" style={{ background: "transparent", border: "none", width: "40px", height: "40px", borderRadius: "12px", overflow: "hidden" }}>
                                      {isThisLoading ? (
                                        <div className="spinner-small" style={{ width: "24px", height: "24px", border: "2px solid #fff", borderTopColor: "transparent", borderRadius: "50%", animation: "spin 1s linear infinite" }} />
                                      ) : (
                                        <img src={meta.img} alt={meta.name} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                                      )}
                                    </div>
                                    <div className="app-name" style={{ fontSize: "0.7rem", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", width: "100%" }}>{meta.name}</div>
                                  </div>
                                );
                              })}
                            {osPlatform === "android" && upiApps.length === 0 && (
                              <div className="no-apps-message">Scanning for UPI apps...</div>
                            )}
                            {osPlatform === "android" && (
                              <div
                                className={`app-card any-app-card ${activeAppLoader && activeAppLoader !== "any" ? "opacity-50 pointer-events-none" : ""}`}
                                onClick={async () => {
                                  if (isPreparing || activeAppLoader) return;

                                  const storedPhone = localStorage.getItem("user_phone");
                                  const userData = (() => { try { return JSON.parse(localStorage.getItem("userData") || "{}"); } catch { return {}; } })();
                                  const phoneFromUserData = userData?.phone || userData?.sPhone || userData?.phone_number || userData?.mobile || "";
                                  if (!storedPhone && !phoneFromUserData) {
                                    setShowPhoneModal(true);
                                    return;
                                  }

                                  if (!pricingData) {
                                    toast.dismiss();
                                    toast.error("Pricing data not available");
                                    return;
                                  }

                                  setActiveAppLoader("any");
                                  try {
                                    const data = await preparePayment(selectedPlan, "upi");
                                    if (!data) {
                                      setActiveAppLoader(null);
                                      return;
                                    }

                                    if ((data as any).isAlreadyActive) {
                                      setActiveAppLoader(null);
                                      setShowGoldPopup(true);
                                      return;
                                    }

                                    executePayment(selectedPlan, "upi", { upiId: null }, pricingData, data, "any", () => setActiveAppLoader(null))
                                      .then((res: any) => {
                                        if (!res) return;
                                        setActiveAppLoader(null);
                                        if (res?.success) {
                                          setIsNavigating(true);
                                          router.push(getSuccessPath());
                                        } else {
                                          setFailedErrorMsg(res?.error || "Payment verification failed.");
                                          setShowFailedPopup(true);
                                        }
                                      })
                                      .catch((err: any) => {
                                        setActiveAppLoader(null);
                                        setFailedErrorMsg(err?.message || "Payment failed.");
                                        setShowFailedPopup(true);
                                      });
                                  } catch (err) {
                                    setActiveAppLoader(null);
                                  }
                                }}
                              >
                                <div className="app-icon-wrapper app-generic" style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", width: "40px", height: "40px", borderRadius: "12px", overflow: "hidden" }}>
                                  {activeAppLoader === "any" ? (
                                    <div className="spinner-small" style={{ width: "24px", height: "24px", border: "2px solid #fff", borderTopColor: "transparent", borderRadius: "50%", animation: "spin 1s linear infinite" }} />
                                  ) : (
                                    <img src="/assets/upi/other_upis.png" alt="Other Apps" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                                  )}
                                </div>
                                <div className="app-name" style={{ fontSize: "0.7rem", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", width: "100%" }}>Other</div>
                              </div>
                            )}
                          </div>

                          <div style={{ textAlign: "center", margin: "24px 0 16px", color: "rgba(255,255,255,0.4)", fontSize: "0.75rem", fontWeight: "600", letterSpacing: "1px" }}>
                            OR ENTER UPI ID
                          </div>

                          <div className="upi-vpa-section">
                            <input
                              type="text"
                              placeholder="e.g., username@okhdfcbank"
                              className={`payment-input${upiError ? " input-error" : ""}`}
                              value={upiId}
                              onChange={(e) => {
                                setUpiId(e.target.value);
                                if (upiError) setUpiError("");
                              }}
                            />
                            {upiError && <span className="card-error-text">{upiError}</span>}
                          </div>
                        </>
                      ) : (
                        <>
                          <input
                            type="text"
                            placeholder="e.g., username@okhdfcbank"
                            className={`payment-input${upiError ? " input-error" : ""}`}
                            value={upiId}
                            onChange={(e) => {
                              setUpiId(e.target.value);
                              if (upiError) setUpiError("");
                            }}
                          />
                          {upiError && <span className="card-error-text">{upiError}</span>}
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Credit / Debit Card */}
              <div className={`payment-section${activeMethod === PAYMENT_METHOD.CARD ? " active" : ""}`}>
                <div
                  className="payment-header"
                  onClick={() => toggleMethod(PAYMENT_METHOD.CARD)}
                >
                  <span style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                    <img src="/assets/images/credit-card-icon.svg" alt="Card" style={{ width: "36px", height: "36px" }} />
                    <span>Credit / Debit Card</span>
                  </span>
                  <span style={{ color: "rgba(255,255,255,0.5)" }}>
                    {activeMethod === PAYMENT_METHOD.CARD
                      ? <FiChevronUp size={20} />
                      : <FiChevronDown size={20} />}
                  </span>
                </div>

                {activeMethod === PAYMENT_METHOD.CARD && (
                  <div className="payment-content">
                    {/* Card number */}
                    <div>
                      <input
                        type="text"
                        inputMode="numeric"
                        autoComplete="cc-number"
                        placeholder="Card Number"
                        className={`payment-input${cardErrors.number ? " input-error" : ""}`}
                        value={card.number}
                        onChange={handleCardNumberChange}
                      />
                      {cardErrors.number && <span className="card-error-text">{cardErrors.number}</span>}
                    </div>

                    {/* Expiry + CVV row */}
                    <div className="pay-expiry-cvv-row">
                      <div>
                        <input
                          type="text"
                          inputMode="numeric"
                          autoComplete="cc-exp"
                          placeholder="MM/YY"
                          className={`payment-input${cardErrors.expiry ? " input-error" : ""}`}
                          value={expiryDisplay}
                          onChange={handleExpiryChange}
                        />
                        {cardErrors.expiry && <span className="card-error-text">{cardErrors.expiry}</span>}
                      </div>
                      <div>
                        <div className="cvv-input-wrapper">
                          <input
                            type="text"
                            inputMode="numeric"
                            autoComplete="cc-csc"
                            placeholder="CVV"
                            maxLength={4}
                            className={`payment-input${showCvv ? "" : " cvv-masked"}${cardErrors.cvv ? " input-error" : ""}`}
                            value={card.cvv}
                            onChange={(e) => {
                              const val = e.target.value.replace(/\D/g, '');
                              setCard({ ...card, cvv: val });
                              if (cardErrors.cvv) setCardErrors({ ...cardErrors, cvv: "" });
                            }}
                          />
                          <button
                            type="button"
                            className="cvv-eye-btn"
                            onClick={() => setShowCvv((v) => !v)}
                            tabIndex={-1}
                          >
                            {showCvv ? <FiEyeOff size={16} /> : <FiEye size={16} />}
                          </button>
                        </div>
                        {cardErrors.cvv && <span className="card-error-text">{cardErrors.cvv}</span>}
                      </div>
                    </div>

                    {/* Cardholder name */}
                    <div>
                      <input
                        type="text"
                        autoComplete="cc-name"
                        placeholder="Cardholder Name"
                        className={`payment-input${cardErrors.name ? " input-error" : ""}`}
                        value={card.name}
                        onChange={(e) => {
                          setCard({ ...card, name: e.target.value });
                          if (cardErrors.name) setCardErrors({ ...cardErrors, name: "" });
                        }}
                      />
                      {cardErrors.name && <span className="card-error-text">{cardErrors.name}</span>}
                    </div>
                  </div>
                )}
              </div>
            </div>
            )}

            {/* Pay button */}
            <button
              onClick={handlePaymentClick}
              disabled={isProcessing || isPreparing || isCheckingGold}
              className="prcoess-btn"
              style={{ marginTop: "28px" }}
            >
              {isPreparing || isCheckingGold ? (
                "Preparing..."
              ) : isProcessing ? (
                "Processing..."
              ) : (
                "Upgrade Now"
              )}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

export default PaymentPage;
