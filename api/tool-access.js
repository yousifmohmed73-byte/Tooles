const admin = require("firebase-admin");

const ADMIN_UID = "fttLm2oUiSQWBZbBMh5I3oMJXBQ2";

function initializeFirebaseAdmin() {
  if (admin.apps.length) return;

  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error("FIREBASE_CONFIG_MISSING");

  admin.initializeApp({
    credential: admin.credential.cert(JSON.parse(raw))
  });
}

function getExpiryDate(value) {
  if (!value) return null;

  if (typeof value.toDate === "function") {
    return value.toDate();
  }

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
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

    if (
      typeof toolId !== "string" ||
      !/^[a-zA-Z0-9_-]{1,100}$/.test(toolId)
    ) {
      return res.status(400).json({
        error: "معرّف الأداة غير صحيح."
      });
    }

    const db = admin.firestore();

    if (decoded.uid === ADMIN_UID) {
      return res.status(200).json({
        success: true,
        usage: "admin"
      });
    }

    const userRef = db.collection("users").doc(decoded.uid);
    const toolRef = db.collection("tools").doc(toolId);

    const result = await db.runTransaction(async transaction => {
      const userSnapshot = await transaction.get(userRef);
      const toolSnapshot = await transaction.get(toolRef);

      if (!userSnapshot.exists) throw new Error("USER_NOT_FOUND");
      if (!toolSnapshot.exists) throw new Error("TOOL_NOT_FOUND");

      const user = userSnapshot.data();
      const tool = toolSnapshot.data();

      if (user.blocked === true) {
        throw new Error("ACCOUNT_BLOCKED");
      }

      if (tool.enabled !== true) {
        throw new Error("TOOL_DISABLED");
      }

      if (tool.isPaid === true) {
        const expiry = getExpiryDate(user.subscriptionExpiresAt);

        const active =
          user.subscriptionStatus === "active" &&
          (!expiry || expiry.getTime() > Date.now());

        if (!active) throw new Error("SUBSCRIPTION_REQUIRED");

        const credits = Number(user.credits || 0);

        if (!Number.isSafeInteger(credits) || credits <= 0) {
          throw new Error("NO_CREDITS");
        }

        transaction.update(userRef, {
          credits: credits - 1,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });

        return { usage: "paid", remaining: credits - 1 };
      }

      const used = Number(user.freeUsage || 0);
      const configuredLimit = tool.freeUsageLimit !== undefined
        ? Number(tool.freeUsageLimit)
        : Number(user.freeUsageLimit ?? 5);

      const limit =
        Number.isSafeInteger(configuredLimit) && configuredLimit >= 0
          ? configuredLimit
          : 5;

      if (!Number.isSafeInteger(used) || used < 0) {
        throw new Error("INVALID_USAGE");
      }

      if (used >= limit) {
        throw new Error("FREE_LIMIT_REACHED");
      }

      transaction.update(userRef, {
        freeUsage: used + 1,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });

      return { usage: "free", remaining: limit - used - 1 };
    });

    return res.status(200).json({
      success: true,
      ...result
    });

  } catch (error) {
    const errors = {
      USER_NOT_FOUND: [403, "حسابك غير موجود. سجّل الدخول مرة أخرى."],
      TOOL_NOT_FOUND: [403, "الأداة غير مسجلة في النظام."],
      ACCOUNT_BLOCKED: [403, "تم إيقاف حسابك. تواصل مع الإدارة."],
      TOOL_DISABLED: [403, "الأداة متوقفة حاليًا من الإدارة."],
      SUBSCRIPTION_REQUIRED: [403, "هذه الأداة تحتاج إلى اشتراك نشط."],
      NO_CREDITS: [403, "رصيدك غير كافٍ لاستخدام هذه الأداة."],
      FREE_LIMIT_REACHED: [403, "وصلت إلى الحد المجاني المسموح به."],
      INVALID_USAGE: [400, "بيانات الاستخدام غير صالحة."],
      FIREBASE_CONFIG_MISSING: [500, "إعدادات الخادم غير مكتملة."]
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

    console.error("Tool access error:", error.message);

    return res.status(500).json({
      error: "تعذر التحقق من صلاحية الأداة. حاول مرة أخرى."
    });
  }
};
