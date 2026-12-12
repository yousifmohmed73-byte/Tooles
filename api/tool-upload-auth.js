
const admin = require("firebase-admin");
const ImageKit = require("imagekit");
const { authorizeTool } = require("../lib/tool-access-core");

const ALLOWED_UPLOAD_TOOLS = [
  "image-pdf",
  "compress-pdf",
  "resize-image",
  "image-convert",
  "ocr",
  "summarize",
  "homework"
];

function initializeFirebaseAdmin() {
  if (admin.apps.length) return;

  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error("FIREBASE_CONFIG_MISSING");

  admin.initializeApp({
    credential: admin.credential.cert(JSON.parse(raw))
  });
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "طريقة الطلب غير مسموحة."
    });
  }

  try {
    initializeFirebaseAdmin();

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
    const tool = req.body?.tool;

    if (!ALLOWED_UPLOAD_TOOLS.includes(tool)) {
      return res.status(400).json({
        error: "الأداة غير مسموح لها برفع الملفات."
      });
    }

    if (
      !process.env.IMAGEKIT_PRIVATE_KEY ||
      !process.env.IMAGEKIT_PUBLIC_KEY ||
      !process.env.IMAGEKIT_URL_ENDPOINT
    ) {
      throw new Error("IMAGEKIT_CONFIG_MISSING");
    }

    // فحص الحساب والأداة دون خصم رصيد أو استخدام.
    await authorizeTool({
      admin,
      uid: decoded.uid,
      toolId: tool,
      consume: false
    });

    const imagekit = new ImageKit({
      publicKey: process.env.IMAGEKIT_PUBLIC_KEY,
      privateKey: process.env.IMAGEKIT_PRIVATE_KEY,
      urlEndpoint: process.env.IMAGEKIT_URL_ENDPOINT
    });

    const authParams = imagekit.getAuthenticationParameters();

    return res.status(200).json({
      success: true,
      ...authParams,
      publicKey: process.env.IMAGEKIT_PUBLIC_KEY,
      folder: `/tool-temp/${decoded.uid}/`,
      tool
    });

  } catch (error) {
    console.error("Tool upload auth error:", error.message);

    const errors = {
      USER_NOT_FOUND: [403, "حسابك غير موجود."],
      TOOL_NOT_FOUND: [403, "الأداة غير مسجلة."],
      ACCOUNT_BLOCKED: [403, "حسابك موقوف."],
      TOOL_DISABLED: [403, "الأداة متوقفة من الإدارة."],
      SUBSCRIPTION_REQUIRED: [403, "تحتاج إلى اشتراك نشط."],
      NO_CREDITS: [403, "رصيدك غير كافٍ."],
      FREE_LIMIT_REACHED: [403, "وصلت إلى الحد المجاني لهذه الأداة."],
      INVALID_USAGE: [400, "بيانات الاستخدام غير صالحة."],
      INVALID_FREE_LIMIT: [400, "حد الاستخدام المجاني غير صالح."],
      INVALID_CREDITS: [400, "بيانات الرصيد غير صالحة."],
      INVALID_SUBSCRIPTION_EXPIRY: [403, "بيانات الاشتراك غير صالحة."],
      FIREBASE_CONFIG_MISSING: [500, "إعدادات الخادم غير مكتملة."],
      IMAGEKIT_CONFIG_MISSING: [500, "إعدادات رفع الصور غير مكتملة."]
    };

    const known = errors[error.message];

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

    return res.status(500).json({
      error: "تعذر تجهيز رفع الملف. حاول مرة أخرى."
    });
  }
};
