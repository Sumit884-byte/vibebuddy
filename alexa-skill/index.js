const Alexa = require("ask-sdk-core");
const fs = require("fs");
const path = require("path");

let fileConfig = {};
const configPath = path.join(__dirname, "config.js");
if (fs.existsSync(configPath)) {
  fileConfig = require(configPath);
}

const RETRIEVAL_SERVICE_URL = process.env.RETRIEVAL_SERVICE_URL || fileConfig.RETRIEVAL_SERVICE_URL;
const RETRIEVAL_AUTH_USER = process.env.RETRIEVAL_AUTH_USER || fileConfig.RETRIEVAL_AUTH_USER;
const RETRIEVAL_AUTH_PASS = process.env.RETRIEVAL_AUTH_PASS || fileConfig.RETRIEVAL_AUTH_PASS;

async function askVibeBuddy(query) {
  if (!RETRIEVAL_SERVICE_URL) {
    throw new Error("Missing RETRIEVAL_SERVICE_URL in environment or config.js.");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  const headers = { "Content-Type": "application/json" };
  if (RETRIEVAL_AUTH_USER && RETRIEVAL_AUTH_PASS) {
    const token = Buffer.from(`${RETRIEVAL_AUTH_USER}:${RETRIEVAL_AUTH_PASS}`).toString("base64");
    headers.Authorization = `Basic ${token}`;
  }
  try {
    const res = await fetch(`${RETRIEVAL_SERVICE_URL.replace(/\/$/, "")}/query`, {
      method: "POST",
      headers,
      body: JSON.stringify({ query }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`VibeBuddy returned HTTP ${res.status}`);
    const data = await res.json();
    return data.outputSpeech || data.answer || "I did not get a reply.";
  } finally {
    clearTimeout(timer);
  }
}

const QueryIntentHandler = {
  canHandle(handlerInput) {
    return (
      Alexa.getRequestType(handlerInput.requestEnvelope) === "IntentRequest" &&
      Alexa.getIntentName(handlerInput.requestEnvelope) === "AskVibeBuddyIntent"
    );
  },
  async handle(handlerInput) {
    const query = Alexa.getSlotValue(handlerInput.requestEnvelope, "query") || "";
    try {
      const speech = await askVibeBuddy(query);
      return handlerInput.responseBuilder
        .speak(speech)
        .reprompt("Anything else?")
        .getResponse();
    } catch {
      return handlerInput.responseBuilder
        .speak("Your VibeBuddy computer did not reply within the 5-second budget.")
        .getResponse();
    }
  },
};

exports.handler = Alexa.SkillBuilders.custom()
  .addRequestHandlers(QueryIntentHandler)
  .lambda();
