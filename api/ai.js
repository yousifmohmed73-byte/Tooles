const admin = require("firebase-admin");
const { authorizeTool } = require("../lib/tool-access-core");

const IMAGEKIT_HOST = "ik.imagekit.io";
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash-lite";

function initializeFirebaseAdmin() {
  if (admin.apps.length) return;

  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error("FIREBASE_CONFIG_MISSING");

  admin.initializeApp({
    credential: admin.credential.cert(JSON.parse(raw))
  });
}

// استخدام رابط ImageKit الموجود في إعدادات Vercel بدل معرّف ثابت.
function getImageKitEndpoint() {
  const value = process.env.IMAGEKIT_URL_ENDPOINT;
  if (!value) throw new Error("IMAGEKIT_CONFIG_MISSING");

  let endpoint;

  try {
    endpoint = new URL(value);
  } catch {
    throw new Error("IMAGEKIT_CONFIG_INVALID");
  }

  if (
    endpoint.protocol !== "https:" ||
    endpoint.hostname !== IMAGEKIT_HOST ||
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

const TOOL_INSTRUCTIONS = {
  summarize:
    "لخص النص باللغة العربية مع الحفاظ على أهم المعلومات. لا تضف معلومات غير موجودة في النص.",

  writer:
    "اكتب محتوى احترافيًا باللغة العربية بناءً على طلب المستخدم. اجعل النص واضحًا ومنظمًا ومناسبًا للغرض المطلوب.",

  proofread:
    "صحح الأخطاء الإملائية والنحوية في النص مع الحفاظ على المعنى. لا تضف أفكارًا جديدة.",

  homework:
    "أنت مساعد تعليمي متخصص في حل الواجبات. حل الأسئلة باللغة العربية واشرح الخطوات والقوانين المستخدمة ثم اكتب الإجابة النهائية. حافظ على ترتيب الأسئلة ولا تخمّن إذا كانت المعطيات ناقصة."
};

function makeInstructions(tool, options, hasImage) {
  let instructions = TOOL_INSTRUCTIONS[tool];

  if (hasImage && tool === "summarize") {
    instructions =
      "اقرأ النص الموجود داخل الصورة بدقة ثم لخصه باللغة العربية. حافظ على المعلومات والأرقام المهمة. إذا كانت الصورة غير واضحة وضح ذلك.";
  }

  if (hasImage && tool === "homework") {
    instructions =
      "اقرأ أسئلة الواجب الموجودة داخل الصورة وحلها باللغة العربية. اشرح الخطوات والقوانين ثم اكتب الإجابات النهائية. لا تخمّن الأجزاء غير الواضحة.";
  }

  if (!options || typeof options !== "object" || Array.isArray(options)) {
    return instructions;
  }

  const choices = {
    length: {
      short: "اجعل النتيجة قصيرة جدًا.",
      medium: "اجعل النتيجة متوسطة الطول.",
      long: "اجعل النتيجة تفصيلية."
    },
    style: {
      simple: "استخدم أسلوبًا سهلًا وبسيطًا.",
      points: "نظم النتيجة في نقاط مرتبة.",
      formal: "استخدم أسلوبًا رسميًا."
    },
    type: {
      post: "اكتب منشورًا مناسبًا لمواقع التواصل.",
      ad: "اكتب إعلانًا تسويقيًا جذابًا.",
      email: "اكتب رسالة بريد إلكتروني.",
      article: "اكتب مقالًا منظمًا.",
      story: "اكتب قصة قصيرة.",
      description: "اكتب وصفًا احترافيًا للمنتج."
    },
    tone: {
      professional: "استخدم أسلوبًا احترافيًا.",
      friendly: "استخدم أسلوبًا ودودًا وبسيطًا.",
      marketing: "استخدم أسلوبًا تسويقيًا جذابًا.",
      formal: "استخدم أسلوبًا رسميًا.",
      creative: "استخدم أسلوبًا إبداعيًا."
    },
    mode: {
      spelling: "ركز على تصحيح الأخطاء الإملائية.",
      grammar: "ركز على القواعد وتحسين الصياغة.",
      professional: "أعد صياغة النص بصورة احترافية.",
      simple: "بسّط النص واجعله سهل الفهم."
    }
  };

  for (const [key, values] of Object.entries(choices)) {
    const selected = options[key];

    if (typeof selected === "string" && values[selected]) {
      instructions += "\n" + values[selected];
    }
  }

  return instructions;
}

async function loadImageKitImage(imageUrl, uid) {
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
    parsed.hostname !== IMAGEKIT_HOST ||
    parsed.port ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    !parsed.pathname.startsWith(expectedPrefix) ||
    parsed.pathname.toLowerCase().includes("%2f") ||
    parsed.pathname.toLowerCase().includes("%5c")
  ) {
    console.error("ImageKit AI URL validation failed:", {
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

  const contentType = (
    response.headers.get("content-type") || ""
  ).split(";")[0].trim().toLowerCase();

  if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) {
    throw new Error("INVALID_IMAGE_TYPE");
  }

  const declaredSize = Number(response.headers.get("content-length") || 0);

  if (declaredSize > MAX_IMAGE_BYTES) {
    throw new Error("IMAGE_TOO_LARGE");
  }

  const reader = response.body.getReader();
  const chunks = [];
  let totalSize = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      totalSize += value.byteLength;

      if (totalSize > MAX_IMAGE_BYTES) {
        await reader.cancel();
        throw new Error("IMAGE_TOO_LARGE");
      }

      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }

  if (!totalSize) throw new Error("INVALID_IMAGE");

  return {
    mimeType: contentType,
    data: Buffer.concat(chunks).toString("base64")
  };
}

async function prepareImage(image, uid) {
  if (!image) return null;

  if (image.startsWith("https://")) {
    return loadImageKitImage(image, uid);
  }

  if (image.length > 3500000) {
    throw new Error("IMAGE_TOO_LARGE");
  }

  const match = image.match(
    /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/
  );

  if (!match) throw new Error("INVALID_IMAGE_TYPE");

  const buffer = Buffer.from(match[2], "base64");

  if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) {
    throw new Error("IMAGE_TOO_LARGE");
  }

  return {
    mimeType: match[1],
    data: buffer.toString("base64")
  };
}

async function callGemini({ instructions, prompt, image }) {
  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey) throw new Error("GEMINI_CONFIG_MISSING");

  const parts = [{ text: prompt }];

  if (image) {
    parts.push({
      inlineData: {
        mimeType: image.mimeType,
        data: image.data
      }
    });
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
          parts: [{ text: instructions }]
        },
        contents: [{
          role: "user",
          parts
        }],
        generationConfig: {
          temperature: 0.5,
          maxOutputTokens: 3500
        }
      }),
      signal: AbortSignal.timeout(90000)
    }
  );

  const result = await response.json();

  if (!response.ok) {
    console.error("Gemini API error:", {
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

    throw new Error("AI_REQUEST_FAILED");
  }

  const output = (result.candidates?.[0]?.content?.parts || [])
    .filter(part => typeof part.text === "string")
    .map(part => part.text)
    .join("\n")
    .trim();

  if (!output) {
    throw new Error("EMPTY_AI_RESULT");
  }

  return output;
}

function getErrorResponse(error) {
  const errors = {
    FIREBASE_CONFIG_MISSING: [500, "إعدادات الخادم غير مكتملة."],
    IMAGEKIT_CONFIG_MISSING: [500, "إعدادات ImageKit غير موجودة في الخادم."],
    IMAGEKIT_CONFIG_INVALID: [500, "رابط ImageKit في إعدادات الخادم غير صحيح."],
    GEMINI_CONFIG_MISSING: [500, "مفتاح خدمة الذكاء الاصطناعي غير موجود في إعدادات الخادم."],
    GEMINI_KEY_INVALID: [502, "مفتاح Gemini غير صالح أو غير مفعل."],
    GEMINI_MODEL_UNAVAILABLE: [502, "نموذج Gemini المحدد غير متاح لهذا المفتاح."],
    GEMINI_RATE_LIMIT: [429, "وصلت الخدمة إلى حد الاستخدام المجاني مؤقتًا. حاول لاحقًا."],
    USER_NOT_FOUND: [403, "حسابك غير موجود. سجّل الدخول مرة أخرى."],
    TOOL_NOT_FOUND: [403, "الأداة غير مسجلة في النظام."],
    ACCOUNT_BLOCKED: [403, "تم إيقاف هذا الحساب. تواصل مع الدعم."],
    SITE_CLOSED: [403, "الموقع متوقف مؤقتًا. حاول لاحقًا."],
    TOOL_DISABLED: [403, "هذه الأداة متوقفة حاليًا من الإدارة."],
    INVALID_IMAGE_URL: [400, "رابط الصورة غير صالح."],
    IMAGE_DOWNLOAD_FAILED: [400, "تعذر تحميل الصورة من مساحة الرفع."],
    INVALID_IMAGE_TYPE: [400, "صيغة الصورة غير مدعومة. استخدم JPG أو PNG أو WebP."],
    INVALID_IMAGE: [400, "ملف الصورة فارغ أو غير صالح."],
    IMAGE_TOO_LARGE: [400, "حجم الصورة أكبر من 5 ميجابايت."],
    AI_REQUEST_FAILED: [502, "تعذر تنفيذ الطلب من خدمة الذكاء الاصطناعي. حاول لاحقًا."],
    EMPTY_AI_RESULT: [502, "لم تصل نتيجة من الخدمة. حاول مرة أخرى."]
  };

  return errors[error.message] || null;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "طريقة الطلب غير مسموحة." });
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
    const body = req.body || {};
    const tool = body.tool;

    const input = typeof body.input === "string"
      ? body.input.trim()
      : "";

    const image = typeof body.image === "string"
      ? body.image.trim()
      : "";

    const options = body.options || {};

    if (!Object.prototype.hasOwnProperty.call(TOOL_INSTRUCTIONS, tool)) {
      return res.status(400).json({
        error: "الأداة المطلوبة غير معروفة."
      });
    }

    if (
      (tool === "summarize" || tool === "homework") &&
      !input &&
      !image
    ) {
      return res.status(400).json({
        error: "اكتب النص أو ارفع صورة أولًا."
      });
    }

    if (
      tool !== "summarize" &&
      tool !== "homework" &&
      !input
    ) {
      return res.status(400).json({
        error: "اكتب النص المطلوب أولًا."
      });
    }

    if (input.length > 12000) {
      return res.status(400).json({
        error: "النص أطول من الحد المسموح."
      });
    }

    if (image && tool !== "summarize" && tool !== "homework") {
      return res.status(400).json({
        error: "رفع الصور غير متاح لهذه الأداة."
      });
    }

    // التحقق من الحساب والأداة دون خصم نقاط أو رصيد.
    await authorizeTool({
      admin,
      uid,
      toolId: tool
    });

    const preparedImage = image
      ? await prepareImage(image, uid)
      : null;

    let prompt = input;

    if (preparedImage && tool === "homework") {
      prompt = input
        ? "حل أسئلة الواجب الموجودة في الصورة مع شرح الخطوات. ملاحظات الطالب: " + input
        : "اقرأ أسئلة الواجب الموجودة في الصورة وحلها كلها مع شرح الخطوات باللغة العربية.";
    }

    if (preparedImage && tool === "summarize") {
      prompt = input
        ? "لخص النص الموجود في الصورة. ملاحظات المستخدم: " + input
        : "اقرأ النص الموجود في الصورة ولخصه باللغة العربية.";
    }

    const output = await callGemini({
      instructions: makeInstructions(tool, options, Boolean(preparedImage)),
      prompt,
      image: preparedImage
    });

    return res.status(200).json({
      success: true,
      output,
      provider: "gemini"
    });

  } catch (error) {
    console.error("AI API error:", error.message);

    const known = getErrorResponse(error);

    if (known) {
      return res.status(known[0]).json({ error: known[1] });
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
        error: "استغرق تنفيذ الطلب وقتًا طويلًا. حاول مرة أخرى."
      });
    }

    return res.status(500).json({
      error: "حدث خطأ في الخادم. حاول مرة أخرى."
    });
  }
};
