
const admin = require("firebase-admin");
const ImageKit = require("imagekit");
const crypto = require("crypto");

const { authorizeTool } = require("../lib/tool-access-core");

const MAX_IMAGE_BYTES = 2.5 * 1024 * 1024;
const ALLOWED_TOOLS = ["summarize", "homework", "ocr"];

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

  if (
    !buffer.length ||
    buffer.length > MAX_IMAGE_BYTES ||
    buffer.toString("base64") !== encoded
  ) {
    throw new Error("IMAGE_TOO_LARGE");
  }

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

  return { buffer, extension };
}

function validateUploadedUrl(uploaded, endpoint, folder) {
  if (
    !uploaded ||
    typeof uploaded.url !== "string" ||
    !uploaded.fileId
  ) {
    throw new Error("IMAGE_UPLOAD_FAILED");
  }

  let uploadedUrl;
  let endpointUrl;

  try {
    uploadedUrl = new URL(uploaded.url);
    endpointUrl = new URL(endpoint);
  } catch {
    throw new Error("UPLOAD_RESULT_INVALID");
  }

  const endpointPath = endpointUrl.pathname.replace(/\/+$/, "");
  const expectedPrefix = endpointPath + folder + "/";

  const validUrl =
    endpointUrl.protocol === "https:" &&
    uploadedUrl.protocol === "https:" &&
    uploadedUrl.origin === endpointUrl.origin &&
    !uploadedUrl.port &&
    !uploadedUrl.username &&
    !uploadedUrl.password &&
    !uploadedUrl.search &&
    !uploadedUrl.hash &&
    uploadedUrl.pathname.startsWith(expectedPrefix) &&
    !uploadedUrl.pathname.toLowerCase().includes("%2f") &&
    !uploadedUrl.pathname.toLowerCase().includes("%5c");

  if (!validUrl) {
    console.error("ImageKit URL validation failed:", {
      sameOrigin: uploadedUrl.origin === endpointUrl.origin,
      endpointPath,
      returnedPath: uploadedUrl.pathname,
      expectedPrefix
    });

    throw new Error("UPLOAD_RESULT_INVALID");
  }

  // لا نعتمد على filePath لأنه حقل إضافي قد تختلف طريقة
  // إرجاعه بين إصدارات SDK. الرابط نفسه تم التحقق منه أعلاه.

  return uploadedUrl;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");

    return res.status(405).json({
      error: "طريقة الطلب غير مسموحة."
    });
  }

  let imagekit = null;
  let uploadedFileId = null;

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

    const endpoint = process.env.IMAGEKIT_URL_ENDPOINT;

    if (
      !process.env.IMAGEKIT_PRIVATE_KEY ||
      !process.env.IMAGEKIT_PUBLIC_KEY ||
      !endpoint
    ) {
      throw new Error("IMAGEKIT_CONFIG_MISSING");
    }

    await authorizeTool({
      admin,
      uid,
      toolId: tool
    });

    imagekit = new ImageKit({
      publicKey: process.env.IMAGEKIT_PUBLIC_KEY,
      privateKey: process.env.IMAGEKIT_PRIVATE_KEY,
      urlEndpoint: endpoint
    });

    const folder = `/tool-temp/${uid}`;
    const fileName = `upload-${crypto.randomUUID()}.${extension}`;

    const uploaded = await imagekit.upload({
      file: buffer.toString("base64"),
      fileName,
      folder,
      useUniqueFileName: false,
      responseFields: ["fileId", "name", "url", "filePath", "size"]
    });

    uploadedFileId = uploaded?.fileId || null;

    const uploadedUrl = validateUploadedUrl(
      uploaded,
      endpoint,
      folder
    );

    return res.status(200).json({
      success: true,
      image: uploadedUrl.toString()
    });

  } catch (error) {
    console.error("Secure upload error:", error.message);

    if (
      uploadedFileId &&
      imagekit &&
      error.message === "UPLOAD_RESULT_INVALID"
    ) {
      try {
        await imagekit.deleteFile(uploadedFileId);
      } catch (cleanupError) {
        console.error("Invalid upload cleanup failed.");
      }
    }

    const errors = {
      FIREBASE_CONFIG_MISSING: [500, "إعدادات الخادم غير مكتملة."],
      IMAGEKIT_CONFIG_MISSING: [500, "إعدادات رفع الصور غير مكتملة."],
      USER_NOT_FOUND: [403, "حسابك غير موجود."],
      TOOL_NOT_FOUND: [403, "الأداة غير مسجلة."],
      ACCOUNT_BLOCKED: [403, "حسابك موقوف."],
      SITE_CLOSED: [503, "الموقع متوقف مؤقتًا."],
      TOOL_DISABLED: [403, "الأداة متوقفة من الإدارة."],
      INVALID_IMAGE: [400, "الصورة غير صالحة أو محتواها لا يطابق صيغتها."],
      INVALID_IMAGE_TYPE: [400, "استخدم صورة JPG أو PNG أو WebP فقط."],
      IMAGE_TOO_LARGE: [400, "حجم الصورة أكبر من 2.5 ميجابايت."],
      UPLOAD_RESULT_INVALID: [502, "تعذر التحقق من رابط الصورة بعد رفعها."],
      IMAGE_UPLOAD_FAILED: [502, "فشل رفع الصورة."]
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
