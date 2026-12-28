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
    const fallbackChain = [
      body.model,
      "gemini-3.5-flash-lite",
      "gemini-4-hydrogen",
      "gemini-helium"
    ].filter((m, i, arr) => m && arr.indexOf(m) === i);

    let lastStatus = 500;
    let lastData = "";

    for (const model of fallbackChain) {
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

      lastStatus = upstreamRes.status;
      lastData = await upstreamRes.text();

      if (upstreamRes.ok) {
        return new Response(lastData, {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      if (lastStatus !== 503 && lastStatus !== 429) {
        break;
      }
    }

    return new Response(lastData, {
      status: lastStatus,
      headers: { "Content-Type": "application/json" }
    });
  } catch (err) {
    return Response.json(
      { error: "Proxy error", details: err.message },
      { status: 500 }
    );
  }
}
