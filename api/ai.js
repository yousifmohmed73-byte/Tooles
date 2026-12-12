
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
  if (req.method !== "POST") {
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

    const body = req.body || {};
    const { tool, input } = body;

    if (typeof input !== "string" || !input.trim()) {
      return res.status(400).json({ error: "Input is required" });
    }

    if (input.length > 12000) {
      return res.status(400).json({ error: "Input is too long" });
    }

    const allowedTools = {
      summarize: "لخص النص التالي باللغة العربية مع الحفاظ على أهم المعلومات.",
      writer: "اكتب محتوى احترافيًا باللغة العربية بناءً على طلب المستخدم.",
      proofread: "صحح الأخطاء الإملائية والنحوية في النص مع الحفاظ على المعنى."
    };

    if (!allowedTools[tool]) {
      return res.status(400).json({ error: "Unknown tool" });
    }

    const userRef = admin.firestore()
      .collection("users")
      .doc(decoded.uid);

    const userDoc = await userRef.get();

    const isAdmin = decoded.uid === ADMIN_UID;

    if (!isAdmin) {
      if (!userDoc.exists || userDoc.data().blocked === true) {
        return res.status(403).json({ error: "Account unavailable" });
      }

      const toolRef = admin.firestore()
        .collection("tools")
        .doc(tool);

      const toolDoc = await toolRef.get();

      if (!toolDoc.exists || toolDoc.data().enabled !== true) {
        return res.status(403).json({ error: "Tool unavailable" });
      }

      if (toolDoc.data().isPaid === true) {
        return res.status(403).json({ error: "Subscription required" });
      }
    }

    if (!process.env.OPENAI_API_KEY) {
      return res.status(500).json({ error: "AI service is not configured" });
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
          instructions: allowedTools[tool],
          input: input.trim(),
          max_output_tokens: 2000
        })
      }
    );

    const result = await response.json();

    if (!response.ok) {
      console.error("OpenAI error:", result);
      return res.status(502).json({ error: "AI service failed" });
    }

    const output = (result.output || [])
      .flatMap(item => item.content || [])
      .filter(item => item.type === "output_text")
      .map(item => item.text)
      .join("\n");

    return res.status(200).json({ success: true, output });

  } catch (error) {
    console.error("AI API error:", error.message);
    return res.status(500).json({ error: "Server error" });
  }
};
