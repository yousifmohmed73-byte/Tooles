
const admin = require("firebase-admin");
const QRCode = require("qrcode");

const ADMIN_UID = "fttLm2oUiSQWBZbBMh5I3oMJXBQ2";
const ALLOWED_TOOLS = ["discount", "units", "qr", "cv"];

function initializeFirebaseAdmin() {
  if (admin.apps.length) return;

  const serviceAccount = JSON.parse(
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON
  );

  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
  });
}

function cleanText(value, max = 3000) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function convertTemperature(value, from, to) {
  let celsius;

  if (from === "c") celsius = value;
  else if (from === "f") celsius = (value - 32) * 5 / 9;
  else if (from === "k") celsius = value - 273.15;
  else throw new Error("INVALID_UNIT");

  if (celsius < -273.15) {
    throw new Error("BELOW_ABSOLUTE_ZERO");
  }

  if (to === "c") return celsius;
  if (to === "f") return celsius * 9 / 5 + 32;
  if (to === "k") return celsius + 273.15;

  throw new Error("INVALID_UNIT");
}

const UNIT_FACTORS = {
  length: {
    m: 1, km: 1000, cm: 0.01, mm: 0.001,
    mile: 1609.344, ft: 0.3048, inch: 0.0254
  },
  weight: {
    kg: 1, g: 0.001, mg: 0.000001, ton: 1000,
    lb: 0.45359237, oz: 0.028349523125
  },
  area: {
    sqm: 1, sqkm: 1000000, sqft: 0.09290304,
    acre: 4046.8564224, hectare: 10000
  },
  volume: {
    l: 1, ml: 0.001, m3: 1000,
    gallon: 3.785411784, cup: 0.2365882365
  }
};

async function executeTool(tool, input) {
  if (tool === "qr") {
    const value = cleanText(input.text, 2000);
    const size = Number(input.size);

    if (!value) throw new Error("INVALID_QR_TEXT");

    if (![200, 300, 500, 800].includes(size)) {
      throw new Error("INVALID_QR_SIZE");
    }

    const dataUrl = await QRCode.toDataURL(value, {
      width: size,
      margin: 2,
      errorCorrectionLevel: "M",
      color: {
        dark: "#000000",
        light: "#FFFFFF"
      }
    });

    return { dataUrl, size };
  }

  if (tool === "discount") {
    const price = Number(input.price);
    const discount = Number(input.discount);

    if (
      !Number.isFinite(price) ||
      !Number.isFinite(discount) ||
      price < 0 ||
      discount < 0 ||
      discount > 100
    ) {
      throw new Error("INVALID_INPUT");
    }

    const saving = price * discount / 100;

    return {
      original: price,
      discountAmount: saving,
      discountPercent: discount,
      finalPrice: price - saving
    };
  }

  if (tool === "units") {
    const value = Number(input.value);
    const category = input.category;
    const from = input.from;
    const to = input.to;

    if (!Number.isFinite(value)) {
      throw new Error("INVALID_INPUT");
    }

    let result;

    if (category === "temperature") {
      result = convertTemperature(value, from, to);
    } else {
      const units = UNIT_FACTORS[category];

      if (
        !units ||
        !Object.prototype.hasOwnProperty.call(units, from) ||
        !Object.prototype.hasOwnProperty.call(units, to)
      ) {
        throw new Error("INVALID_UNIT");
      }

      result = value * units[from] / units[to];
    }

    if (!Number.isFinite(result)) {
      throw new Error("INVALID_INPUT");
    }

    return { value: result, category, from, to };
  }

  if (tool === "cv") {
    const cv = {
      name: cleanText(input.name, 120),
      job: cleanText(input.job, 160),
      email: cleanText(input.email, 180),
      phone: cleanText(input.phone, 60),
      city: cleanText(input.city, 120),
      education: cleanText(input.education, 1500),
      summary: cleanText(input.summary, 3000),
      experience: cleanText(input.experience, 4000),
      skills: cleanText(input.skills, 2000),
      languages: cleanText(input.languages, 1500)
    };

    if (!cv.name) {
      throw new Error("CV_NAME_REQUIRED");
    }

    return cv;
  }

  throw new Error("TOOL_NOT_ALLOWED");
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
    const body = req.body || {};
    const tool = body.tool;
    const input = body.input || {};

    if (!ALLOWED_TOOLS.includes(tool)) {
      return res.status(400).json({
        error: "هذه الأداة غير مدعومة حاليًا."
      });
    }

    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input)
    ) {
      return res.status(400).json({
        error: "بيانات الطلب غير صحيحة."
      });
    }

    const output = await executeTool(tool, input);
    const db = admin.firestore();
    const isAdmin = decoded.uid === ADMIN_UID;

    if (!isAdmin) {
      const userRef = db.collection("users").doc(decoded.uid);
      const toolRef = db.collection("tools").doc(tool);

      await db.runTransaction(async transaction => {
        const userSnapshot = await transaction.get(userRef);
        const toolSnapshot = await transaction.get(toolRef);

        if (!userSnapshot.exists) {
          throw new Error("USER_NOT_FOUND");
        }

        if (!toolSnapshot.exists) {
          throw new Error("TOOL_NOT_FOUND");
        }

        const user = userSnapshot.data();
        const toolData = toolSnapshot.data();

        if (user.blocked === true) {
          throw new Error("ACCOUNT_BLOCKED");
        }

        if (toolData.enabled !== true) {
          throw new Error("TOOL_DISABLED");
        }

        if (toolData.isPaid === true) {
          const expiryValue = user.subscriptionExpiresAt;
          let expiry = null;

          if (expiryValue !== undefined && expiryValue !== null) {
            expiry = typeof expiryValue.toDate === "function"
              ? expiryValue.toDate()
              : new Date(expiryValue);

            if (Number.isNaN(expiry.getTime())) {
              throw new Error("SUBSCRIPTION_REQUIRED");
            }
          }

          const active =
            user.subscriptionStatus === "active" &&
            (!expiry || expiry.getTime() > Date.now());

          if (!active) {
            throw new Error("SUBSCRIPTION_REQUIRED");
          }

          const credits = Number(user.credits || 0);

          if (!Number.isSafeInteger(credits) || credits <= 0) {
            throw new Error("NO_CREDITS");
          }

          transaction.update(userRef, {
            credits: credits - 1,
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
          });
        } else {
          const usage =
            user.toolUsage &&
            typeof user.toolUsage === "object" &&
            !Array.isArray(user.toolUsage)
              ? user.toolUsage
              : {};

          const used = Number(usage[tool] || 0);

          const configuredLimit =
            toolData.freeUsageLimit !== undefined
              ? Number(toolData.freeUsageLimit)
              : Number(user.freeUsageLimit ?? 5);

          const limit =
            Number.isSafeInteger(configuredLimit) &&
            configuredLimit >= 0
              ? configuredLimit
              : 5;

          if (!Number.isSafeInteger(used) || used < 0) {
            throw new Error("INVALID_USAGE");
          }

          if (used >= limit) {
            throw new Error("FREE_LIMIT_REACHED");
          }

          transaction.update(userRef, {
            toolUsage: {
              ...usage,
              [tool]: used + 1
            },
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
          });
        }
      });
    }

    return res.status(200).json({
      success: true,
      tool,
      output
    });

  } catch (error) {
    console.error("Tool execution error:", error.message);

    const errors = {
      USER_NOT_FOUND: [403, "حساب المستخدم غير موجود."],
      TOOL_NOT_FOUND: [403, "الأداة غير مسجلة في النظام."],
      ACCOUNT_BLOCKED: [403, "تم إيقاف حسابك."],
      TOOL_DISABLED: [403, "الأداة متوقفة من الإدارة."],
      SUBSCRIPTION_REQUIRED: [403, "تحتاج إلى اشتراك نشط."],
      NO_CREDITS: [403, "رصيدك غير كافٍ."],
      FREE_LIMIT_REACHED: [403, "وصلت إلى الحد المجاني لهذه الأداة."],
      INVALID_USAGE: [400, "بيانات الاستخدام غير صالحة."],
      INVALID_INPUT: [400, "أدخل بيانات صحيحة."],
      INVALID_UNIT: [400, "وحدات التحويل غير صحيحة."],
      BELOW_ABSOLUTE_ZERO: [400, "لا يمكن النزول عن الصفر المطلق."],
      INVALID_QR_TEXT: [400, "اكتب نصًا صحيحًا لا يتجاوز 2000 حرف."],
      INVALID_QR_SIZE: [400, "حجم رمز QR غير صحيح."],
      CV_NAME_REQUIRED: [400, "اكتب الاسم بالكامل لإنشاء السيرة الذاتية."]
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
      error: "حدث خطأ في الخادم. حاول مرة أخرى."
    });
  }
};
