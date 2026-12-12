
const ADMIN_UID = "fttLm2oUiSQWBZbBMh5I3oMJXBQ2";

function getExpiryDate(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  if (typeof value.toDate === "function") {
    const date = value.toDate();

    if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
      throw new Error("INVALID_SUBSCRIPTION_EXPIRY");
    }

    return date;
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    throw new Error("INVALID_SUBSCRIPTION_EXPIRY");
  }

  return date;
}

async function authorizeTool({
  admin,
  uid,
  toolId,
  consume = true
}) {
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

  if (uid === ADMIN_UID) {
    return {
      allowed: true,
      role: "admin",
      usage: "admin",
      charged: false
    };
  }

  const db = admin.firestore();
  const userRef = db.collection("users").doc(uid);
  const toolRef = db.collection("tools").doc(toolId);

  return db.runTransaction(async transaction => {
    const userSnapshot = await transaction.get(userRef);
    const toolSnapshot = await transaction.get(toolRef);

    if (!userSnapshot.exists) {
      throw new Error("USER_NOT_FOUND");
    }

    if (!toolSnapshot.exists) {
      throw new Error("TOOL_NOT_FOUND");
    }

    const user = userSnapshot.data();
    const tool = toolSnapshot.data();

    if (user.blocked === true) {
      throw new Error("ACCOUNT_BLOCKED");
    }

    if (tool.enabled !== true) {
      throw new Error("TOOL_DISABLED");
    }

    if (tool.isPaid === true) {
      const expiry = getExpiryDate(user.subscriptionExpiresAt);

      const subscriptionActive =
        user.subscriptionStatus === "active" &&
        (!expiry || expiry.getTime() > Date.now());

      if (!subscriptionActive) {
        throw new Error("SUBSCRIPTION_REQUIRED");
      }

      const credits = Number(user.credits || 0);

      if (!Number.isSafeInteger(credits) || credits < 0) {
        throw new Error("INVALID_CREDITS");
      }

      if (consume && credits < 1) {
        throw new Error("NO_CREDITS");
      }

      if (consume) {
        transaction.update(userRef, {
          credits: credits - 1,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }

      return {
        allowed: true,
        role: "user",
        usage: "paid",
        charged: consume,
        remainingCredits: consume ? credits - 1 : credits
      };
    }

    const usage =
      user.toolUsage &&
      typeof user.toolUsage === "object" &&
      !Array.isArray(user.toolUsage)
        ? user.toolUsage
        : {};

    const usedValue = usage[toolId] ?? 0;
    const used = Number(usedValue);

    if (!Number.isSafeInteger(used) || used < 0) {
      throw new Error("INVALID_USAGE");
    }

    const configuredLimit =
      tool.freeUsageLimit !== undefined
        ? Number(tool.freeUsageLimit)
        : Number(user.freeUsageLimit ?? 5);

    if (
      !Number.isSafeInteger(configuredLimit) ||
      configuredLimit < 0
    ) {
      throw new Error("INVALID_FREE_LIMIT");
    }

    if (consume && used >= configuredLimit) {
      throw new Error("FREE_LIMIT_REACHED");
    }

    if (consume) {
      transaction.update(userRef, {
        toolUsage: {
          ...usage,
          [toolId]: used + 1
        },
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }

    return {
      allowed: true,
      role: "user",
      usage: "free",
      charged: consume,
      used: consume ? used + 1 : used,
      limit: configuredLimit,
      remaining: Math.max(
        0,
        configuredLimit - (consume ? used + 1 : used)
      )
    };
  });
}

module.exports = {
  authorizeTool,
  ADMIN_UID
};
