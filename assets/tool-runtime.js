
import { auth, onAuthStateChanged } from "../firebase.js";

const MAX_IMAGE_SIZE = 2.5 * 1024 * 1024;
const ALLOWED_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp"
];

function getCurrentUser() {
  return new Promise((resolve, reject) => {
    if (auth.currentUser) {
      resolve(auth.currentUser);
      return;
    }

    let unsubscribe = () => {};

    unsubscribe = onAuthStateChanged(auth, user => {
      unsubscribe();

      if (!user) {
        reject(new Error("يجب تسجيل الدخول أولًا."));
        return;
      }

      resolve(user);
    }, reject);
  });
}

async function readJson(response) {
  let data;

  try {
    data = await response.json();
  } catch {
    throw new Error("استجابة الخادم غير مفهومة.");
  }

  if (!response.ok) {
    throw new Error(data.error || "تعذر تنفيذ الطلب.");
  }

  return data;
}

async function getUploadAuthorization(token, tool) {
  const response = await fetch("/api/tool-upload-auth", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + token
    },
    body: JSON.stringify({ tool })
  });

  return readJson(response);
}

async function uploadToImageKit(file, authorization, uid) {
  const folder = `/tool-temp/${uid}/`;

  const form = new FormData();

  form.append("file", file);
  form.append("fileName", `upload-${Date.now()}.${file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg"}`);
  form.append("publicKey", authorization.publicKey);
  form.append("token", authorization.token);
  form.append("expire", String(authorization.expire));
  form.append("signature", authorization.signature);
  form.append("folder", folder);

  const response = await fetch(
    "https://upload.imagekit.io/api/v1/files/upload",
    {
      method: "POST",
      body: form
    }
  );

  let data;

  try {
    data = await response.json();
  } catch {
    throw new Error("تعذر قراءة استجابة رفع الصورة.");
  }

  if (!response.ok || !data.url) {
    throw new Error(
      data.message || "فشل رفع الصورة إلى مساحة التخزين."
    );
  }

  const uploadedUrl = new URL(data.url);

  const expectedPrefix =
    `/et52lcywl/tool-temp/${uid}/`;

  if (
    uploadedUrl.protocol !== "https:" ||
    uploadedUrl.hostname !== "ik.imagekit.io" ||
    uploadedUrl.port ||
    uploadedUrl.username ||
    uploadedUrl.password ||
    uploadedUrl.search ||
    uploadedUrl.hash ||
    !uploadedUrl.pathname.startsWith(expectedPrefix)
  ) {
    throw new Error("مسار الصورة المرفوعة غير صالح.");
  }

  return uploadedUrl.toString();
}

export async function runAIWithImage({
  tool,
  file,
  input = "",
  options = {}
}) {
  if (!file) {
    throw new Error("اختر صورة أولًا.");
  }

  if (!ALLOWED_TYPES.includes(file.type)) {
    throw new Error("صيغة الصورة غير مدعومة. استخدم JPG أو PNG أو WebP.");
  }

  if (file.size <= 0 || file.size > MAX_IMAGE_SIZE) {
    throw new Error("حجم الصورة يجب ألا يتجاوز 2.5 ميجابايت.");
  }

  const user = await getCurrentUser();
  const token = await user.getIdToken();

  const authorization = await getUploadAuthorization(
    token,
    tool
  );

  const imageUrl = await uploadToImageKit(
    file,
    authorization,
    user.uid
  );

  const response = await fetch("/api/ai", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + token
    },
    body: JSON.stringify({
      tool,
      input: String(input || "").trim(),
      image: imageUrl,
      options
    })
  });

  const data = await readJson(response);

  if (!data.output) {
    throw new Error("لم تصل نتيجة من الخدمة.");
  }

  return data.output;
}

export async function runAIText({
  tool,
  input,
  options = {}
}) {
  const user = await getCurrentUser();

  const token = await user.getIdToken();

  const response = await fetch("/api/ai", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + token
    },
    body: JSON.stringify({
      tool,
      input: String(input || "").trim(),
      options
    })
  });

  const data = await readJson(response);

  if (!data.output) {
    throw new Error("لم تصل نتيجة من الخدمة.");
  }

  return data.output;
}
