"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { SuccessScreen } from "@/components/SuccessScreen";
import { useBootstrap } from "@/lib/bootstrap/BootstrapContext";
import { logger } from "@/lib/logger/logger";
import api from "@/utils/apiClient";
import { redirectAfterPurchaseSuccess } from "@/utils/successRedirect";

// The payment this browser just made, if it belongs to the logged-in user
const readPurchase = () => {
  try {
    const userId = localStorage.getItem("user_id");
    const state = JSON.parse(localStorage.getItem("payment_success_state") || "null");
    if (!localStorage.getItem("session_id") || !userId) return null;
    return state?.userData?.user_id === userId && state.verifyPayload?.sToken ? state.verifyPayload : null;
  } catch {
    return null;
  }
};

export default function SuccessPage() {
  const router = useRouter();
  const { isAppReady } = useBootstrap();
  const [status, setStatus] = useState<"checking" | "confirmed" | "unconfirmed">("checking");
  const [isTrial, setIsTrial] = useState(false);

  // Anything saved in the browser can be typed in by hand, so only the server's answer counts
  const confirm = useCallback(async () => {
    const verifyPayload = readPurchase();
    if (!verifyPayload) {
      router.replace("/");
      return;
    }
    try {
      const response = await api.post("subscription/verify-payment", verifyPayload, {
        headers: { sessionid: localStorage.getItem("session_id") || "" },
      });
      const sStatus = response.data?.data?.sStatus;
      if (sStatus === "SUCCESS" && response.data?.["meta-data"]?.status === 200) {
        setStatus("confirmed");
      } else if (sStatus === "FAILED" || sStatus === "CANCELLED") {
        router.replace("/");
      } else {
        setStatus("unconfirmed");
      }
    } catch (error) {
      logger.error("[Success] Could not confirm the payment:", error);
      setStatus("unconfirmed");
    }
  }, [router]);

  useEffect(() => {
    if (isAppReady) confirm();
  }, [isAppReady, confirm]);

  useEffect(() => {
    try {
      const selectedPlanRaw = localStorage.getItem("selectedPlan");
      if (selectedPlanRaw) {
        const plan = JSON.parse(selectedPlanRaw);
        if (plan?.offerId) {
          setIsTrial(true);
        }
      }
    } catch (e) { }
  }, []);

  return (
    <div style={{ width: "100%", height: "100vh", backgroundColor: "#050505" }}>
      {status === "confirmed" ? (
        <SuccessScreen
          isTrial={isTrial}
          onReset={redirectAfterPurchaseSuccess}
        />
      ) : (
        <div role="status" style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "16px", padding: "24px", textAlign: "center", color: "#fff" }}>
          <p>
            {status === "checking"
              ? "Confirming your payment..."
              : "We couldn't confirm your payment yet. If money was deducted, please don't pay again."}
          </p>
          {status === "unconfirmed" && (
            <>
              <button onClick={() => { setStatus("checking"); confirm(); }} style={{ padding: "10px 24px", borderRadius: "12px", border: "none", background: "#FAAF3F", color: "#050505", fontWeight: 700, cursor: "pointer" }}>
                Check again
              </button>
              <button onClick={() => router.replace("/")} style={{ background: "none", border: "none", color: "#aaa", textDecoration: "underline", cursor: "pointer" }}>
                Go to home
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
