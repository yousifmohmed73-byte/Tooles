
const admin = require("firebase-admin");

const ADMIN_UID = "fttLm2oUiSQWBZbBMh5I3oMJXBQ2";

const ALLOWED_COLLECTIONS = [
  "settings",
  "tools",
  "categories",
  "plans",
  "orders",
  "paymentRequests",
  "users"
];

function initializeFirebaseAdmin() {
  if (admin.apps.length) return;

  const serviceAccount = JSON.parse(
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON
  );

  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
  });
}

module.exports = async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    initializeFirebaseAdmin();

    const authorization = req.headers.authorization || "";
    const token = authorization.startsWith("Bearer ")
      ? authorization.slice(7)
      : "";

    if (!token) {
      return res.status(401).json({ error: "Login required" });
    }

    const decoded = await admin.auth().verifyIdToken(token);

    if (decoded.uid !== ADMIN_UID) {
      return res.status(403).json({ error: "Admin access only" });
    }

    const db = admin.firestore();

    if (req.method === "GET") {
      const collectionName = req.query.collection;

      if (!ALLOWED_COLLECTIONS.includes(collectionName)) {
        return res.status(400).json({ error: "Invalid collection" });
      }

      const snapshot = await db.collection(collectionName).get();

      const documents = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      }));

      return res.status(200).json({
        success: true,
        documents
      });
    }

    const {
      action,
      collection: collectionName,
      id,
      data
    } = req.body || {};

    // اعتماد طلب اشتراك وتفعيل رصيد الطالب داخل معاملة واحدة.
    if (action === "approvePaymentRequest") {
      if (
        typeof id !== "string" ||
        !/^[a-zA-Z0-9_-]{1,100}$/.test(id)
      ) {
        return res.status(400).json({ error: "Invalid request ID" });
      }

      const requestRef = db.collection("paymentRequests").doc(id);

      const result = await db.runTransaction(async transaction => {
        const requestSnapshot = await transaction.get(requestRef);

        if (!requestSnapshot.exists) {
          throw new Error("طلب الاشتراك غير موجود.");
        }

        const payment = requestSnapshot.data();

        if (payment.status !== "pending") {
          throw new Error("تمت معالجة هذا الطلب من قبل.");
        }

        const userId = payment.userId;
        const planId = payment.planId;

        if (
          typeof userId !== "string" ||
          typeof planId !== "string"
        ) {
          throw new Error("بيانات الطالب أو الباقة غير مكتملة.");
        }

        const userRef = db.collection("users").doc(userId);
        const planRef = db.collection("plans").doc(planId);

        const userSnapshot = await transaction.get(userRef);
        const planSnapshot = await transaction.get(planRef);

        if (!userSnapshot.exists) {
          throw new Error("حساب الطالب غير موجود.");
        }

        if (!planSnapshot.exists) {
          throw new Error("الباقة المطلوبة غير موجودة.");
        }

        const plan = planSnapshot.data();
        const user = userSnapshot.data();

        if (plan.enabled === false) {
          throw new Error("هذه الباقة متوقفة حاليًا.");
        }

        const credits = Number(plan.credits || 0);
        const price = Number(plan.price || 0);
        const durationDays = Number(plan.durationDays || 0);

        if (
          !Number.isSafeInteger(credits) ||
          credits < 0 ||
          !Number.isFinite(price) ||
          price < 0 ||
          !Number.isSafeInteger(durationDays) ||
          durationDays < 0 ||
          durationDays > 3650
        ) {
          throw new Error("إعدادات الباقة غير صحيحة.");
        }

        const currentCredits = Number(user.credits || 0);

        if (
          !Number.isSafeInteger(currentCredits) ||
          currentCredits < 0
        ) {
          throw new Error("رصيد الطالب الحالي غير صالح.");
        }

        const now = admin.firestore.Timestamp.now();

        let expiresAt = null;

        if (durationDays > 0) {
          const currentExpiry = user.subscriptionExpiresAt;

          const baseTime =
            currentExpiry &&
            typeof currentExpiry.toMillis === "function" &&
            currentExpiry.toMillis() > now.toMillis()
              ? currentExpiry.toMillis()
              : now.toMillis();

          expiresAt = admin.firestore.Timestamp.fromMillis(
            baseTime + durationDays * 24 * 60 * 60 * 1000
          );
        }

        transaction.update(userRef, {
          credits: currentCredits + credits,
          plan: planId,
          planName: plan.name || planId,
          subscriptionStatus: "active",
          subscriptionStartedAt: now,
          subscriptionExpiresAt: expiresAt,
          updatedAt: now
        });

        transaction.update(requestRef, {
          status: "approved",
          approvedAt: now,
          approvedBy: decoded.uid,
          approvedPrice: price,
          approvedCredits: credits,
          approvedPlanName: plan.name || planId,
          updatedAt: now
        });

        return {
          userId,
          planName: plan.name || planId,
          creditsAdded: credits,
          totalCredits: currentCredits + credits
        };
      });

      return res.status(200).json({
        success: true,
        message: "تم اعتماد الاشتراك وتفعيل الرصيد.",
        result
      });
    }

    // رفض طلب اشتراك مع منع معالجة الطلب أكثر من مرة.
    if (action === "rejectPaymentRequest") {
      if (
        typeof id !== "string" ||
        !/^[a-zA-Z0-9_-]{1,100}$/.test(id)
      ) {
        return res.status(400).json({ error: "Invalid request ID" });
      }

      const requestRef = db.collection("paymentRequests").doc(id);

      await db.runTransaction(async transaction => {
        const snapshot = await transaction.get(requestRef);

        if (!snapshot.exists) {
          throw new Error("طلب الاشتراك غير موجود.");
        }

        if (snapshot.data().status !== "pending") {
          throw new Error("تمت معالجة هذا الطلب من قبل.");
        }

        transaction.update(requestRef, {
          status: "rejected",
          rejectedAt: admin.firestore.FieldValue.serverTimestamp(),
          rejectedBy: decoded.uid,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
      });

      return res.status(200).json({
        success: true,
        message: "تم رفض طلب الاشتراك."
      });
    }

    if (!ALLOWED_COLLECTIONS.includes(collectionName)) {
      return res.status(400).json({ error: "Invalid collection" });
    }

    if (
      typeof id !== "string" ||
      !/^[a-zA-Z0-9_-]{1,100}$/.test(id)
    ) {
      return res.status(400).json({ error: "Invalid document ID" });
    }

    const documentRef = db.collection(collectionName).doc(id);

    if (action === "save") {
      if (
        !data ||
        typeof data !== "object" ||
        Array.isArray(data)
      ) {
        return res.status(400).json({ error: "Invalid data" });
      }

      await documentRef.set(
        {
          ...data,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        },
        { merge: true }
      );

      return res.status(200).json({ success: true });
    }

    if (action === "delete") {
      await documentRef.delete();

      return res.status(200).json({ success: true });
    }

    return res.status(400).json({ error: "Unknown action" });

  } catch (error) {
    console.error("Admin API error:", error.message);

    const knownErrors = [
      "طلب الاشتراك غير موجود.",
      "تمت معالجة هذا الطلب من قبل.",
      "بيانات الطالب أو الباقة غير مكتملة.",
      "حساب الطالب غير موجود.",
      "الباقة المطلوبة غير موجودة.",
      "هذه الباقة متوقفة حاليًا.",
      "إعدادات الباقة غير صحيحة.",
      "رصيد الطالب الحالي غير صالح."
    ];

    if (knownErrors.includes(error.message)) {
      return res.status(400).json({
        error: error.message
      });
    }

    return res.status(500).json({
      error: "Server error"
    });
  }
};
