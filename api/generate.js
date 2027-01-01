// ======================================================
// DescGen AI - Production API (JSON-structured output)
// ======================================================

import crypto from "crypto";

const GEMINI_MODEL = "gemini-3.5-flash-lite";

// ======================================================
// Platform-specific guidance for the "marketplace" field
// ======================================================

const PLATFORM_GUIDANCE = {
  amazon: "Write this as Amazon-style listing copy: a benefit-led opening line, followed by five short benefit-focused bullet points (use line breaks between bullets), then a brief closing product description. Highlight keywords naturally.",
  shopify: "Write this as a Shopify product page: a short headline, a 2-3 sentence brand story, a highlights section (3-4 bullet points), and end with a call to action. Premium, brand-forward tone.",
  etsy: "Write this as an Etsy listing: warm, personal, story-driven, emphasizing handmade or small-batch quality and an emotional connection with the buyer.",
  flipkart: "Write this as a Flipkart listing: simple, direct Indian-audience language, clear benefits and features, and a buying motivation line. Keep sentences short.",
  meesho: "Write this as a Meesho listing: short, catchy, price-and-value focused, simple language for a broad Indian audience, conversion-focused.",
  woocommerce: "Write this as a WooCommerce product page: a clear headline, a benefit-led short description, a longer description with feature highlights, and a call to action. Clean, store-friendly copy for a self-hosted shop.",
  "": "Write this as a general, premium product description suitable for any online store."
};

function buildPrompt(product) {
  const guidance = PLATFORM_GUIDANCE[product.platform] || PLATFORM_GUIDANCE[""];

  return `
You are DescGen AI, a professional e-commerce copywriter. Write human-sounding, conversion-focused, benefit-led copy. Never explain your process. Return only what is requested.

PRODUCT DETAILS
Product Name: ${product.name}
Features: ${product.features}
Tone: ${product.tone}
Platform: ${product.platform || "General"}

Respond with ONLY a valid JSON object (no markdown fences, no extra text) with exactly these keys, each a string:

{
  "marketplace": "${guidance}",
  "seoTitle": "An SEO title between 50 and 60 characters, not exceeding 60.",
  "seoMeta": "An SEO meta description between 140 and 160 characters, not exceeding 160.",
  "keywords": "20 relevant SEO keywords separated by commas.",
  "instagramShort": "A punchy 1-2 sentence Instagram caption with 3-5 hashtags, under 150 characters.",
  "instagramLong": "A fuller Instagram caption with a hook, benefits, a call to action, and 8-10 hashtags.",
  "facebookHeadline": "A Facebook ad headline under 40 characters, attention-grabbing and benefit-led.",
  "facebookPrimaryText": "2-3 sentences of conversion-focused Facebook ad copy.",
  "facebookCTA": "A short call-to-action phrase, e.g. Shop Now or Get Yours Today.",
  "whatsapp": "A short WhatsApp promotional message.",
  "faq": "5 common customer questions with answers, formatted as Q: ... A: ... pairs separated by line breaks.",
  "specifications": "A clean list of product specifications based on the given features, one per line."
}

Fill in real content for every key based on the product details above — the text in the JSON template shown is instruction, not literal output. Every key must have real, non-empty content. Return ONLY the JSON object, nothing else.
`;
}


// ======================================================
// Clean User Input
// ======================================================

function cleanInput(value = "") {
  return String(value).trim().replace(/[<>]/g, "").substring(0, 2000);
}


// ======================================================
// Gemini API Call (JSON mode)
// ======================================================

function createGeminiBody(prompt) {
  return {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.8,
      topP: 0.95,
      maxOutputTokens: 8192,
      responseMimeType: "application/json"
    }
  };
}

async function callGemini(apiKey, prompt) {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${apiKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(createGeminiBody(prompt))
    }
  );

  if (!response.ok) {
    const errorText = await response.text();
    console.error("Gemini API Error:", errorText);
    throw new Error("Gemini API failed");
  }

  const data = await response.json();
  return data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
}

async function callGeminiWithRetry(apiKey, prompt) {
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await callGemini(apiKey, prompt);
    } catch (error) {
      console.error(`Gemini attempt ${attempt} failed:`, error.message);
      if (attempt === maxAttempts) throw error;
      await new Promise(resolve => setTimeout(resolve, attempt * 1500));
    }
  }
}


// ======================================================
// Safe JSON Parsing (strip markdown fences if present)
// ======================================================

const EXPECTED_KEYS = [
  "marketplace", "seoTitle", "seoMeta", "keywords",
  "instagramShort", "instagramLong",
  "facebookHeadline", "facebookPrimaryText", "facebookCTA",
  "whatsapp", "faq", "specifications"
];

function parseAIResponse(text = "") {
  const cleaned = text.replace(/```json/gi, "").replace(/```/g, "").trim();

  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    console.error("JSON parse failed:", err.message, "Raw text:", cleaned.slice(0, 500));
    throw new Error("AI response was not valid JSON");
  }

  const result = {};
  EXPECTED_KEYS.forEach(key => {
    result[key] = typeof parsed[key] === "string" ? parsed[key].trim() : "";
  });

  return result;
}


// ======================================================
// Request Validation
// ======================================================

function validateRequest(body = {}) {
  const errors = [];
  if (!body.name || !body.name.trim()) errors.push("Product name is required");
  if (!body.features || !body.features.trim()) errors.push("Product features are required");
  if (!body.tone || !body.tone.trim()) errors.push("Tone is required");
  return errors;
}

function errorResponse(message) {
  return { success: false, error: message };
}


// ======================================================
// Allowed origins (basic anti-abuse — blocks direct script/bot calls)
// ======================================================

const ALLOWED_ORIGINS = [
  "https://www.descgenai.online",
  "https://descgenai.online",
  "https://descgen-delta.vercel.app"
];

function isAllowedOrigin(req) {
  const origin = req.headers.origin || "";
  const referer = req.headers.referer || "";
  return ALLOWED_ORIGINS.some(o => origin.startsWith(o) || referer.startsWith(o));
}


// ======================================================
// Verify the real logged-in user via their Supabase session
// token — never trust an email the client claims in the body.
// ======================================================

async function getVerifiedEmail(req, supabaseUrl, supabaseKey) {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (!token || !supabaseUrl || !supabaseKey) return null;

  try {
    const res = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: {
        apikey: supabaseKey,
        Authorization: `Bearer ${token}`
      }
    });
    if (!res.ok) return null;
    const user = await res.json();
    return user && user.email ? user.email.toLowerCase().trim() : null;
  } catch {
    return null;
  }
}


// ======================================================
// Limits. Each request first writes a "hit", then checks whether its hit is
// among the first N in the window, so parallel requests cannot slip through.
// ======================================================

const PER_MINUTE_FREE = 5;
const PER_MINUTE_PRO = 10;
const DAILY_PER_ACCOUNT = 5;    // signed in, no active plan
const DAILY_PER_NETWORK = 30;   // signed out; many mobile users share one IP
// Separate daily pools, so signed-out traffic can never use up what free accounts get.
const FREE_ANON_DAILY = Number(process.env.FREE_ANON_DAILY) || 350;       // all signed-out visitors
const FREE_ACCOUNT_DAILY = Number(process.env.FREE_ACCOUNT_DAILY) || 150; // all free accounts

const PRO_DAYS = 30; // one payment unlocks Pro for this many days
const PLAN_LIMITS = { monthly: 300, annual: 300 };

function db(supabaseUrl, supabaseKey, path, options = {}) {
  return fetch(`${supabaseUrl}/rest/v1/${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      apikey: supabaseKey,
      Authorization: `Bearer ${supabaseKey}`,
      ...(options.headers || {})
    }
  });
}

// Backup limiter used only while the database is unreachable (per server instance).
const memoryHits = new Map();
function memoryAllow(key, max) {
  const now = Date.now();
  const hits = (memoryHits.get(key) || []).filter(t => now - t < 60000);
  if (hits.length >= max) return false;
  hits.push(now);
  memoryHits.set(key, hits);
  return true;
}

async function takeSlot(key, seconds, max, supabaseUrl, supabaseKey) {
  try {
    const insert = await db(supabaseUrl, supabaseKey, "rate_limits?select=id", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ email: key })
    });
    if (!insert.ok) throw new Error(`insert ${insert.status}`);
    const [mine] = await insert.json();

    const since = new Date(Date.now() - seconds * 1000).toISOString();
    const res = await db(supabaseUrl, supabaseKey,
      `rate_limits?email=eq.${encodeURIComponent(key)}&created_at=gte.${encodeURIComponent(since)}&select=id&order=created_at.asc,id.asc&limit=${max}`);
    if (!res.ok) throw new Error(`select ${res.status}`);
    const first = await res.json();

    if (first.some(row => row.id === mine.id)) return true;
    // Over the limit: remove our hit so rejected tries don't use up quota.
    await db(supabaseUrl, supabaseKey, `rate_limits?id=eq.${mine.id}`, { method: "DELETE" });
    return false;
  } catch (error) {
    console.error("Rate limit store unavailable:", error.message);
    return memoryAllow(key, Math.min(max, PER_MINUTE_FREE));
  }
}

async function getPlan(email, supabaseUrl, supabaseKey) {
  try {
    const since = new Date(Date.now() - PRO_DAYS * 86400000).toISOString();
    const res = await db(supabaseUrl, supabaseKey,
      `subscriptions?email=eq.${encodeURIComponent(email)}&status=eq.active&or=${encodeURIComponent("(unlimited.eq.true,created_at.gte." + since + ")")}&select=id,plan,unlimited,generations_used,period_start&order=unlimited.desc,created_at.desc&limit=1`);
    if (!res.ok) return null;
    const rows = await res.json();
    return rows[0] || null;
  } catch (error) {
    console.error("Database unreachable:", error.message);
    return null;
  }
}

// Adds 1 to the monthly count only if nobody else changed it in the meantime.
async function usePlanCredit(email, row, supabaseUrl, supabaseKey) {
  const limit = PLAN_LIMITS[row.plan] || 300;
  try {
    for (let attempt = 0; attempt < 15 && row; attempt++) {
      const expired = (Date.now() - new Date(row.period_start)) / 86400000 >= 30;
      const used = expired ? 0 : row.generations_used || 0;
      if (used >= limit) return { allowed: false, limit };

      const old = row.generations_used == null ? "is.null" : `eq.${row.generations_used}`;
      const res = await db(supabaseUrl, supabaseKey, `subscriptions?id=eq.${row.id}&generations_used=${old}&select=id`, {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          generations_used: used + 1,
          period_start: expired ? new Date().toISOString() : row.period_start
        })
      });
      if (!res.ok) return { allowed: true };
      if ((await res.json()).length) return { allowed: true };
      row = await getPlan(email, supabaseUrl, supabaseKey);
    }
    return { allowed: false, busy: true };
  } catch (error) {
    console.error("Database unreachable:", error.message);
    return { allowed: true };
  }
}

function clientKey(req) {
  const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  const ip = fwd || req.headers["x-real-ip"] || (req.socket && req.socket.remoteAddress) || "unknown";
  const salt = process.env.IP_HASH_SALT || "descgen";
  return "ip:" + crypto.createHash("sha256").update(ip + salt).digest("hex").slice(0, 32);
}

// Returns null when allowed, or { status, message } when the request must stop.
async function enforceLimits(req, email, supabaseUrl, supabaseKey) {
  const row = email ? await getPlan(email, supabaseUrl, supabaseKey) : null;
  const who = email || clientKey(req);
  const tooFast = { status: 429, message: "You're generating too quickly. Please wait a minute and try again." };

  if (!await takeSlot(who, 60, row ? PER_MINUTE_PRO : PER_MINUTE_FREE, supabaseUrl, supabaseKey)) return tooFast;

  if (row) {
    if (row.unlimited) return null;
    const usage = await usePlanCredit(email, row, supabaseUrl, supabaseKey);
    if (usage.allowed) return null;
    return usage.busy ? tooFast : { status: 403, message: `You've reached your plan's limit of ${usage.limit} generations this month. Upgrade or wait for your next billing cycle.` };
  }

  const daily = email ? DAILY_PER_ACCOUNT : DAILY_PER_NETWORK;
  if (!await takeSlot("day:" + who, 86400, daily, supabaseUrl, supabaseKey)) {
    return { status: 429, message: "Today's free generations are used up. Upgrade to Pro, or come back tomorrow." };
  }
  const pool = email ? ["all:accounts", FREE_ACCOUNT_DAILY] : ["all:anon", FREE_ANON_DAILY];
  if (!await takeSlot(pool[0], 86400, pool[1], supabaseUrl, supabaseKey)) {
    return { status: 429, message: "Free generations are very busy today. Please try again tomorrow, or upgrade to Pro." };
  }
  return null;
}


// ======================================================
// Human check for signed-out visitors (Cloudflare Turnstile).
// Each generation needs a fresh, one-time token that only a real browser
// passing Cloudflare's check can get, so scripts can't drain the free pool.
// ======================================================

const TURNSTILE_HOSTS = ["descgenai.online", "www.descgenai.online", "descgen-delta.vercel.app"];

async function isHuman(req, token) {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) {
    console.error("TURNSTILE_SECRET_KEY missing: human check skipped");
    return true;
  }
  if (!token || typeof token !== "string" || token.length > 2048) return false;

  try {
    const form = new URLSearchParams({ secret, response: token });
    const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    if (ip) form.set("remoteip", ip);
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form
    });
    const data = await r.json();
    return !!data.success && TURNSTILE_HOSTS.includes(data.hostname);
  } catch (error) {
    console.error("Turnstile unreachable, allowing request:", error.message);
    return true; // a Cloudflare outage shouldn't take the free tool down
  }
}


// ======================================================
// Vercel Serverless Function
// ======================================================

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json(errorResponse("Method not allowed"));
  }

  if (!isAllowedOrigin(req)) {
    return res.status(403).json(errorResponse("Forbidden"));
  }

  const apiKey = process.env.GEMINI_API_KEY;
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_KEY;

  if (!apiKey) {
    return res.status(500).json(errorResponse("GEMINI_API_KEY is missing"));
  }

  try {
    const body = req.body || {};
    const errors = validateRequest(body);

    if (errors.length > 0) {
      return res.status(400).json({ success: false, errors });
    }

    const email = await getVerifiedEmail(req, supabaseUrl, supabaseKey);

    if (!email && !await isHuman(req, body.humanToken)) {
      return res.status(403).json(errorResponse("Please complete the quick human check below the button, then try again."));
    }

    if (supabaseUrl && supabaseKey) {
      const blocked = await enforceLimits(req, email, supabaseUrl, supabaseKey);
      if (blocked) {
        return res.status(blocked.status).json(errorResponse(blocked.message));
      }
    }

    const rawPlatform = cleanInput(body.platform || "").toLowerCase();
    const platform = PLATFORM_GUIDANCE[rawPlatform] ? rawPlatform : "";

    const product = {
      name: cleanInput(body.name),
      features: cleanInput(body.features),
      tone: cleanInput(body.tone),
      platform
    };

    const prompt = buildPrompt(product);
    const aiText = await callGeminiWithRetry(apiKey, prompt);

    if (!aiText) {
      return res.status(502).json(errorResponse("AI returned empty response"));
    }

    const result = parseAIResponse(aiText);

    return res.status(200).json({ success: true, data: result });

  } catch (error) {
    console.error("Server Error:", error);
    return res.status(500).json(errorResponse("Something went wrong. Please try again."));
  }
}
