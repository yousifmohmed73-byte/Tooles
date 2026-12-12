
const admin = require("firebase-admin");
const ImageKit = require("imagekit");
const crypto = require("crypto");

const { authorizeTool } = require("../lib/tool-access-core");

const ADMIN_UID = "fttLm2oUiSQWBZbBMh5I3oMJXBQ2";
const IMAGEKIT_ACCOUNT = "et52lcywl";
const MAX_IMAGE_BYTES = 2.5 * 1024 * 1024;

const ALLOWED_TOOLS = ["summarize", "homework"];

function initializeFirebaseAdmin() {
  if (admin.apps.length) return;

  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error("FIREBASE_CONFIG_MISSING");

  admin.initializeApp({
    credential: admin.credential.cert(JSON.parse(raw))
  });
}

function getImageBuffer(dataUrl) {
  if (typeof dataUrl !== "string") {
    throw new Error("INVALID_IMAGE");
  }

  if (dataUrl.length > 3600000) {
    throw new Error("IMAGE_TOO_LARGE");
  }

  const match = dataUrl.match(
    /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/
  );

  if (!match) {
    throw new Error("INVALID_IMAGE_TYPE");
  }

  const mime = match[1];
  const encoded = match[2];
  const buffer = Buffer.from(encoded, "base64");

  if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) {
    throw new Error("IMAGE_TOO_LARGE");
  }

  // التأكد من نوع الملف من محتواه وليس من الاسم فقط.
  let valid = false;
  let extension = "";

  if (mime === "image/jpeg") {
    valid =
      buffer.length >= 3 &&
      buffer[0] === 0xff &&
      buffer[1] === 0xd8 &&
      buffer[2] === 0xff;
    extension = "jpg";
  }

  if (mime === "image/png") {
    valid =
      buffer.length >= 8 &&
      buffer.subarray(0, 8).equals(
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
      );
    extension = "png";
  }

  if (mime === "image/webp") {
    valid =
      buffer.length >= 12 &&
      buffer.toString("ascii", 0, 4) === "RIFF" &&
      buffer.toString("ascii", 8, 12) === "WEBP";
    extension = "webp";
  }

  if (!valid) {
    throw new Error("INVALID_IMAGE");
  }

  return { buffer, mime, extension };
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

    if (!ALLOWED_TOOLS.includes(tool)) {
      return res.status(400).json({
        error: "الأداة غير مسموح لها برفع الصور."
      });
    }

    const { buffer, extension } = getImageBuffer(body.image);

    if (
      !process.env.IMAGEKIT_PRIVATE_KEY ||
      !process.env.IMAGEKIT_PUBLIC_KEY ||
      !process.env.IMAGEKIT_URL_ENDPOINT
    ) {
      throw new Error("IMAGEKIT_CONFIG_MISSING");
    }

    if (uid !== ADMIN_UID) {
      await authorizeTool({
        admin,
        uid,
        toolId: tool,
        consume: false
      });
    }

    const imagekit = new ImageKit({
      publicKey: process.env.IMAGEKIT_PUBLIC_KEY,
      privateKey: process.env.IMAGEKIT_PRIVATE_KEY,
      urlEndpoint: process.env.IMAGEKIT_URL_ENDPOINT
    });

    // المجلد يحدده الخادم اعتمادًا على UID الموثق فقط.
    const folder = `/tool-temp/${uid}`;
    const fileName = `upload-${crypto.randomUUID()}.${extension}`;

    const uploaded = await imagekit.upload({
      file: buffer.toString("base64"),
      fileName,
      folder,
      useUniqueFileName: true,
      responseFields: ["fileId", "name", "url", "filePath", "size"]
    });

    const expectedPrefix =
      `/${IMAGEKIT_ACCOUNT}/tool-temp/${uid}/`;

    let uploadedUrl;

    try {
      uploadedUrl = new URL(uploaded.url);
    } catch {
      throw new Error("UPLOAD_RESULT_INVALID");
    }

    if (
      uploadedUrl.protocol !== "https:" ||
      uploadedUrl.hostname !== "ik.imagekit.io" ||
      !uploadedUrl.pathname.startsWith(expectedPrefix)
    ) {
      throw new Error("UPLOAD_RESULT_INVALID");
    }

    return res.status(200).json({
      success: true,
      image: uploadedUrl.toString()
    });

  } catch (error) {
    console.error("Secure upload error:", error.message);

    const errors = {
      FIREBASE_CONFIG_MISSING: [500, "إعدادات الخادم غير مكتملة."],
      IMAGEKIT_CONFIG_MISSING: [500, "إعدادات رفع الصور غير مكتملة."],
      USER_NOT_FOUND: [403, "حسابك غير موجود."],
      TOOL_NOT_FOUND: [403, "الأداة غير مسجلة."],
      ACCOUNT_BLOCKED: [403, "حسابك موقوف."],
      SITE_CLOSED: [403, "الموقع متوقف مؤقتًا."],
      TOOL_DISABLED: [403, "الأداة متوقفة من الإدارة."],
      SUBSCRIPTION_REQUIRED: [403, "تحتاج إلى اشتراك نشط."],
      NO_CREDITS: [403, "رصيدك غير كافٍ."],
      FREE_LIMIT_REACHED: [403, "وصلت إلى الحد المجاني لهذه الأداة."],
      INVALID_IMAGE: [400, "الصورة غير صالحة أو محتواها لا يطابق صيغتها."],
      INVALID_IMAGE_TYPE: [400, "استخدم صورة JPG أو PNG أو WebP فقط."],
      IMAGE_TOO_LARGE: [400, "حجم الصورة أكبر من 2.5 ميجابايت."],
      UPLOAD_RESULT_INVALID: [502, "تعذر التحقق من الصورة بعد رفعها."]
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
      error: "تعذر رفع الصورة. حاول مرة أخرى."
    });
  }
};
