const admin = require("firebase-admin");

function initializeFirebaseAdmin() {
  if (admin.apps.length) return;

  const serviceAccount = JSON.parse(
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON
  );

  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
  });
}

function getPaymentNumber(settings) {
  return (
    settings.vodafoneCashNumber ||
    settings.vodafoneNumber ||
    settings.paymentNumber ||
    settings.transferNumber ||
    settings.vodafoneCash ||
    ""
  );
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Method not allowed"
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

    const planId = String(req.body?.planId || "").trim();
    const paymentPhone = String(
      req.body?.paymentPhone || ""
    ).trim();
    const transactionId = String(
      req.body?.transactionId || ""
    ).trim();
    const notes = String(req.body?.notes || "").trim();

    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(planId)) {
      return res.status(400).json({
        error: "الباقة المختارة غير صحيحة."
      });
    }

    if (!/^01[0-9]{9}$/.test(paymentPhone)) {
      return res.status(400).json({
        error: "رقم فودافون كاش غير صحيح."
      });
    }

    if (transactionId.length > 100 || notes.length > 500) {
      return res.status(400).json({
        error: "بيانات الطلب أطول من المسموح."
      });
    }

    const db = admin.firestore();

    const settingsIds = ["payment", "paymentMethods", "site"];
    const paymentSettings = {};

    for (const settingsId of settingsIds) {
      const snapshot = await db
        .collection("settings")
        .doc(settingsId)
        .get();

      if (snapshot.exists) {
        Object.assign(paymentSettings, snapshot.data());
      }
    }

    const transferNumber = getPaymentNumber(paymentSettings);

    if (!transferNumber) {
      return res.status(400).json({
        error: "بيانات التحويل غير متاحة حاليًا."
      });
    }

    const userRef = db.collection("users").doc(decoded.uid);
    const planRef = db.collection("plans").doc(planId);
    const limitRef = db.collection("securityRateLimits")
      .doc("payment_" + decoded.uid);
    const requestRef = db.collection("paymentRequests").doc();

    const now = admin.firestore.Timestamp.now();

    await db.runTransaction(async transaction => {
      const userSnapshot = await transaction.get(userRef);
      const planSnapshot = await transaction.get(planRef);
      const limitSnapshot = await transaction.get(limitRef);

      if (!userSnapshot.exists) {
        throw new Error("الحساب غير مكتمل. سجّل الدخول مرة أخرى.");
      }

      if (!planSnapshot.exists) {
        throw new Error("الباقة غير موجودة.");
      }

      const user = userSnapshot.data();
      const plan = planSnapshot.data();

      if (user.blocked === true) {
        throw new Error("هذا الحساب موقوف.");
      }

      if (plan.enabled === false) {
        throw new Error("هذه الباقة غير متاحة حاليًا.");
      }

      const price = Number(plan.price);

      if (!Number.isFinite(price) || price < 0) {
        throw new Error("سعر الباقة غير صالح.");
      }

      if (limitSnapshot.exists) {
        const lastRequest = limitSnapshot.data().lastRequestAt;

        if (
          lastRequest &&
          typeof lastRequest.toMillis === "function" &&
          now.toMillis() - lastRequest.toMillis() < 60000
        ) {
          throw new Error("انتظر دقيقة قبل إرسال طلب آخر.");
        }
      }

      transaction.set(requestRef, {
        userId: decoded.uid,
        studentName: String(
          user.name || decoded.name || "طالب"
        ).slice(0, 100),
        email: decoded.email || user.email || "",
        planId,
        planName: String(plan.name || planId).slice(0, 100),
        price,
        transferNumber: String(transferNumber),
        paymentPhone,
        transactionId,
        notes,
        status: "pending",
        createdAt: now
      });

      transaction.set(limitRef, {
        lastRequestAt: now
      });
    });

    return res.status(201).json({
      success: true,
      message: "تم تسجيل طلب الاشتراك بنجاح.",
      requestId: requestRef.id
    });

  } catch (error) {
    console.error("Payment request API error:", error.message);

    const knownErrors = [
      "الحساب غير مكتمل. سجّل الدخول مرة أخرى.",
      "الباقة غير موجودة.",
      "هذا الحساب موقوف.",
      "هذه الباقة غير متاحة حاليًا.",
      "سعر الباقة غير صالح.",
      "انتظر دقيقة قبل إرسال طلب آخر."
    ];

    if (knownErrors.includes(error.message)) {
      return res.status(
        error.message.startsWith("انتظر") ? 429 : 400
      ).json({
        error: error.message
      });
    }

    return res.status(500).json({
      error: "تعذر تسجيل الطلب حاليًا. حاول مرة أخرى."
    });
  }
};
