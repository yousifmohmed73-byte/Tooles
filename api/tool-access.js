
const admin = require("firebase-admin");
const { authorizeTool } = require("../lib/tool-access-core");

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

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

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
    const toolId = req.body?.tool;

    const result = await authorizeTool({
      admin,
      uid: decoded.uid,
      toolId
    });

    return res.status(200).json({
      success: true,
      allowed: true,
      usage: "unlimited",
      charged: false,
      remaining: null
    });

  } catch (error) {
    console.error("Tool access error:", error.message);

    const errors = {
      FIREBASE_CONFIG_MISSING: [500, "إعدادات الخادم غير مكتملة."],
      INVALID_TOOL_ID: [400, "معرّف الأداة غير صحيح."],
      INVALID_USER: [401, "بيانات المستخدم غير صحيحة."],
      USER_NOT_FOUND: [403, "حساب المستخدم غير موجود."],
      TOOL_NOT_FOUND: [403, "الأداة غير مسجلة في النظام."],
      ACCOUNT_BLOCKED: [403, "تم إيقاف حسابك."],
      SITE_CLOSED: [503, "الموقع مغلق حاليًا."],
      TOOL_DISABLED: [403, "الأداة متوقفة من الإدارة."]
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
        error: "انتهت جلسة الدخول. سجل الدخول مرة أخرى."
      });
    }

    return res.status(500).json({
      error: "تعذر التحقق من صلاحية الأداة."
    });
  }
};
