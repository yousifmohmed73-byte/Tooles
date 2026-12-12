const admin = require("firebase-admin");
const ImageKit = require("imagekit");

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
  if (req.method !== "GET") {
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
        error: "Authentication required"
      });
    }

    const decoded = await admin.auth().verifyIdToken(token);

    if (decoded.uid !== ADMIN_UID) {
      return res.status(403).json({
        error: "Admin access only"
      });
    }

    if (
      !process.env.IMAGEKIT_PRIVATE_KEY ||
      !process.env.IMAGEKIT_PUBLIC_KEY ||
      !process.env.IMAGEKIT_URL_ENDPOINT
    ) {
      return res.status(500).json({
        error: "ImageKit environment variables are missing"
      });
    }

    const imagekit = new ImageKit({
      publicKey: process.env.IMAGEKIT_PUBLIC_KEY,
      privateKey: process.env.IMAGEKIT_PRIVATE_KEY,
      urlEndpoint: process.env.IMAGEKIT_URL_ENDPOINT
    });

    const authParams = imagekit.getAuthenticationParameters();

    return res.status(200).json({
      ...authParams,
      publicKey: process.env.IMAGEKIT_PUBLIC_KEY
    });

  } catch (error) {
    console.error("ImageKit auth error:", error.message);

    return res.status(500).json({
      error: "Could not create upload authentication"
    });
  }
};
