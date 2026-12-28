const FALLBACK_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-helium",
  "gemini-4-hydrogen",
  "gemini-3.1-flash-lite"
];


async function fetchGeminiWithRetry(endpointBase, model, apiKey, payload, useStream) {
  const suffix = useStream
    ? `${model}:streamGenerateContent?alt=sse`
    : `${model}:generateContent`;
  const url = `${endpointBase}/${suffix}`;

  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify(payload)
    });
    if (res.status !== 503 && res.status !== 429) return res;
    await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
  }
  return null;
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

    const payload = {
      contents: body.contents || [],
      systemInstruction: body.systemInstruction || undefined,
      generationConfig: {
        temperature: typeof body.temperature === "number" ? body.temperature : 0.7,
        maxOutputTokens: 8192
      }
    };

    const candidates = [
      requestedModel,
      ...FALLBACK_MODELS.filter((m) => m !== requestedModel)
    ];

    let upstreamRes = null;
    for (const model of candidates) {
      const res = await fetchGeminiWithRetry(endpointBase, model, apiKey, payload, useStream);
      if (!res) continue;
      upstreamRes = res;
      if (res.ok || (res.status !== 503 && res.status !== 429)) break;
    }

    if (!upstreamRes) {
      return Response.json(
        { error: "All models are temporarily busy (503/429). Please try again shortly." },
        { status: 503 }
      );
    }

    if (!upstreamRes.ok) {
      const errText = await upstreamRes.text();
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
