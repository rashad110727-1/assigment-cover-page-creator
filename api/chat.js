const MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-2.5-flash-lite"
];

function getKeys() {
  const list = [
    process.env.GEMINI_API_KEY,
    process.env.GEMINI_API_KEY_FALLBACK,
    ...(process.env.GEMINI_API_KEYS || "").split(",")
  ];
  return [...new Set(list.map((k) => (k || "").trim()).filter(Boolean))];
}

function normalizeModel(model) {
  const m = typeof model === "string" ? model.trim() : "";
  return MODELS.includes(m) ? m : "gemini-3.5-flash-lite";
}

async function callGemini(model, token, body, useStream) {
  const action = useStream
    ? `${model}:streamGenerateContent?alt=sse`
    : `${model}:generateContent`;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${action}`;

  const isAq = token.startsWith("AQ.");
  const headers = { "Content-Type": "application/json" };
  if (isAq) {
    headers["Authorization"] = `Bearer ${token}`;
  } else {
    headers["x-goog-api-key"] = token;
  }

  const payload = {
    contents: body.contents,
    generationConfig: {
      temperature: typeof body.temperature === "number" ? body.temperature : 0.7,
      maxOutputTokens:
        typeof body.maxOutputTokens === "number"
          ? Math.min(Math.max(body.maxOutputTokens, 256), 8192)
          : 4096
    }
  };
  if (body.systemInstruction) {
    payload.systemInstruction = body.systemInstruction;
  }

  let res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(payload)
  });

  if (!res.ok && isAq && [401, 403].includes(res.status)) {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": token
      },
      body: JSON.stringify(payload)
    });
  }

  return res;
}

export async function POST(request) {
  const keys = getKeys();
  if (!keys.length) {
    return Response.json(
      { error: "GEMINI_API_KEY missing in Vercel Environment Variables." },
      { status: 500 }
    );
  }

  try {
    const body = await request.json();
    if (!Array.isArray(body.contents) || body.contents.length === 0) {
      return Response.json({ error: "contents array is required." }, { status: 400 });
    }

    const primaryModel = normalizeModel(body.model);
    const orderedModels = [primaryModel, ...MODELS.filter((m) => m !== primaryModel)];
    const useStream = body.stream !== false;

    let lastStatus = 503;
    let lastErr = "";

    for (const model of orderedModels) {
      for (const key of keys) {
        const res = await callGemini(model, key, body, useStream);
        if (res.ok) {
          const headers = {
            "Content-Type": useStream
              ? "text/event-stream; charset=utf-8"
              : "application/json",
            "X-Dip-Model": model
          };
          if (useStream && res.body) {
            headers["Cache-Control"] = "no-cache, no-transform";
            return new Response(res.body, { status: 200, headers });
          }
          return new Response(await res.text(), { status: 200, headers });
        }

        lastStatus = res.status;
        lastErr = await res.text().catch(() => "");

        if (![404, 429, 500, 503].includes(res.status)) {
          return new Response(lastErr || JSON.stringify({ error: `HTTP ${res.status}` }), {
            status: res.status,
            headers: { "Content-Type": "application/json" }
          });
        }
      }
    }

    return new Response(
      lastErr || JSON.stringify({ error: `Quota/model limit reached (${lastStatus}).` }),
      { status: lastStatus || 429, headers: { "Content-Type": "application/json" } }
    );
  } catch (err) {
    return Response.json({ error: err.message || "Proxy error" }, { status: 500 });
  }
}