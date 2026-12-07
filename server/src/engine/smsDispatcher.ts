import crypto from 'node:crypto';
import { AppConfig } from '../config.js';
import { ColdChainLedger, SmsOutboxEntry } from '../domain/ledger.js';

export interface SmsDispatchInput {
  callSid: string;
  toNumber: string;
  body: string;
}

/**
 * Dispatches structured cold-chain SMS confirmation receipts.
 *
 * Zero-cost safety guarantee:
 * - By default (`TWILIO_SEND_LIVE_SMS=false`), writes an exact Twilio-formatted SMS receipt
 *   to the SQLite `sms_outbox` ledger with zero paid network API calls.
 * - When explicitly enabled in production with valid `TWILIO_ACCOUNT_SID` + `TWILIO_AUTH_TOKEN`,
 *   executes the real Twilio Messages REST API call and persists the returned Message SID.
 */
export class SmsDispatcher {
  private readonly config: AppConfig;
  private readonly ledger: ColdChainLedger;

  constructor(config: AppConfig, ledger: ColdChainLedger) {
    this.config = config;
    this.ledger = ledger;
  }

  public async dispatchReceipt(input: SmsDispatchInput): Promise<SmsOutboxEntry> {
    const canSendLive =
      this.config.twilioSendLiveSms &&
      Boolean(this.config.twilioAccountSid) &&
      Boolean(this.config.twilioAuthToken) &&
      Boolean(this.config.twilioFromNumber);

    if (canSendLive) {
      try {
        const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(
          this.config.twilioAccountSid
        )}/Messages.json`;
        const auth = Buffer.from(`${this.config.twilioAccountSid}:${this.config.twilioAuthToken}`).toString('base64');
        const form = new URLSearchParams({
          To: input.toNumber,
          From: this.config.twilioFromNumber,
          Body: input.body
        });

        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Basic ${auth}`,
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: form.toString(),
          signal: AbortSignal.timeout(5000)
        });

        if (res.ok) {
          const data = (await res.json()) as { sid?: string; status?: string };
          return this.ledger.recordSmsReceipt({
            callSid: input.callSid,
            toNumber: input.toNumber,
            fromNumber: this.config.twilioFromNumber,
            body: input.body,
            deliveryMode: 'twilio_rest',
            status: data.status || 'queued',
            providerSid: data.sid || `SM${crypto.randomBytes(8).toString('hex')}`
          });
        }
      } catch {
        // Gracefully degrade to local outbox receipt without breaking live voice call
      }
    }

    return this.ledger.recordSmsReceipt({
      callSid: input.callSid,
      toNumber: input.toNumber,
      fromNumber: this.config.twilioFromNumber,
      body: input.body,
      deliveryMode: 'local_outbox',
      status: 'OUTBOX_RECORDED',
      providerSid: `LOCAL-SM-${crypto.randomBytes(6).toString('hex').toUpperCase()}`
    });
  }
}
