// functions/api/recomendar.js
export async function onRequestPost(context) {
  const { request, env } = context;

  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { consejo: "No se pudieron leer los datos del cuestionario.", source: "fallback", fallbackReason: "bad_request" },
      { status: 400 }
    );
  }

  const fallbacks = {
    explorador: "Te recomendamos empezar por etapas suaves y constantes, priorizando el disfrute del paisaje y buenas paradas.",
    senderista: "Tu perfil encaja con rutas de media montaña equilibradas, combinando buenos desniveles con tramos cómodos.",
    montanero: "Puedes afrontar etapas exigentes con desnivel acumulado importante y terrenos más variados sin problema."
  };

  const perfilKey = body.perfilKey || "senderista";

  // Si no hay clave configurada en Cloudflare, devolvemos respaldo directo
  if (!env.GEMINI_API_KEY) {
    return Response.json({
      consejo: fallbacks[perfilKey] || fallbacks.senderista,
      source: "fallback",
      fallbackReason: "missing_key"
    });
  }

  // Modelos disponibles en tu clave ordenados por prioridad
  const MODELS = [
    "gemini-3.8-flash",
    "gemini-flash-latest",
    "gemini-3.5-flash-lite",
    "gemini-flash-lite-latest",
    "gemini-2.5-flash"
  ];

  // Latencia máxima por intento (en milisegundos)
  const TIMEOUT_MS = 4500;

  const prompt = `Eres guía de montaña. Un cliente tiene este perfil:
- Nivel calculado: ${body.perfilNombre || perfilKey}
- Frecuencia anual: ${body.respuestas?.frecuencia || "No indicada"}
- Tiempo cómodo: ${body.respuestas?.tiempo || "No indicado"}
- Desnivel cómodo: ${body.respuestas?.desnivel || "No indicado"}
- Terreno preferido: ${body.respuestas?.terreno || "No indicado"}
- Notas extra: ${body.notas || "Ninguna"}

Redacta un consejo breve (máximo 3 frases, tono cercano y práctico) recomendándole cómo afrontar sus próximas etapas.`;

  const errores = [];

  for (const model of MODELS) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);

    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { maxOutputTokens: 160, temperature: 0.7 }
          })
        }
      );

      clearTimeout(timeoutId);

      if (!res.ok) {
        errores.push(`${model}: HTTP ${res.status}`);
        continue;
      }

      const data = await res.json();
      const texto = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();

      if (texto) {
        return Response.json({
          consejo: texto,
          source: "ia",
          modelUsed: model
        });
      }

      errores.push(`${model}: respuesta vacía`);
    } catch (err) {
      clearTimeout(timeoutId);
      errores.push(`${model}: ${err.name === "AbortError" ? "timeout" : err.message}`);
    }
  }

  // Si fallan todos los modelos, devolvemos el Plan B
  return Response.json({
    consejo: fallbacks[perfilKey] || fallbacks.senderista,
    source: "fallback",
    fallbackReason: "models_unavailable",
    debug: errores
  });
}
