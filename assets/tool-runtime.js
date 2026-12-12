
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

    unsubscribe = onAuthStateChanged(
      auth,
      user => {
        unsubscribe();

        if (!user) {
          reject(new Error("يجب تسجيل الدخول أولًا."));
          return;
        }

        resolve(user);
      },
      error => {
        unsubscribe();
        reject(error);
      }
    );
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

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error("تعذر قراءة الصورة."));
        return;
      }

      resolve(reader.result);
    };

    reader.onerror = () => {
      reject(new Error("حدث خطأ أثناء قراءة الصورة."));
    };

    reader.readAsDataURL(file);
  });
}

async function uploadImageSecurely(file, token, tool) {
  const imageData = await fileToDataUrl(file);

  const response = await fetch("/api/tool-upload", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + token
    },
    body: JSON.stringify({
      tool,
      image: imageData
    })
  });

  const data = await readJson(response);

  if (!data.success || !data.image) {
    throw new Error("لم يتم استلام رابط الصورة من الخادم.");
  }

  return data.image;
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
    throw new Error(
      "صيغة الصورة غير مدعومة. استخدم JPG أو PNG أو WebP."
    );
  }

  if (file.size <= 0 || file.size > MAX_IMAGE_SIZE) {
    throw new Error(
      "حجم الصورة يجب ألا يتجاوز 2.5 ميجابايت."
    );
  }

  const user = await getCurrentUser();
  const token = await user.getIdToken();

  const imageUrl = await uploadImageSecurely(
    file,
    token,
    tool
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

export async function runOCRWithImage(file) {
  if (!file) {
    throw new Error("اختر صورة أولًا.");
  }

  if (!ALLOWED_TYPES.includes(file.type)) {
    throw new Error("استخدم صورة JPG أو PNG أو WebP فقط.");
  }

  if (file.size <= 0 || file.size > MAX_IMAGE_SIZE) {
    throw new Error("حجم الصورة يجب ألا يتجاوز 2.5 ميجابايت.");
  }

  const user = await getCurrentUser();
  const token = await user.getIdToken();

  const imageUrl = await uploadImageSecurely(
    file,
    token,
    "ocr"
  );

  const response = await fetch("/api/ocr", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + token
    },
    body: JSON.stringify({
      image: imageUrl
    })
  });

  const data = await readJson(response);

  if (!data.output) {
    throw new Error("لم يتم استخراج نص من الصورة.");
  }

  return data.output;
}
