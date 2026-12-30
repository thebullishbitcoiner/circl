import { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import QRCode from "react-qr-code";
import Overlay from "./Overlay.jsx";
import { haptic } from "../utils.js";
import { pool } from "../nostr.js";
import { DEFAULT_RELAYS } from "../constants.js";

// Shown when the connected wallet can't cover a zap: the zap's invoice as a QR
// (plus copy / open-in-wallet) so it can be paid from another wallet. Watches
// for the zap receipt and confirms once it lands (onPaid gets the receipt; with
// dismissOnPaid the sheet closes so the caller's zap animation can play instead).
// isZap false: the recipient's server took no zap request, so the payment can't
// count as a zap and no receipt will come.
export default function ZapInvoiceModal({ invoice, amountSats, recipientPubkey, isZap = true, onPaid, dismissOnPaid, onDismiss }) {
  const [copied, setCopied] = useState(false);
  const [paid, setPaid] = useState(false);
  const paidCb = useRef({ onPaid, dismissOnPaid, onDismiss });
  paidCb.current = { onPaid, dismissOnPaid, onDismiss };

  useEffect(() => {
    if (!recipientPubkey || !isZap) return;
    let done = false;
    const relayUrls = [...new Set([...DEFAULT_RELAYS, ...pool.relays.keys()])];
    const since = Math.floor(Date.now() / 1000) - 120;
    const sub = pool.subscription(relayUrls, [{ kinds: [9735], "#p": [recipientPubkey], since }]).subscribe({
      next: ev => {
        const bolt11 = ev.tags?.find(t => t[0] === "bolt11")?.[1];
        if (done || !bolt11 || bolt11.toLowerCase() !== invoice.toLowerCase()) return;
        done = true;
        haptic.heavy?.();
        const { onPaid, dismissOnPaid, onDismiss } = paidCb.current;
        onPaid?.(ev);
        if (dismissOnPaid) onDismiss?.();
        else setPaid(true);
      },
      error: () => {},
    });
    return () => sub.unsubscribe();
  }, [invoice, recipientPubkey, isZap]);

  const handleCopy = () => {
    haptic.light?.();
    navigator.clipboard.writeText(invoice).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }).catch(() => {});
  };

  return createPortal(
    <Overlay onDismiss={onDismiss} centered className="zap-overlay">
      <div className="zap-modal noffer-modal zap-invoice-modal" onClick={e => e.stopPropagation()}>
        <div className="zap-modal-header">
          <div>
            <div className="zap-modal-title">⚡ Zap {amountSats ? `${amountSats.toLocaleString()} sats` : ""}</div>
            <div className="zap-modal-sub">
              {paid ? "Paid" : "Insufficient wallet balance. Pay this invoice from another wallet."}
              {!paid && !isZap && " The recipient's server doesn't support Nostr zaps, so this payment won't show as a zap."}
            </div>
          </div>
          <button type="button" className="zap-modal-close" onClick={onDismiss} aria-label="Close">×</button>
        </div>

        {paid ? (
          <div className="noffer-paid">
            <svg width={48} height={48} viewBox="0 0 24 24" fill="none" stroke="#22c55e" strokeWidth={2}><circle cx="12" cy="12" r="10"/><polyline points="9 12 11 14 15 10"/></svg>
            <span className="noffer-paid-label">Zap sent!</span>
            <button className="zap-send-btn" style={{ marginTop: 4 }} onClick={onDismiss}>Done</button>
          </div>
        ) : (
          <div className="noffer-invoice">
            <a className="noffer-qr" href={`lightning:${invoice}`} aria-label="Open in wallet">
              <QRCode
                value={`lightning:${invoice}`.toUpperCase()}
                size={300}
                bgColor="#ffffff"
                fgColor="#000000"
                level="M"
                style={{ display: "block", width: "100%", height: "auto" }}
              />
            </a>
            <div className="noffer-invoice-string">
              <input
                className="noffer-invoice-input"
                readOnly
                value={invoice}
                onFocus={e => e.target.select()}
              />
              <button
                className={`noffer-invoice-copy-btn${copied ? " copied" : ""}`}
                type="button"
                onClick={handleCopy}
                aria-label={copied ? "Copied" : "Copy"}
                title={copied ? "Copied!" : "Copy"}
              >
                {copied
                  ? <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5}><polyline points="20 6 9 17 4 12" /></svg>
                  : <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><rect x="9" y="9" width="13" height="13" rx="2" ry="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
                }
              </button>
            </div>
            <a className="zap-send-btn zap-invoice-open" href={`lightning:${invoice}`}>Open in wallet app</a>
          </div>
        )}
      </div>
    </Overlay>,
    document.body
  );
}
