const admin = require("firebase-admin");

const ADMIN_UID = "fttLm2oUiSQWBZbBMh5I3oMJXBQ2";

function initializeFirebaseAdmin() {
  if (admin.apps.length) return;

  const serviceAccount = JSON.parse(
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON
  );

  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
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
    "أنت مساعد تعليمي متخصص في حل الواجبات. حل أسئلة الطالب باللغة العربية، واشرح كل خطوة بالتفصيل المناسب لمستوى الطالب. اذكر القانون أو القاعدة المستخدمة، ثم خطوات الحل، ثم الإجابة النهائية. حافظ على ترتيب الأسئلة. لا تخمّن إذا كانت المعطيات ناقصة أو غير واضحة، واطلب توضيحًا عند الحاجة."
};

function getExpiryInfo(value) {
  if (value === undefined || value === null || value === "") {
    return {
      isSet: false,
      date: null
    };
  }

  let date;

  if (typeof value.toDate === "function") {
    date = value.toDate();
  } else {
    date = new Date(value);
  }

  if (
    !(date instanceof Date) ||
    Number.isNaN(date.getTime())
  ) {
    return {
      isSet: true,
      date: null
    };
  }

  return {
    isSet: true,
    date
  };
}

function makeInstructions(tool, options, hasImage) {
  let instructions = TOOL_INSTRUCTIONS[tool];

  if (hasImage && tool === "summarize") {
    instructions =
      "اقرأ النص الموجود داخل الصورة بدقة، ثم لخص محتواه باللغة العربية. " +
      "حافظ على المعلومات والأرقام المهمة، ولا تخترع أي معلومات. " +
      "إذا كانت الصورة غير واضحة أو لا تحتوي على نص، وضح ذلك للمستخدم.";
  }

  if (hasImage && tool === "homework") {
    instructions =
      "اقرأ أسئلة الواجب الموجودة داخل الصورة بدقة، ثم حلها باللغة العربية. " +
      "اشرح خطوات الحل والقوانين والقواعد المستخدمة، ثم اكتب الإجابة النهائية. " +
      "حافظ على ترتيب الأسئلة. إذا كان جزء من الصورة غير واضح، اطلب صورة أوضح ولا تخمّن.";
  }

  if (!options || typeof options !== "object") {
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

    if (
      typeof selected === "string" &&
      values[selected]
    ) {
      instructions += "\n" + values[selected];
    }
  }

  return instructions;
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Method not allowed"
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
      ? body.image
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

    if (image && image.length > 3500000) {
      return res.status(400).json({
        error: "حجم الصورة كبير. اختر صورة أصغر."
      });
    }

    if (image) {
      const match = image.match(
        /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/
      );

      if (!match) {
        return res.status(400).json({
          error: "صيغة الصورة غير مدعومة. استخدم JPG أو PNG أو WebP."
        });
      }
    }

    const hasImage = Boolean(image);

    const db = admin.firestore();
    const isAdmin = decoded.uid === ADMIN_UID;

    /*
      فحص الأداة والرصيد من الخادم.
      لكل أداة عداد مجاني مستقل.
    */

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
          const expiry = getExpiryInfo(
            user.subscriptionExpiresAt
          );

          const subscriptionActive =
            user.subscriptionStatus === "active" &&
            (
              !expiry.isSet ||
              (
                expiry.date !== null &&
                expiry.date.getTime() > Date.now()
              )
            );

          if (!subscriptionActive) {
            throw new Error("SUBSCRIPTION_REQUIRED");
          }

          const credits = Number(user.credits || 0);

          if (
            !Number.isSafeInteger(credits) ||
            credits <= 0
          ) {
            throw new Error("NO_CREDITS");
          }

          transaction.update(userRef, {
            credits: credits - 1,
            updatedAt:
              admin.firestore.FieldValue.serverTimestamp()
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

          const currentUsage = Number(
            toolUsage[tool] || 0
          );

          const configuredLimit =
            toolData.freeUsageLimit !== undefined
              ? Number(toolData.freeUsageLimit)
              : Number(user.freeUsageLimit ?? 5);

          const limit =
            Number.isSafeInteger(configuredLimit) &&
            configuredLimit >= 0
              ? configuredLimit
              : 5;

          if (
            !Number.isSafeInteger(currentUsage) ||
            currentUsage < 0
          ) {
            throw new Error("INVALID_USAGE");
          }

          if (currentUsage >= limit) {
            throw new Error("FREE_LIMIT_REACHED");
          }

          transaction.update(userRef, {
            toolUsage: {
              ...toolUsage,
              [tool]: currentUsage + 1
            },
            updatedAt:
              admin.firestore.FieldValue.serverTimestamp()
          });

          reservation = {
            type: "free",
            userRef,
            tool
          };
        }
      });
    }

    /*
      تجهيز النص أو الصورة لإرسالها إلى الذكاء الاصطناعي.
    */

    let aiInput;

    if (hasImage) {
      const content = [];

      let imagePrompt = "";

      if (tool === "homework") {
        imagePrompt = input
          ? "حل أسئلة الواجب الموجودة في الصورة مع شرح الخطوات. ملاحظات الطالب: " + input
          : "اقرأ أسئلة الواجب الموجودة في الصورة وحلها كلها مع شرح الخطوات باللغة العربية.";
      } else {
        imagePrompt = input
          ? "لخص النص الموجود في الصورة. ملاحظات المستخدم: " + input
          : "اقرأ النص الموجود في الصورة ولخصه باللغة العربية.";
      }

      content.push({
        type: "input_text",
        text: imagePrompt
      });

      content.push({
        type: "input_image",
        image_url: image,
        detail: "high"
      });

      aiInput = [
        {
          role: "user",
          content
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
          "Authorization":
            `Bearer ${process.env.OPENAI_API_KEY}`
        },

        body: JSON.stringify({
          model: process.env.OPENAI_MODEL || "gpt-5.5",
          instructions: makeInstructions(
            tool,
            options,
            hasImage
          ),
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
      usage: reservation
        ? reservation.type
        : "admin"
    });

  } catch (error) {
    console.error("AI API error:", error.message);

    /*
      إعادة الرصيد أو الاستخدام عند فشل المعالجة.
    */

    if (reservation) {
      try {
        await admin.firestore().runTransaction(
          async transaction => {
            const userSnapshot = await transaction.get(
              reservation.userRef
            );

            if (!userSnapshot.exists) return;

            const user = userSnapshot.data();

            if (reservation.type === "paid") {
              transaction.update(reservation.userRef, {
                credits: Number(user.credits || 0) + 1,
                updatedAt:
                  admin.firestore.FieldValue.serverTimestamp()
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
                  [reservation.tool]: Math.max(
                    0,
                    currentUsage - 1
                  )
                },
                updatedAt:
                  admin.firestore.FieldValue.serverTimestamp()
              });
            }
          }
        );

      } catch (refundError) {
        console.error(
          "Usage refund error:",
          refundError.message
        );
      }
    }

    const errors = {
      USER_NOT_FOUND: [
        403,
        "حساب الطالب غير موجود. سجّل الدخول مرة أخرى."
      ],

      TOOL_NOT_FOUND: [
        403,
        "الأداة غير مسجلة في النظام."
      ],

      ACCOUNT_BLOCKED: [
        403,
        "تم إيقاف هذا الحساب. تواصل مع الدعم."
      ],

      TOOL_DISABLED: [
        403,
        "هذه الأداة متوقفة حاليًا من الإدارة."
      ],

      SUBSCRIPTION_REQUIRED: [
        403,
        "تحتاج إلى اشتراك نشط لاستخدام هذه الأداة."
      ],

      NO_CREDITS: [
        403,
        "رصيد استخدامك غير كافٍ. اشترك في إحدى الباقات."
      ],

      FREE_LIMIT_REACHED: [
        403,
        "وصلت إلى الحد المجاني المسموح به لهذه الأداة."
      ],

      INVALID_USAGE: [
        400,
        "بيانات الاستخدام غير صالحة."
      ],

      AI_REQUEST_FAILED: [
        502,
        "تعذر تنفيذ الطلب. لم يتم خصم الاستخدام."
      ],

      EMPTY_AI_RESULT: [
        502,
        "لم تصل نتيجة من خدمة الذكاء الاصطناعي. حاول مرة أخرى."
      ]
    };

    const known = errors[error.message];

    if (known) {
      return res.status(known[0]).json({
        error: known[1]
      });
    }

    if (error.code === "auth/id-token-expired") {
      return res.status(401).json({
        error: "انتهت جلسة الدخول. سجّل الدخول مرة أخرى."
      });
    }

    return res.status(500).json({
      error: "حدث خطأ في الخادم. حاول مرة أخرى."
    });
  }
};
