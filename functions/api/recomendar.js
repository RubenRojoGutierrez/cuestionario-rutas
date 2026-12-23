// functions/api/recomendar.js
export async function onRequestPost(context) {
  const { request, env } = context;

  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      {
        consejo: "",
        source: "fallback",
        fallbackReason: "bad_request",
        mensajeError: "No se pudieron leer los datos del cuestionario."
      },
      { status: 400 }
    );
  }

  const perfilKey = body.perfilKey || "senderista";
  const rangos = body.rangos || {
    km: "11–16 km",
    desnivel: "400–650 m+",
    tiempo: "3,5–5 h"
  };

  if (!env.GEMINI_API_KEY) {
    return Response.json({
      consejo: "",
      source: "fallback",
      fallbackReason: "missing_key",
      mensajeError: "En este momento nuestro asistente no puede mostrarte las rutas porque no tiene configurada la conexión con la IA."
    });
  }

  const MODELS = [
    "gemini-3.8-flash",
    "gemini-flash-latest",
    "gemini-3.5-flash-lite",
    "gemini-flash-lite-latest",
    "gemini-2.5-flash"
  ];

  // Le damos un poco más de margen porque le pedimos 4 rutas desarrolladas
  const TIMEOUT_MS = 6500;

  const prompt = `Eres un guía de montaña experto en Asturias. Un cliente ha completado un cuestionario y estos son sus parámetros ideales:
- Perfil: ${body.perfilNombre || perfilKey}
- Distancia por etapa: ${rangos.km}
- Desnivel positivo: ${rangos.desnivel}
- Tiempo en marcha: ${rangos.tiempo}
- Frecuencia anual: ${body.respuestas?.frecuencia || "No indicada"}
- Terreno preferido: ${body.respuestas?.terreno || "No indicado"}
- Notas extra del cliente: ${body.notas || "Ninguna"}

Busca en tu conocimiento y recomienda exactamente 4 rutas reales de senderismo en Asturias que encajen lo mejor posible con esa distancia, desnivel, tiempo y notas extra (por ejemplo, si menciona vértigo evita tramos aéreos o desfiladeros expuestos).

Formato de respuesta (en texto plano limpio, sin tablas):
1. Nombre de la ruta (Zona) — ~km, ~desnivel m+, ~tiempo. Una frase breve explicando por qué le encaja.
2. ...
3. ...
4. ...`;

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
            generationConfig: {
              maxOutputTokens: 420,
              temperature: 0.6
            }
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

  return Response.json({
    consejo: "",
    source: "fallback",
    fallbackReason: "models_unavailable",
    mensajeError: "En este momento nuestro asistente no puede mostrarte las rutas porque hay demasiadas peticiones o el servicio no responde. Inténtalo de nuevo en unos instantes.",
    debug: errores
  });
}
