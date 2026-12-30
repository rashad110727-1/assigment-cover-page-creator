const FALLBACK_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash"
];

function collectApiKeys() {
  const extraKeys = (process.env.GEMINI_API_KEYS || "")
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);

  return [
    process.env.GEMINI_API_KEY,
    process.env.GEMINI_API_KEY_FALLBACK,
    ...extraKeys
  ]
    .map((k) => (typeof k === "string" ? k.trim() : ""))
    .filter((k) => k.startsWith("AIzaSy"))
    .filter((k, i, arr) => arr.indexOf(k) === i);
}

async function fetchGeminiWithRetry(endpointBase, model, apiKey, payload, useStream) {
  const suffix = useStream
    ? `${model}:streamGenerateContent?alt=sse`
    : `${model}:generateContent`;
  const url = `${endpointBase}/${suffix}`;

  let lastRes = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify(payload)
    });
    lastRes = res;

    if (res.ok || [400, 401, 403, 404, 429].includes(res.status)) {
      return res;
    }

    await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
  }
  return lastRes;
}

function buildPayload(body, includeSearch) {
  const payload = {
    contents: Array.isArray(body.contents) ? body.contents : [],
    generationConfig: {
      temperature: typeof body.temperature === "number" ? body.temperature : 0.7,
      maxOutputTokens: 8192
    }
  };

  if (body.systemInstruction) {
    payload.systemInstruction = body.systemInstruction;
  }

  if (includeSearch && body.enableSearch !== false) {
    payload.tools = [{ google_search: {} }];
  }

  return payload;
}

export async function POST(request) {
  const apiKeys = collectApiKeys();

  if (!apiKeys.length) {
    return Response.json(
      { error: "Missing valid Gemini API key (AIzaSy...) in environment variables." },
      { status: 500 }
    );
  }

  try {
    const body = await request.json();
    const requestedModel = body.model || "gemini-3.5-flash-lite";
    const useStream = body.stream !== false;
    const wantsSearch = body.enableSearch !== false;
    const endpointBase = "https://generativelanguage.googleapis.com/v1beta/models";

    const candidates = [
      requestedModel,
      ...FALLBACK_MODELS.filter((m) => m !== requestedModel)
    ];

    let upstreamRes = null;
    let lastErrorText = "";
    let lastStatus = 502;
    let usedSearch = false;
    let usedKeyIndex = -1;

    const startOffset = Math.floor(Math.random() * apiKeys.length);
    const rotatedKeys = [
      ...apiKeys.slice(startOffset),
      ...apiKeys.slice(0, startOffset)
    ];

    outer: for (let kIdx = 0; kIdx < rotatedKeys.length; kIdx++) {
      const apiKey = rotatedKeys[kIdx];

      for (const model of candidates) {
        let res = await fetchGeminiWithRetry(
          endpointBase,
          model,
          apiKey,
          buildPayload(body, wantsSearch),
          useStream
        );

        // শুধু 400/404 এলে google_search ছাড়া একবার চেষ্টা (429-এ search বাদ দেব না)
        if (res && !res.ok && wantsSearch && [400, 404].includes(res.status)) {
          res = await fetchGeminiWithRetry(
            endpointBase,
            model,
            apiKey,
            buildPayload(body, false),
            useStream
          );
          if (res && res.ok) usedSearch = false;
        } else if (res && res.ok) {
          usedSearch = wantsSearch;
        }

        if (!res) continue;

        upstreamRes = res;
        lastStatus = res.status;

        if (res.ok) {
          usedKeyIndex = (startOffset + kIdx) % apiKeys.length;
          break outer;
        }

        lastErrorText = await res.text().catch(() => "");

        if ([401, 403, 429].includes(res.status)) {
          break;
        }

        if (![404, 500, 503].includes(res.status)) {
          break outer;
        }
      }
    }

    if (!upstreamRes) {
      return Response.json(
        { error: "All models are temporarily busy (503/429). Please try again shortly." },
        { status: 503 }
      );
    }

    if (!upstreamRes.ok) {
      if (lastStatus === 429) {
        return Response.json(
          {
            error: "Gemini API quota/rate limit exceeded (429). Please check billing or add another AIzaSy key."
          },
          { status: 429 }
        );
      }

      return new Response(
        lastErrorText || JSON.stringify({ error: `Upstream error ${lastStatus}` }),
        {
          status: lastStatus,
          headers: { "Content-Type": "application/json" }
        }
      );
    }

    const headers = {
      "Content-Type": useStream
        ? "text/event-stream; charset=utf-8"
        : "application/json",
      "X-Dip-Search-Enabled": usedSearch ? "true" : "false",
      "X-Dip-Key-Slot": String(usedKeyIndex + 1)
    };

    if (useStream && upstreamRes.body) {
      headers["Cache-Control"] = "no-cache, no-transform";
      headers["Connection"] = "keep-alive";
      return new Response(upstreamRes.body, { status: 200, headers });
    }

    const data = await upstreamRes.text();
    return new Response(data, { status: 200, headers });
  } catch (err) {
    return Response.json(
      { error: "Proxy error", details: err.message },
      { status: 500 }
    );
  }
}
