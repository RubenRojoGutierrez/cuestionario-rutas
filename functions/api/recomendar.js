// functions/api/recomendar.js

const tokenLimitCache = new Map();

async function getModelMaxOutputTokens(model, apiKey, timeoutMs = 3000) {
  if (tokenLimitCache.has(model)) {
    return tokenLimitCache.get(model);
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}?key=${apiKey}`,
      { signal: controller.signal }
    );
    clearTimeout(timeoutId);

    if (res.ok) {
      const info = await res.json();
      const limit = Number(info?.outputTokenLimit);
      if (Number.isFinite(limit) && limit > 0) {
        tokenLimitCache.set(model, limit);
        return limit;
      }
    }
  } catch {
    clearTimeout(timeoutId);
  }

  return 8192;
}

function getDaysFromToday(dateStr) {
  if (!dateStr) return null;
  const now = new Date();
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const parts = dateStr.split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  const targetUtc = Date.UTC(parts[0], parts[1] - 1, parts[2]);
  return Math.round((targetUtc - todayUtc) / 86400000);
}

function describeWmoCode(code) {
  const map = {
    0: "Despejado",
    1: "Mayormente despejado",
    2: "Parcialmente nublado",
    3: "Nublado",
    45: "Niebla",
    48: "Niebla con escarcha",
    51: "Llovizna ligera",
    53: "Llovizna moderada",
    55: "Llovizna intensa",
    61: "Lluvia ligera",
    63: "Lluvia moderada",
    65: "Lluvia fuerte",
    71: "Nieve ligera",
    73: "Nieve moderada",
    75: "Nieve intensa",
    80: "Chubascos ligeros",
    81: "Chubascos moderados",
    82: "Chubascos fuertes",
    95: "Tormenta"
  };
  return map[code] || "Tiempo variable";
}

async function getAsturiasWeather(dateStr) {
  const diffDays = getDaysFromToday(dateStr);

  if (diffDays === null) {
    return null;
  }

  if (diffDays < 0) {
    return {
      available: false,
      fecha: dateStr,
      mensaje:
        "La fecha seleccionada es anterior a hoy, así que no es posible mostrar una previsión meteorológica."
    };
  }

  if (diffDays > 15) {
    return {
      available: false,
      fecha: dateStr,
      mensaje:
        `Faltan ${diffDays} días para esa fecha. A tanta distancia no podemos mostrar una predicción del tiempo porque no es fiable; vuelve a consultarlo cuando queden 15 días o menos.`
    };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);

  try {
    const url =
      `https://api.open-meteo.com/v1/forecast` +
      `?latitude=43.3619&longitude=-5.8494` +
      `&daily=weathercode,temperature_2m_max,temperature_2m_min,precipitation_probability_max,windspeed_10m_max` +
      `&timezone=Europe%2FMadrid` +
      `&start_date=${encodeURIComponent(dateStr)}` +
      `&end_date=${encodeURIComponent(dateStr)}`;

    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timeoutId);

    if (!res.ok) {
      return {
        available: false,
        fecha: dateStr,
        mensaje:
          "En este momento no se pudo obtener la previsión meteorológica. Consulta un parte oficial antes de salir."
      };
    }

    const data = await res.json();
    const d = data?.daily;
    if (!d || !d.time || d.time.length === 0) {
      return {
        available: false,
        fecha: dateStr,
        mensaje:
          "No hay datos meteorológicos disponibles para esa fecha en este momento."
      };
    }

    const code = d.weathercode?.[0];
    return {
      available: true,
      fecha: dateStr,
      estado: describeWmoCode(code),
      tempMin: d.temperature_2m_min?.[0],
      tempMax: d.temperature_2m_max?.[0],
      probLluvia: d.precipitation_probability_max?.[0],
      vientoMax: d.windspeed_10m_max?.[0],
      disclaimer:
        "Descargo de responsabilidad: las predicciones meteorológicas no siempre son fiables y pueden cambiar con rapidez en la montaña. Consulta un parte oficial actualizado (AEMET o similar) antes de salir."
    };
  } catch (err) {
    clearTimeout(timeoutId);
    return {
      available: false,
      fecha: dateStr,
      mensaje:
        "No fue posible conectar con el servicio meteorológico en este momento. Consulta un parte oficial antes de salir."
    };
  }
}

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
  const fechaRuta = body.fechaRuta || "";

  const weatherPromise = getAsturiasWeather(fechaRuta);

  if (!env.GEMINI_API_KEY) {
    const meteo = await weatherPromise;
    return Response.json({
      consejo: "",
      meteo,
      source: "fallback",
      fallbackReason: "missing_key",
      mensajeError:
        "En este momento nuestro asistente no puede mostrarte las rutas porque no tiene configurada la conexión con la IA."
    });
  }

  const MODELS = [
    "gemini-3.8-flash",
    "gemini-flash-latest",
    "gemini-2.5-flash",
    "gemini-pro-latest",
    "gemini-2.5-pro",
    "gemini-3.5-flash-lite",
    "gemini-flash-lite-latest",
    "gemma-4-31b-it"
  ];

  const TIMEOUT_MS = 12000;

  const meteo = await weatherPromise;
  const infoFecha = fechaRuta
    ? `\n- Fecha prevista de la ruta: ${fechaRuta}`
    : "";
  const infoMeteo =
    meteo && meteo.available
      ? `\n- Previsión orientativa para ese día en Asturias: ${meteo.estado}, ${meteo.tempMin}°C / ${meteo.tempMax}°C, probabilidad de lluvia ${meteo.probLluvia}%, viento hasta ${meteo.vientoMax} km/h.`
      : "";

  const prompt = `Eres un guía de montaña experto en Asturias. Un cliente ha completado un cuestionario y estos son sus parámetros ideales:
- Perfil: ${body.perfilNombre || perfilKey}
- Distancia por etapa: ${rangos.km}
- Desnivel positivo: ${rangos.desnivel}
- Tiempo en marcha: ${rangos.tiempo}
- Frecuencia anual: ${body.respuestas?.frecuencia || "No indicada"}
- Terreno preferido: ${body.respuestas?.terreno || "No indicado"}
- Notas extra del cliente: ${body.notas || "Ninguna"}${infoFecha}${infoMeteo}

Busca en tu conocimiento y recomienda exactamente 4 rutas reales de senderismo en Asturias que encajen lo mejor posible con esa distancia, desnivel, tiempo y notas extra (por ejemplo, si menciona vértigo evita tramos aéreos o desfiladeros expuestos).

Formato de respuesta (en texto plano limpio, sin tablas ni asteriscos de markdown):
1. Nombre de la ruta (Zona) — ~km, ~desnivel m+, ~tiempo. Una frase breve explicando por qué le encaja.
2. ...
3. ...
4. ...`;

  const errores = [];

  for (const model of MODELS) {
    const maxOutputTokens = await getModelMaxOutputTokens(
      model,
      env.GEMINI_API_KEY
    );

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
              maxOutputTokens,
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
      const candidate = data?.candidates?.[0];

      const texto = (candidate?.content?.parts || [])
        .map((p) => (typeof p.text === "string" ? p.text : ""))
        .join("")
        .trim();

      if (texto) {
        return Response.json({
          consejo: texto,
          meteo,
          source: "ia",
          modelUsed: model,
          maxOutputTokensUsed: maxOutputTokens,
          finishReason: candidate?.finishReason || null
        });
      }

      errores.push(`${model}: respuesta vacía`);
    } catch (err) {
      clearTimeout(timeoutId);
      errores.push(
        `${model}: ${err.name === "AbortError" ? "timeout" : err.message}`
      );
    }
  }

  return Response.json({
    consejo: "",
    meteo,
    source: "fallback",
    fallbackReason: "models_unavailable",
    mensajeError:
      "En este momento nuestro asistente no puede mostrarte las rutas porque hay demasiadas peticiones o el servicio no responde. Inténtalo de nuevo en unos instantes.",
    debug: errores
  });
}
