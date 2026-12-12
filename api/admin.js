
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

    return res.status(500).json({
      error: "Server error"
    });
  }
};
