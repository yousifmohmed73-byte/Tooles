
const admin = require("firebase-admin");
const { authorizeTool } = require("../lib/tool-access-core");

const ADMIN_UID = "fttLm2oUiSQWBZbBMh5I3oMJXBQ2";

const IMAGEKIT_HOST = "ik.imagekit.io";
const IMAGEKIT_ACCOUNT = "et52lcywl";
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

function initializeFirebaseAdmin() {
  if (admin.apps.length) return;

  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error("FIREBASE_CONFIG_MISSING");

  admin.initializeApp({
    credential: admin.credential.cert(JSON.parse(raw))
  });
}

const TOOL_INSTRUCTIONS = {
  summarize:
    "لخص النص التالي باللغة العربية مع الحفاظ على أهم المعلومات. لا تضف معلومات غير موجودة في النص.",

  writer:
    "اكتب محتوى احترافيًا باللغة العربية بناءً على طلب المستخدم. اجعل النص واضحًا ومنظمًا ومناسبًا للغرض المطلوب.",

  proofread:
    "صحح الأخطاء الإملائية والنحوية في النص مع الحفاظ على المعنى. لا تضف أفكارًا جديدة.",

  homework:
    "أنت مساعد تعليمي متخصص في حل الواجبات. حل أسئلة الطالب باللغة العربية، واشرح كل خطوة بالتفصيل المناسب لمستوى الطالب. اذكر القانون أو القاعدة المستخدمة، ثم خطوات الحل، ثم الإجابة النهائية. حافظ على ترتيب الأسئلة. لا تخمّن إذا كانت المعطيات ناقصة أو غير واضحة."
};

function makeInstructions(tool, options, hasImage) {
  let instructions = TOOL_INSTRUCTIONS[tool];

  if (hasImage && tool === "summarize") {
    instructions =
      "اقرأ النص الموجود داخل الصورة بدقة، ثم لخص محتواه باللغة العربية. حافظ على المعلومات والأرقام المهمة، ولا تخترع أي معلومات. إذا كانت الصورة غير واضحة أو لا تحتوي على نص، وضح ذلك للمستخدم.";
  }

  if (hasImage && tool === "homework") {
    instructions =
      "اقرأ أسئلة الواجب الموجودة داخل الصورة بدقة، ثم حلها باللغة العربية. اشرح خطوات الحل والقوانين والقواعد المستخدمة، ثم اكتب الإجابة النهائية. حافظ على ترتيب الأسئلة. إذا كان جزء من الصورة غير واضح، اطلب صورة أوضح ولا تخمّن.";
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
      post: "اكتب منشورًا مناسبًا لمواقع التواصل الاجتماعي.",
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

/*
  قراءة صورة من رابط ImageKit آمن تابع للمستخدم.
  لا نقبل أي نطاق خارجي أو تحويل إلى نطاق آخر.
*/
async function loadImageKitImage(imageUrl, uid) {
  let parsed;

  try {
    parsed = new URL(imageUrl);
  } catch {
    throw new Error("INVALID_IMAGE_URL");
  }

  const expectedPrefix =
    `/${IMAGEKIT_ACCOUNT}/tool-temp/${uid}/`;

  if (
    parsed.protocol !== "https:" ||
    parsed.hostname !== IMAGEKIT_HOST ||
    parsed.port ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    !parsed.pathname.startsWith(expectedPrefix) ||
    parsed.pathname.includes("%2f") ||
    parsed.pathname.includes("%5c")
  ) {
    throw new Error("INVALID_IMAGE_URL");
  }

  const response = await fetch(parsed.toString(), {
    method: "GET",
    redirect: "error",
    signal: AbortSignal.timeout(15000)
  });

  if (!response.ok) {
    throw new Error("IMAGE_DOWNLOAD_FAILED");
  }

  const contentType = (
    response.headers.get("content-type") || ""
  ).split(";")[0].trim().toLowerCase();

  const allowedTypes = [
    "image/jpeg",
    "image/png",
    "image/webp"
  ];

  if (!allowedTypes.includes(contentType)) {
    throw new Error("INVALID_IMAGE_TYPE");
  }

  const declaredSize = Number(
    response.headers.get("content-length") || 0
  );

  if (
    declaredSize &&
    declaredSize > MAX_IMAGE_BYTES
  ) {
    throw new Error("IMAGE_TOO_LARGE");
  }

  if (!response.body) {
    throw new Error("IMAGE_DOWNLOAD_FAILED");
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

  if (!totalSize) {
    throw new Error("INVALID_IMAGE");
  }

  const buffer = Buffer.concat(chunks);

  return {
    dataUrl:
      `data:${contentType};base64,${buffer.toString("base64")}`,
    contentType
  };
}

/*
  دعم Base64 القديم مؤقتًا أثناء تحديث صفحات الموقع.
*/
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

  if (!match) {
    throw new Error("INVALID_IMAGE_TYPE");
  }

  const buffer = Buffer.from(match[2], "base64");

  if (
    !buffer.length ||
    buffer.length > MAX_IMAGE_BYTES
  ) {
    throw new Error("IMAGE_TOO_LARGE");
  }

  return {
    dataUrl: image,
    contentType: match[1]
  };
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "طريقة الطلب غير مسموحة."
    });
  }

  let reservation = null;

  try {
    initializeFirebaseAdmin();

    if (!process.env.OPENAI_API_KEY) {
      return res.status(500).json({
        error: "خدمة الذكاء الاصطناعي غير مجهزة حاليًا."
      });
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
    const body = req.body || {};

    const tool = body.tool;

    const input = typeof body.input === "string"
      ? body.input.trim()
      : "";

    const image = typeof body.image === "string"
      ? body.image.trim()
      : "";

    const options = body.options || {};

    if (!TOOL_INSTRUCTIONS[tool]) {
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

    const hasImage = Boolean(image);
    const isAdmin = decoded.uid === ADMIN_UID;

    /*
      التحقق من الرابط وتحميل الصورة قبل حجز الاستخدام.
      هذا يمنع خصم الاستخدام بسبب رابط صورة غير صالح.
    */
    let preparedImage = null;

    if (hasImage) {
      preparedImage = await prepareImage(image, decoded.uid);
    }

    /*
      فحص الصلاحية من نظام الصلاحيات المركزي دون خصم.
      الخصم الفعلي يتم داخل معاملة Firestore.
    */
    if (!isAdmin) {
      await authorizeTool({
        admin,
        uid: decoded.uid,
        toolId: tool,
        consume: false
      });

      const db = admin.firestore();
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

          if (
            expiryValue !== undefined &&
            expiryValue !== null &&
            expiryValue !== ""
          ) {
            expiry = typeof expiryValue.toDate === "function"
              ? expiryValue.toDate()
              : new Date(expiryValue);

            if (
              !(expiry instanceof Date) ||
              Number.isNaN(expiry.getTime())
            ) {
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

          reservation = {
            type: "paid",
            userRef
          };

        } else {
          const toolUsage =
            user.toolUsage &&
            typeof user.toolUsage === "object" &&
            !Array.isArray(user.toolUsage)
              ? user.toolUsage
              : {};

          const currentUsage = Number(toolUsage[tool] ?? 0);

          const configuredLimit =
            toolData.freeUsageLimit !== undefined
              ? Number(toolData.freeUsageLimit)
              : Number(user.freeUsageLimit ?? 5);

          if (
            !Number.isSafeInteger(configuredLimit) ||
            configuredLimit < 0
          ) {
            throw new Error("INVALID_FREE_LIMIT");
          }

          if (
            !Number.isSafeInteger(currentUsage) ||
            currentUsage < 0
          ) {
            throw new Error("INVALID_USAGE");
          }

          if (currentUsage >= configuredLimit) {
            throw new Error("FREE_LIMIT_REACHED");
          }

          transaction.update(userRef, {
            toolUsage: {
              ...toolUsage,
              [tool]: currentUsage + 1
            },
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
          });

          reservation = {
            type: "free",
            userRef,
            tool
          };
        }
      });
    }

    let aiInput;

    if (preparedImage) {
      let imagePrompt;

      if (tool === "homework") {
        imagePrompt = input
          ? "حل أسئلة الواجب الموجودة في الصورة مع شرح الخطوات. ملاحظات الطالب: " + input
          : "اقرأ أسئلة الواجب الموجودة في الصورة وحلها كلها مع شرح الخطوات باللغة العربية.";
      } else {
        imagePrompt = input
          ? "لخص النص الموجود في الصورة. ملاحظات المستخدم: " + input
          : "اقرأ النص الموجود في الصورة ولخصه باللغة العربية.";
      }

      aiInput = [
        {
          role: "user",
          content: [
            {
              type: "input_text",
              text: imagePrompt
            },
            {
              type: "input_image",
              image_url: preparedImage.dataUrl,
              detail: "high"
            }
          ]
        }
      ];

    } else {
      aiInput = input;
    }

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
          instructions: makeInstructions(tool, options, hasImage),
          input: aiInput,
          max_output_tokens: 3500
        })
      }
    );

    const result = await response.json();

    if (!response.ok) {
      console.error("OpenAI error:", result);
      throw new Error("AI_REQUEST_FAILED");
    }

    const output = (result.output || [])
      .flatMap(item => item.content || [])
      .filter(item => item.type === "output_text")
      .map(item => item.text)
      .join("\n");

    if (!output.trim()) {
      throw new Error("EMPTY_AI_RESULT");
    }

    return res.status(200).json({
      success: true,
      output,
      usage: reservation ? reservation.type : "admin"
    });

  } catch (error) {
    console.error("AI API error:", error.message);

    /*
      إعادة الاستخدام أو الرصيد إذا فشلت معالجة الذكاء الاصطناعي.
    */
    if (reservation) {
      try {
        await admin.firestore().runTransaction(async transaction => {
          const userSnapshot = await transaction.get(
            reservation.userRef
          );

          if (!userSnapshot.exists) return;

          const user = userSnapshot.data();

          if (reservation.type === "paid") {
            transaction.update(reservation.userRef, {
              credits: Number(user.credits || 0) + 1,
              updatedAt: admin.firestore.FieldValue.serverTimestamp()
            });

          } else {
            const toolUsage =
              user.toolUsage &&
              typeof user.toolUsage === "object" &&
              !Array.isArray(user.toolUsage)
                ? user.toolUsage
                : {};

            const currentUsage = Number(
              toolUsage[reservation.tool] || 0
            );

            transaction.update(reservation.userRef, {
              toolUsage: {
                ...toolUsage,
                [reservation.tool]: Math.max(0, currentUsage - 1)
              },
              updatedAt: admin.firestore.FieldValue.serverTimestamp()
            });
          }
        });

      } catch (refundError) {
        console.error("Usage refund error:", refundError.message);
      }
    }

    const errors = {
      USER_NOT_FOUND: [403, "حساب الطالب غير موجود. سجّل الدخول مرة أخرى."],
      TOOL_NOT_FOUND: [403, "الأداة غير مسجلة في النظام."],
      ACCOUNT_BLOCKED: [403, "تم إيقاف هذا الحساب. تواصل مع الدعم."],
      TOOL_DISABLED: [403, "هذه الأداة متوقفة حاليًا من الإدارة."],
      SUBSCRIPTION_REQUIRED: [403, "تحتاج إلى اشتراك نشط لاستخدام هذه الأداة."],
      NO_CREDITS: [403, "رصيد استخدامك غير كافٍ. اشترك في إحدى الباقات."],
      FREE_LIMIT_REACHED: [403, "وصلت إلى الحد المجاني المسموح به لهذه الأداة."],
      INVALID_USAGE: [400, "بيانات الاستخدام غير صالحة."],
      INVALID_FREE_LIMIT: [400, "حد الاستخدام المجاني غير صالح."],
      INVALID_CREDITS: [400, "بيانات الرصيد غير صالحة."],
      INVALID_IMAGE_URL: [400, "رابط الصورة غير صالح أو لا يتبع حسابك."],
      IMAGE_DOWNLOAD_FAILED: [400, "تعذر تحميل الصورة من مساحة الرفع."],
      INVALID_IMAGE_TYPE: [400, "صيغة الصورة غير مدعومة. استخدم JPG أو PNG أو WebP."],
      INVALID_IMAGE: [400, "ملف الصورة فارغ أو غير صالح."],
      IMAGE_TOO_LARGE: [400, "حجم الصورة أكبر من الحد المسموح (5 ميجابايت)."],
      AI_REQUEST_FAILED: [502, "تعذر تنفيذ الطلب. لم يتم خصم الاستخدام."],
      EMPTY_AI_RESULT: [502, "لم تصل نتيجة من خدمة الذكاء الاصطناعي. حاول مرة أخرى."]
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

    if (error.name === "TimeoutError" || error.name === "AbortError") {
      return res.status(504).json({
        error: "استغرق تحميل الصورة وقتًا طويلًا. حاول مرة أخرى."
      });
    }

    return res.status(500).json({
      error: "حدث خطأ في الخادم. حاول مرة أخرى."
    });
  }
};
