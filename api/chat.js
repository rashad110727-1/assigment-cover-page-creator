const FALLBACK_MODELS = [
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-helium",
  "gemini-4-hydrogen"
];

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
    if (res.status !== 503 && res.status !== 429) return res;
    await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
  }
  return lastRes;
}

function buildPayload(body, includeSearch) {
  const payload = {
    contents: body.contents || [],
    systemInstruction: body.systemInstruction || undefined,
    generationConfig: {
      temperature: typeof body.temperature === "number" ? body.temperature : 0.7,
      maxOutputTokens: 8192
    }
  };

  if (includeSearch && body.enableSearch !== false) {
    payload.tools = [{ google_search: {} }];
  }
  return payload;
}

export async function POST(request) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return Response.json(
      { error: "Server missing GEMINI_API_KEY environment variable." },
      { status: 500 }
    );
  }

  try {
    const body = await request.json();
    const requestedModel = body.model || "gemini-2.5-flash";
    const useStream = body.stream !== false;
    const endpointBase = "https://generativelanguage.googleapis.com/v1beta/models";

    const candidates = [
      requestedModel,
      ...FALLBACK_MODELS.filter((m) => m !== requestedModel)
    ];

    let upstreamRes = null;
    let lastErrorText = "";

    for (const model of candidates) {
      let res = await fetchGeminiWithRetry(
        endpointBase,
        model,
        apiKey,
        buildPayload(body, true),
        useStream
      );

      if (res && !res.ok && body.enableSearch !== false && (res.status === 400 || res.status === 404)) {
        res = await fetchGeminiWithRetry(
          endpointBase,
          model,
          apiKey,
          buildPayload(body, false),
          useStream
        );
      }

      if (!res) continue;
      upstreamRes = res;

      if (res.ok) break;
      if (![404, 429, 500, 503].includes(res.status)) break;
      lastErrorText = await res.clone().text().catch(() => "");
    }

    if (!upstreamRes) {
      return Response.json(
        { error: "All models are temporarily busy (503/429). Please try again shortly." },
        { status: 503 }
      );
    }

    if (!upstreamRes.ok) {
      const errText = lastErrorText || (await upstreamRes.text());
      return new Response(errText, {
        status: upstreamRes.status,
        headers: { "Content-Type": "application/json" }
      });
    }

    if (useStream && upstreamRes.body) {
      return new Response(upstreamRes.body, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          "Connection": "keep-alive"
        }
      });
    }

    const data = await upstreamRes.text();
    return new Response(data, {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  } catch (err) {
    return Response.json(
      { error: "Proxy error", details: err.message },
      { status: 500 }
    );
  }
}