const admin = require("firebase-admin");
const { authorizeTool } = require("../lib/tool-access-core");

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash-lite";

function initializeFirebaseAdmin() {
  if (admin.apps.length) return;

  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

  if (!raw) {
    throw new Error("FIREBASE_CONFIG_MISSING");
  }

  admin.initializeApp({
    credential: admin.credential.cert(JSON.parse(raw))
  });
}

// قراءة رابط ImageKit من إعدادات Vercel بدل معرّف ثابت.
function getImageKitEndpoint() {
  const value = process.env.IMAGEKIT_URL_ENDPOINT;

  if (!value) {
    throw new Error("IMAGEKIT_CONFIG_MISSING");
  }

  let endpoint;

  try {
    endpoint = new URL(value);
  } catch {
    throw new Error("IMAGEKIT_CONFIG_INVALID");
  }

  if (
    endpoint.protocol !== "https:" ||
    endpoint.hostname !== "ik.imagekit.io" ||
    endpoint.port ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  ) {
    throw new Error("IMAGEKIT_CONFIG_INVALID");
  }

  endpoint.pathname = endpoint.pathname.replace(/\/+$/, "");

  if (!endpoint.pathname || endpoint.pathname === "/") {
    throw new Error("IMAGEKIT_CONFIG_INVALID");
  }

  return endpoint;
}

async function loadImage(imageUrl, uid) {
  let parsed;

  try {
    parsed = new URL(imageUrl);
  } catch {
    throw new Error("INVALID_IMAGE_URL");
  }

  const endpoint = getImageKitEndpoint();
  const expectedPrefix =
    endpoint.pathname + `/tool-temp/${uid}/`;

  if (
    parsed.protocol !== "https:" ||
    parsed.origin !== endpoint.origin ||
    parsed.hostname !== "ik.imagekit.io" ||
    parsed.port ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    !parsed.pathname.startsWith(expectedPrefix) ||
    parsed.pathname.toLowerCase().includes("%2f") ||
    parsed.pathname.toLowerCase().includes("%5c")
  ) {
    console.error("ImageKit OCR URL validation failed:", {
      expectedOrigin: endpoint.origin,
      actualOrigin: parsed.origin,
      expectedPrefix,
      actualPath: parsed.pathname
    });

    throw new Error("INVALID_IMAGE_URL");
  }

  const response = await fetch(parsed.toString(), {
    method: "GET",
    redirect: "error",
    signal: AbortSignal.timeout(15000)
  });

  if (!response.ok || !response.body) {
    throw new Error("IMAGE_DOWNLOAD_FAILED");
  }

  const mime = (
    response.headers.get("content-type") || ""
  ).split(";")[0].trim().toLowerCase();

  if (!["image/jpeg", "image/png", "image/webp"].includes(mime)) {
    throw new Error("INVALID_IMAGE_TYPE");
  }

  const declaredSize = Number(
    response.headers.get("content-length") || 0
  );

  if (declaredSize > MAX_IMAGE_BYTES) {
    throw new Error("IMAGE_TOO_LARGE");
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) break;

      total += value.byteLength;

      if (total > MAX_IMAGE_BYTES) {
        await reader.cancel();
        throw new Error("IMAGE_TOO_LARGE");
      }

      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }

  if (!total) {
    throw new Error("INVALID_IMAGE");
  }

  const buffer = Buffer.concat(chunks);

  return {
    mimeType: mime,
    data: buffer.toString("base64")
  };
}

async function extractTextWithGemini(image) {
  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey) {
    throw new Error("GEMINI_CONFIG_MISSING");
  }

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{
            text:
              "أنت أداة متخصصة في استخراج النصوص من الصور. " +
              "استخرج كل النصوص الظاهرة كما هي دون تلخيص أو إعادة صياغة. " +
              "حافظ على ترتيب الأسطر قدر الإمكان. " +
              "استخرج النص العربي والإنجليزي والأرقام والعلامات. " +
              "لا تخمّن الكلمات غير الواضحة؛ اكتب [غير واضح] مكانها. " +
              "أعد النص المستخرج فقط دون مقدمات أو تعليقات."
          }]
        },
        contents: [{
          role: "user",
          parts: [
            {
              text: "استخرج كل النص الموجود في الصورة بدقة."
            },
            {
              inlineData: {
                mimeType: image.mimeType,
                data: image.data
              }
            }
          ]
        }],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 4000
        }
      }),
      signal: AbortSignal.timeout(90000)
    }
  );

  const result = await response.json();

  if (!response.ok) {
    console.error("Gemini OCR error:", {
      status: response.status,
      message: result?.error?.message || "Unknown provider error",
      code: result?.error?.status || ""
    });

    if (response.status === 429) {
      throw new Error("GEMINI_RATE_LIMIT");
    }

    if (response.status === 401 || response.status === 403) {
      throw new Error("GEMINI_KEY_INVALID");
    }

    if (response.status === 404) {
      throw new Error("GEMINI_MODEL_UNAVAILABLE");
    }

    throw new Error("OCR_PROVIDER_FAILED");
  }

  const output = (
    result.candidates?.[0]?.content?.parts || []
  )
    .filter(part => typeof part.text === "string")
    .map(part => part.text)
    .join("\n")
    .trim();

  if (!output) {
    throw new Error("EMPTY_OCR_RESULT");
  }

  return output;
}

function getErrorResponse(error) {
  const errors = {
    FIREBASE_CONFIG_MISSING: [500, "إعدادات الخادم غير مكتملة."],
    IMAGEKIT_CONFIG_MISSING: [500, "رابط ImageKit غير موجود في إعدادات الخادم."],
    IMAGEKIT_CONFIG_INVALID: [500, "رابط ImageKit في إعدادات الخادم غير صحيح."],
    GEMINI_CONFIG_MISSING: [500, "مفتاح Gemini غير موجود في إعدادات الخادم."],
    GEMINI_KEY_INVALID: [502, "مفتاح Gemini غير صالح أو غير مفعل."],
    GEMINI_MODEL_UNAVAILABLE: [502, "نموذج Gemini المحدد غير متاح."],
    GEMINI_RATE_LIMIT: [429, "وصلت الخدمة إلى حد الاستخدام المجاني مؤقتًا. حاول لاحقًا."],
    USER_NOT_FOUND: [403, "حسابك غير موجود."],
    TOOL_NOT_FOUND: [403, "الأداة غير مسجلة."],
    ACCOUNT_BLOCKED: [403, "حسابك موقوف."],
    SITE_CLOSED: [403, "الموقع متوقف مؤقتًا."],
    TOOL_DISABLED: [403, "الأداة متوقفة من الإدارة."],
    INVALID_IMAGE_URL: [400, "رابط الصورة غير صالح."],
    IMAGE_DOWNLOAD_FAILED: [400, "تعذر تحميل الصورة."],
    INVALID_IMAGE_TYPE: [400, "صيغة الصورة غير مدعومة."],
    INVALID_IMAGE: [400, "الصورة فارغة أو غير صالحة."],
    IMAGE_TOO_LARGE: [400, "حجم الصورة أكبر من 5 ميجابايت."],
    OCR_PROVIDER_FAILED: [502, "فشل استخراج النص. حاول مرة أخرى."],
    EMPTY_OCR_RESULT: [502, "لم يتم العثور على نص واضح في الصورة."]
  };

  return errors[error.message] || null;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");

    return res.status(405).json({
      error: "طريقة الطلب غير مسموحة."
    });
  }

  try {
    initializeFirebaseAdmin();

    if (!process.env.GEMINI_API_KEY) {
      throw new Error("GEMINI_CONFIG_MISSING");
    }

    const authorization = req.headers.authorization || "";

    const token = authorization.startsWith("Bearer ")
      ? authorization.slice(7)
      : "";

    if (!token) {
      return res.status(401).json({
        error: "يجب تسجيل الدخول أولًا."
      });
    }

    const decoded = await admin.auth().verifyIdToken(token);
    const uid = decoded.uid;

    const imageUrl = req.body?.image;

    if (typeof imageUrl !== "string" || !imageUrl.trim()) {
      throw new Error("INVALID_IMAGE_URL");
    }

    // التحقق من صلاحية الحساب والأداة دون خصم أو حجز نقاط.
    await authorizeTool({
      admin,
      uid,
      toolId: "ocr"
    });

    const image = await loadImage(imageUrl, uid);
    const output = await extractTextWithGemini(image);

    return res.status(200).json({
      success: true,
      output,
      provider: "gemini"
    });

  } catch (error) {
    console.error("OCR API error:", error.message);

    const known = getErrorResponse(error);

    if (known) {
      return res.status(known[0]).json({
        error: known[1]
      });
    }

    if (
      error.code === "auth/id-token-expired" ||
      error.code === "auth/argument-error"
    ) {
      return res.status(401).json({
        error: "انتهت جلسة الدخول. سجّل الدخول مرة أخرى."
      });
    }

    if (
      error.name === "TimeoutError" ||
      error.name === "AbortError"
    ) {
      return res.status(504).json({
        error: "استغرق استخراج النص وقتًا طويلًا."
      });
    }

    return res.status(500).json({
      error: "حدث خطأ أثناء استخراج النص."
    });
  }
};
