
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

module.exports = async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) {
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
        error: "Login required"
      });
    }

    const decoded = await admin.auth().verifyIdToken(token);
    const db = admin.firestore();
    const isAdmin = decoded.uid === ADMIN_UID;

    if (req.method === "GET") {
      const requestedUid = req.query.uid || decoded.uid;

      if (!isAdmin && requestedUid !== decoded.uid) {
        return res.status(403).json({
          error: "Access denied"
        });
      }

      const userDoc = await db
        .collection("users")
        .doc(requestedUid)
        .get();

      if (!userDoc.exists) {
        return res.status(404).json({
          error: "User not found"
        });
      }

      return res.status(200).json({
        success: true,
        user: {
          uid: requestedUid,
          ...userDoc.data()
        }
      });
    }

    if (!isAdmin) {
      return res.status(403).json({
        error: "Admin access only"
      });
    }

    const { uid, action, data } = req.body || {};

    if (
      typeof uid !== "string" ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(uid)
    ) {
      return res.status(400).json({
        error: "Invalid user ID"
      });
    }

    const userRef = db.collection("users").doc(uid);

    if (action === "update") {
      if (
        !data ||
        typeof data !== "object" ||
        Array.isArray(data)
      ) {
        return res.status(400).json({
          error: "Invalid data"
        });
      }

      const allowedFields = [
        "name",
        "email",
        "blocked",
        "plan",
        "freeUsageLimit"
      ];

      const updates = {};

      for (const field of allowedFields) {
        if (Object.prototype.hasOwnProperty.call(data, field)) {
          updates[field] = data[field];
        }
      }

      updates.updatedAt =
        admin.firestore.FieldValue.serverTimestamp();

      await userRef.set(updates, { merge: true });

      return res.status(200).json({
        success: true
      });
    }

    if (action === "setCredits") {
      const credits = Number(data?.credits);

      if (
        !Number.isSafeInteger(credits) ||
        credits < 0 ||
        credits > 1000000
      ) {
        return res.status(400).json({
          error: "Invalid credits"
        });
      }

      await userRef.set({
        credits,
        updatedAt:
          admin.firestore.FieldValue.serverTimestamp()
      }, { merge: true });

      return res.status(200).json({
        success: true
      });
    }

    return res.status(400).json({
      error: "Unknown action"
    });

  } catch (error) {
    console.error("User API error:", error.message);

    return res.status(500).json({
      error: "Server error"
    });
  }
};
