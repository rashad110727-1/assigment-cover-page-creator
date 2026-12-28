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
    const allowedModels = new Set([
      "gemini-helium",
      "gemini-4-hydrogen",
      "gemini-3.8-flash",
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite"
    ]);
    const model = allowedModels.has(body.model) ? body.model : "gemini-helium";

    const upstreamRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify({
          contents: body.contents || [],
          systemInstruction: body.systemInstruction || undefined,
          generationConfig: {
            temperature: typeof body.temperature === "number" ? body.temperature : 0.7,
            maxOutputTokens: 8192
          }
        })
      }
    );

    const data = await upstreamRes.text();
    return new Response(data, {
      status: upstreamRes.status,
      headers: { "Content-Type": "application/json" }
    });
  } catch (err) {
    return Response.json(
      { error: "Proxy error", details: err.message },
      { status: 500 }
    );
  }
}