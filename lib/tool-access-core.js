
const ADMIN_UID = "fttLm2oUiSQWBZbBMh5I3oMJXBQ2";

function validateRequest({ admin, uid, toolId }) {
  if (!admin || !admin.firestore) {
    throw new Error("FIREBASE_ADMIN_REQUIRED");
  }

  if (typeof uid !== "string" || !uid) {
    throw new Error("INVALID_USER");
  }

  if (
    typeof toolId !== "string" ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(toolId)
  ) {
    throw new Error("INVALID_TOOL_ID");
  }
}

async function authorizeTool({ admin, uid, toolId }) {
  validateRequest({ admin, uid, toolId });

  const db = admin.firestore();

  if (uid === ADMIN_UID) {
    return {
      allowed: true,
      role: "admin",
      usage: "unlimited",
      charged: false
    };
  }

  const [userSnapshot, toolSnapshot, siteSnapshot] =
    await Promise.all([
      db.collection("users").doc(uid).get(),
      db.collection("tools").doc(toolId).get(),
      db.collection("settings").doc("site").get()
    ]);

  if (!userSnapshot.exists) {
    throw new Error("USER_NOT_FOUND");
  }

  if (!toolSnapshot.exists) {
    throw new Error("TOOL_NOT_FOUND");
  }

  const user = userSnapshot.data();
  const tool = toolSnapshot.data();
  const site = siteSnapshot.exists ? siteSnapshot.data() : {};

  if (user.blocked === true) {
    throw new Error("ACCOUNT_BLOCKED");
  }

  if (site.siteEnabled === false) {
    throw new Error("SITE_CLOSED");
  }

  if (tool.enabled !== true) {
    throw new Error("TOOL_DISABLED");
  }

  return {
    allowed: true,
    role: "user",
    usage: "unlimited",
    charged: false,
    remaining: null,
    remainingCredits: null
  };
}

// لا يتم حجز أو خصم أي نقاط أو رصيد.
async function reserveTool({ admin, uid, toolId }) {
  await authorizeTool({ admin, uid, toolId });

  return {
    reservationId: null,
    type: "unlimited",
    charged: false,
    remaining: null
  };
}

// لا يوجد خصم يحتاج إلى تأكيد.
async function commitToolReservation() {
  return {
    committed: true,
    charged: false
  };
}

// لا يوجد خصم يحتاج إلى استرداد.
async function refundToolReservation() {
  return {
    refunded: false,
    charged: false
  };
}

module.exports = {
  authorizeTool,
  reserveTool,
  commitToolReservation,
  refundToolReservation,
  ADMIN_UID
};
