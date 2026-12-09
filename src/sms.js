// Outbound texts + Twilio helpers. Without Twilio credentials every message is
// still recorded in the outbox (visible in the admin + simulator), so the whole
// workflow can be rehearsed before you buy a number.
import twilio from "twilio";

const { TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER } = process.env;

export const twilioEnabled = () => Boolean(TWILIO_ACCOUNT_SID && TWILIO_AUTH_TOKEN && TWILIO_FROM_NUMBER);

let client = null;
function getClient() {
  if (!client) client = twilio(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN);
  return client;
}

/** Send (or just record) an outbound text. Skips donors who opted out. */
export async function sendSms(store, phone, text, { kind = "notice", log = true } = {}) {
  const donor = store.find("donors", (d) => d.phone === phone);
  // The confirmation of a STOP still goes out; nothing after it does.
  if (donor?.opted_out && kind !== "reply") return null;
  const row = store.insert("outbox", { phone, text, kind, status: "queued" }, "msg");
  // Mirror into the conversation so the simulator shows it.
  const convo = store.find("conversations", (c) => c.phone === phone);
  if (convo && log) {
    convo.log.push({ dir: "out", text, at: new Date().toISOString(), kind });
    store.save();
  }
  if (!twilioEnabled() || phone.startsWith("sim:")) {
    store.update("outbox", row.id, { status: "simulated" });
    return row;
  }
  try {
    const res = await getClient().messages.create({ from: TWILIO_FROM_NUMBER, to: phone, body: text });
    store.update("outbox", row.id, { status: "sent", sid: res.sid });
  } catch (err) {
    console.error("[sms] send failed", err.message);
    store.update("outbox", row.id, { status: "failed", error: err.message });
  }
  return row;
}

const SUPPORTED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

/** Download MMS media from a Twilio webhook payload as base64 images. */
export async function fetchTwilioMedia(body) {
  const n = Number(body.NumMedia || 0);
  const images = [];
  for (let i = 0; i < Math.min(n, 4); i++) {
    const url = body[`MediaUrl${i}`];
    const type = body[`MediaContentType${i}`];
    if (!url || !SUPPORTED_IMAGE_TYPES.has(type)) continue;
    const res = await fetch(url, {
      headers: { Authorization: "Basic " + Buffer.from(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`).toString("base64") },
      redirect: "follow",
    });
    if (!res.ok) continue;
    images.push({ mediaType: type, data: Buffer.from(await res.arrayBuffer()).toString("base64") });
  }
  return images;
}

/** Verify the X-Twilio-Signature header (skipped when Twilio isn't configured). */
export function validTwilioRequest(req) {
  if (!twilioEnabled() || process.env.SKIP_TWILIO_SIGNATURE === "1") return true;
  const url = (process.env.PUBLIC_URL || `${req.protocol}://${req.get("host")}`) + req.originalUrl;
  return twilio.validateRequest(TWILIO_AUTH_TOKEN, req.get("X-Twilio-Signature") || "", url, req.body);
}

export function twiml(text) {
  const resp = new twilio.twiml.MessagingResponse();
  if (text) resp.message(text);
  return resp.toString();
}
