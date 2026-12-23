// functions/api/recomendar.js
export async function onRequestPost(context) {
  const { request, env } = context;
  const body = await request.json();

  // Textos de respaldo si la IA tarda o da rate limit
  const fallbacks = {
    explorador: "Te recomendamos empezar por etapas suaves y constantes, priorizando el disfrute del paisaje y buenas paradas.",
    senderista: "Tu perfil encaja con rutas de media montaña equilibradas, combinando buenos desniveles con tramos cómodos.",
    montanero: "Puedes afrontar etapas exigentes con desnivel acumulado importante y terrenos más variados sin problema."
  };

  const perfilKey = body.perfilKey || "senderista";

  // Si no hay API key configurada, devolvemos fallback directo
  if (!env.GEMINI_API_KEY) {
    return Response.json({
      consejo: fallbacks[perfilKey],
      source: "fallback"
    });
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4500);

  try {
    const prompt = `Eres guía de montaña. Un cliente tiene este perfil:
- Nivel calculado: ${body.perfilNombre}
- Frecuencia anual: ${body.respuestas.frecuencia}
- Tiempo cómodo: ${body.respuestas.tiempo}
- Desnivel cómodo: ${body.respuestas.desnivel}
- Terreno preferido: ${body.respuestas.terreno}
- Notas extra: ${body.notas || "Ninguna"}

Redacta un consejo breve (máximo 3 frases, tono cercano y práctico) recomendándole cómo afrontar sus próximas etapas.`;

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${env.GEMINI_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { maxOutputTokens: 150, temperature: 0.7 }
        })
      }
    );

    clearTimeout(timeoutId);

    if (!res.ok) throw new Error(`API HTTP ${res.status}`);
    const data = await res.json();
    const texto = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();

    if (!texto) throw new Error("Respuesta vacía");

    return Response.json({ consejo: texto, source: "ia" });
  } catch (err) {
    clearTimeout(timeoutId);
    // Plan B silencioso
    return Response.json({
      consejo: fallbacks[perfilKey],
      source: "fallback"
    });
  }
}
