
const admin = require("firebase-admin");

const {
  authorizeTool,
  reserveTool,
  commitToolReservation,
  refundToolReservation,
  ADMIN_UID
} = require("../lib/tool-access-core");

const IMAGEKIT_ACCOUNT = "et52lcywl";
const MAX_IMAGE_BYTES = 2.5 * 1024 * 1024;

function initializeFirebaseAdmin() {
  if (admin.apps.length) return;

  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error("FIREBASE_CONFIG_MISSING");

  admin.initializeApp({
    credential: admin.credential.cert(JSON.parse(raw))
  });
}

async function loadImage(imageUrl, uid) {
  let parsed;

  try {
    parsed = new URL(imageUrl);
  } catch {
    throw new Error("INVALID_IMAGE_URL");
  }

  const prefix = `/${IMAGEKIT_ACCOUNT}/tool-temp/${uid}/`;

  if (
    parsed.protocol !== "https:" ||
    parsed.hostname !== "ik.imagekit.io" ||
    parsed.port ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    !parsed.pathname.startsWith(prefix) ||
    parsed.pathname.toLowerCase().includes("%2f") ||
    parsed.pathname.toLowerCase().includes("%5c")
  ) {
    throw new Error("INVALID_IMAGE_URL");
  }

  const response = await fetch(parsed.toString(), {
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

  if (!total) throw new Error("INVALID_IMAGE");

  const buffer = Buffer.concat(chunks);

  return `data:${mime};base64,${buffer.toString("base64")}`;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({
      error: "طريقة الطلب غير مسموحة."
    });
  }

  let uid = null;
  let reservationId = null;
  let pending = false;

  try {
    initializeFirebaseAdmin();

    if (!process.env.OPENAI_API_KEY) {
      throw new Error("OPENAI_CONFIG_MISSING");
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
    uid = decoded.uid;

    const imageUrl = req.body?.image;

    if (typeof imageUrl !== "string" || !imageUrl) {
      throw new Error("INVALID_IMAGE_URL");
    }

    if (uid !== ADMIN_UID) {
      await authorizeTool({
        admin,
        uid,
        toolId: "ocr",
        consume: false
      });
    }

    const imageData = await loadImage(imageUrl, uid);

    const reservation = await reserveTool({
      admin,
      uid,
      toolId: "ocr"
    });

    reservationId = reservation.reservationId;
    pending = Boolean(reservationId);

    const response = await fetch(
      "https://api.openai.com/v1/responses",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${process.env.OPENAI_API_KEY}`
        },
        body: JSON.stringify({
          model: process.env.OPENAI_MODEL || "gpt-5.5",
          instructions:
            "استخرج كل النصوص الظاهرة في الصورة كما هي دون تلخيص أو إعادة صياغة. حافظ على ترتيب الأسطر قدر الإمكان. استخرج النص العربي والإنجليزي والأرقام والعلامات. لا تخمّن الكلمات غير الواضحة؛ ضع [غير واضح] مكانها. أعد النص المستخرج فقط دون مقدمات أو تعليقات.",
          input: [{
            role: "user",
            content: [
              {
                type: "input_text",
                text: "استخرج النص الموجود في هذه الصورة بدقة."
              },
              {
                type: "input_image",
                image_url: imageData,
                detail: "high"
              }
            ]
          }],
          max_output_tokens: 4000
        }),
        signal: AbortSignal.timeout(90000)
      }
    );

    const result = await response.json();

    if (!response.ok) {
      console.error("OCR provider error:", result);
      throw new Error("OCR_PROVIDER_FAILED");
    }

    const output = (result.output || [])
      .flatMap(item => item.content || [])
      .filter(item => item.type === "output_text")
      .map(item => item.text)
      .join("\n").trim();

    if (!output) {
      throw new Error("EMPTY_OCR_RESULT");
    }

    await commitToolReservation({
      admin,
      uid,
      reservationId
    });

    pending = false;

    return res.status(200).json({
      success: true,
      output,
      usage: reservation.type || "admin"
    });

  } catch (error) {
    console.error("OCR API error:", error.message);

    if (pending && reservationId && uid) {
      try {
        await refundToolReservation({
          admin,
          uid,
          reservationId
        });
        pending = false;
      } catch (refundError) {
        console.error("OCR refund error:", refundError.message);
      }
    }

    const errors = {
      FIREBASE_CONFIG_MISSING: [500, "إعدادات الخادم غير مكتملة."],
      OPENAI_CONFIG_MISSING: [500, "خدمة استخراج النصوص غير مجهزة."],
      USER_NOT_FOUND: [403, "حسابك غير موجود."],
      TOOL_NOT_FOUND: [403, "الأداة غير مسجلة."],
      ACCOUNT_BLOCKED: [403, "حسابك موقوف."],
      SITE_CLOSED: [403, "الموقع متوقف مؤقتًا."],
      TOOL_DISABLED: [403, "الأداة متوقفة من الإدارة."],
      SUBSCRIPTION_REQUIRED: [403, "تحتاج إلى اشتراك نشط."],
      NO_CREDITS: [403, "رصيدك غير كافٍ."],
      FREE_LIMIT_REACHED: [403, "وصلت إلى الحد المجاني."],
      INVALID_IMAGE_URL: [400, "رابط الصورة غير صالح."],
      IMAGE_DOWNLOAD_FAILED: [400, "تعذر تحميل الصورة."],
      INVALID_IMAGE_TYPE: [400, "صيغة الصورة غير مدعومة."],
      INVALID_IMAGE: [400, "الصورة فارغة أو غير صالحة."],
      IMAGE_TOO_LARGE: [400, "حجم الصورة أكبر من 2.5 ميجابايت."],
      OCR_PROVIDER_FAILED: [502, "فشل استخراج النص. حاول مرة أخرى."],
      EMPTY_OCR_RESULT: [502, "لم يتم العثور على نص واضح في الصورة."],
      RESERVATION_NOT_FOUND: [500, "تعذر العثور على عملية الاستخدام."],
      RESERVATION_ACCESS_DENIED: [403, "عملية الاستخدام غير مصرح بها."],
      RESERVATION_ALREADY_PROCESSED: [409, "تمت معالجة الاستخدام بالفعل."]
    };

    const known = errors[error.message];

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
        error: "استغرق استخراج النص وقتًا طويلًا."
      });
    }

    return res.status(500).json({
      error: "حدث خطأ أثناء استخراج النص."
    });
  }
};
