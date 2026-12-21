"use client";

import { FormEvent, useState } from "react";
import { ArrowLeft, CheckCircle2, ExternalLink, KeyRound, ShieldCheck } from "lucide-react";

export default function RazorpayConnectPage() {
  const [keyId, setKeyId] = useState("");
  const [keySecret, setKeySecret] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!keyId.trim() || !keySecret.trim()) {
      setError("Enter both your Razorpay Key ID and Key Secret.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/connectors/razorpay/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          RAZORPAY_KEY_ID: keyId.trim(),
          RAZORPAY_KEY_SECRET: keySecret.trim(),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Connection failed.");
      window.location.href = "/?connected=razorpay";
    } catch (err) {
      setError(err instanceof Error ? err.message : "Connection failed.");
      setLoading(false);
    }
  }

  return (
    <main
      style={{
        minHeight: "100vh",
        display: "grid",
        placeItems: "center",
        padding: 24,
        background: "#07090d",
        color: "#eef1f6",
        fontFamily: "Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif",
      }}
    >
      <div
        style={{
          width: "min(680px,100%)",
          border: "1px solid #20252e",
          background: "#0c1016",
          borderRadius: 16,
          padding: 28,
          boxShadow: "0 30px 100px #0008",
        }}
      >
        <a
          href="/"
          style={{ display: "inline-flex", alignItems: "center", gap: 7, color: "#8e97a5", textDecoration: "none", fontSize: 12, marginBottom: 22 }}
        >
          <ArrowLeft size={15} /> Back to TenTran AI
        </a>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <div style={{ width: 44, height: 44, borderRadius: 12, background: "#181d25", display: "grid", placeItems: "center", fontWeight: 800, fontSize: 20 }}>
            R
          </div>
          <div>
            <h1 style={{ fontSize: 24, margin: 0, letterSpacing: "-.03em" }}>Connect Razorpay</h1>
            <p style={{ margin: "6px 0 0", fontSize: 12, color: "#77818f" }}>
              Connect your Razorpay account using API Key ID and Key Secret (validated live against Payments and Orders).
            </p>
          </div>
        </div>

        <form onSubmit={onSubmit}>
          <label style={{ display: "block", fontSize: 11, color: "#8f98a5", marginTop: 22, marginBottom: 7 }}>
            Razorpay Key ID
            <div style={fieldWrap}>
              <KeyRound size={15} color="#68717e" style={{ marginLeft: 12 }} />
              <input
                value={keyId}
                onChange={(e) => setKeyId(e.target.value)}
                placeholder="rzp_test_xxxxxxxx or rzp_live_xxxxxxxx"
                style={fieldInput}
              />
            </div>
          </label>
          <label style={{ display: "block", fontSize: 11, color: "#8f98a5", marginTop: 16, marginBottom: 7 }}>
            Razorpay Key Secret
            <div style={fieldWrap}>
              <KeyRound size={15} color="#68717e" style={{ marginLeft: 12 }} />
              <input
                type="password"
                value={keySecret}
                onChange={(e) => setKeySecret(e.target.value)}
                placeholder="Key secret"
                style={fieldInput}
              />
            </div>
          </label>
          <button
            disabled={loading}
            type="submit"
            style={{
              marginTop: 18,
              width: "100%",
              border: 0,
              borderRadius: 9,
              background: "#f1f3f7",
              color: "#090b0e",
              padding: "13px 14px",
              fontWeight: 750,
              fontSize: 12,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 7,
              cursor: "pointer",
              opacity: loading ? 0.7 : 1,
            }}
          >
            <CheckCircle2 size={14} /> {loading ? "Validating credentials…" : "Test & connect Razorpay"}
          </button>
        </form>

        {error && (
          <div style={{ marginTop: 14, border: "1px solid #5a2730", background: "#241216", color: "#ff9aa7", borderRadius: 9, padding: 12, fontSize: 12 }}>
            {error}
          </div>
        )}

        <div style={{ marginTop: 20, display: "flex", gap: 9, alignItems: "flex-start", padding: 14, border: "1px solid #20262f", background: "#0a0e14", borderRadius: 9, color: "#737d8a", fontSize: 11, lineHeight: 1.6 }}>
          <ShieldCheck size={16} />
          <span>
            Credentials are validated server-side against Razorpay&apos;s official `/v1/payments` and `/v1/orders` APIs, then encrypted at rest with AES-256-GCM.
          </span>
        </div>

        <a
          href="https://razorpay.com/docs/api/authentication/"
          target="_blank"
          rel="noreferrer"
          style={{ marginTop: 15, display: "inline-flex", alignItems: "center", gap: 6, color: "#9aa3af", fontSize: 11, textDecoration: "none" }}
        >
          Razorpay API authentication docs <ExternalLink size={12} />
        </a>
      </div>
    </main>
  );
}

const fieldWrap = {
  display: "flex",
  alignItems: "center",
  border: "1px solid #292f39",
  background: "#090d13",
  borderRadius: 9,
  overflow: "hidden",
  marginTop: 6,
};

const fieldInput = {
  width: "100%",
  boxSizing: "border-box" as const,
  border: 0,
  outline: 0,
  background: "transparent",
  color: "#fff",
  padding: "11px 12px",
  fontSize: 12,
};
