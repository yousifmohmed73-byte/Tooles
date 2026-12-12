
const ADMIN_UID = "fttLm2oUiSQWBZbBMh5I3oMJXBQ2";

function getExpiryDate(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const date = typeof value.toDate === "function"
    ? value.toDate()
    : new Date(value);

  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new Error("INVALID_SUBSCRIPTION_EXPIRY");
  }

  return date;
}

function getUserUsage(user) {
  return user.toolUsage &&
    typeof user.toolUsage === "object" &&
    !Array.isArray(user.toolUsage)
      ? user.toolUsage
      : {};
}

async function readAccess(transaction, admin, uid, toolId) {
  const db = admin.firestore();

  const userRef = db.collection("users").doc(uid);
  const toolRef = db.collection("tools").doc(toolId);
  const siteRef = db.collection("settings").doc("site");

  const [userSnapshot, toolSnapshot, siteSnapshot] =
    await Promise.all([
      transaction.get(userRef),
      transaction.get(toolRef),
      transaction.get(siteRef)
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

    return {
      userRef,
      toolRef,
      user,
      tool,
      type: "paid",
      used: credits,
      remaining: credits
    };
  }

  const usage = getUserUsage(user);
  const used = Number(usage[toolId] ?? 0);

  const limit = tool.freeUsageLimit !== undefined
    ? Number(tool.freeUsageLimit)
    : Number(user.freeUsageLimit ?? 5);

  if (!Number.isSafeInteger(used) || used < 0) {
    throw new Error("INVALID_USAGE");
  }

  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new Error("INVALID_FREE_LIMIT");
  }

  return {
    userRef,
    toolRef,
    user,
    tool,
    type: "free",
    used,
    limit,
    remaining: Math.max(0, limit - used)
  };
}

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

async function authorizeTool({
  admin,
  uid,
  toolId,
  consume = true
}) {
  validateRequest({ admin, uid, toolId });

  if (uid === ADMIN_UID) {
    return {
      allowed: true,
      role: "admin",
      usage: "admin",
      charged: false
    };
  }

  const db = admin.firestore();

  return db.runTransaction(async transaction => {
    const access = await readAccess(
      transaction,
      admin,
      uid,
      toolId
    );

    if (access.type === "paid") {
      if (consume && access.used < 1) {
        throw new Error("NO_CREDITS");
      }

      if (consume) {
        transaction.update(access.userRef, {
          credits: access.used - 1,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }

      return {
        allowed: true,
        role: "user",
        usage: "paid",
        charged: consume,
        remainingCredits: consume
          ? access.used - 1
          : access.used
      };
    }

    if (consume && access.used >= access.limit) {
      throw new Error("FREE_LIMIT_REACHED");
    }

    if (consume) {
      transaction.update(access.userRef, {
        toolUsage: {
          ...getUserUsage(access.user),
          [toolId]: access.used + 1
        },
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }

    return {
      allowed: true,
      role: "user",
      usage: "free",
      charged: consume,
      used: consume ? access.used + 1 : access.used,
      limit: access.limit,
      remaining: Math.max(
        0,
        access.limit - (consume ? access.used + 1 : access.used)
      )
    };
  });
}

/*
  حجز استخدام قبل تنفيذ الأدوات التي تعالج ملفات.
  إذا فشل التنفيذ، نسترد الرصيد أو الاستخدام.
*/
async function reserveTool({
  admin,
  uid,
  toolId
}) {
  validateRequest({ admin, uid, toolId });

  if (uid === ADMIN_UID) {
    return {
      reservationId: null,
      type: "admin",
      charged: false
    };
  }

  const db = admin.firestore();
  const reservationRef = db.collection("usageReservations").doc();

  const result = await db.runTransaction(async transaction => {
    const access = await readAccess(
      transaction,
      admin,
      uid,
      toolId
    );

    if (access.type === "paid") {
      if (access.used < 1) {
        throw new Error("NO_CREDITS");
      }

      transaction.update(access.userRef, {
        credits: access.used - 1,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });

    } else {
      if (access.used >= access.limit) {
        throw new Error("FREE_LIMIT_REACHED");
      }

      transaction.update(access.userRef, {
        toolUsage: {
          ...getUserUsage(access.user),
          [toolId]: access.used + 1
        },
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }

    transaction.create(reservationRef, {
      uid,
      toolId,
      type: access.type,
      status: "pending",
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });

    return {
      type: access.type,
      charged: true,
      remaining: access.type === "paid"
        ? access.used - 1
        : access.limit - access.used - 1
    };
  });

  return {
    reservationId: reservationRef.id,
    ...result
  };
}

/*
  تأكيد نجاح العملية بعد انتهاء التنفيذ.
*/
async function commitToolReservation({
  admin,
  uid,
  reservationId
}) {
  if (!reservationId) {
    return { committed: true, charged: false };
  }

  const db = admin.firestore();
  const reservationRef = db
    .collection("usageReservations")
    .doc(reservationId);

  await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(reservationRef);

    if (!snapshot.exists) {
      throw new Error("RESERVATION_NOT_FOUND");
    }

    const reservation = snapshot.data();

    if (reservation.uid !== uid) {
      throw new Error("RESERVATION_ACCESS_DENIED");
    }

    if (reservation.status !== "pending") {
      throw new Error("RESERVATION_ALREADY_PROCESSED");
    }

    transaction.update(reservationRef, {
      status: "committed",
      committedAt: admin.firestore.FieldValue.serverTimestamp()
    });
  });

  return { committed: true, charged: true };
}

/*
  استرداد الاستخدام مرة واحدة فقط عند فشل العملية.
*/
async function refundToolReservation({
  admin,
  uid,
  reservationId
}) {
  if (!reservationId) {
    return { refunded: false };
  }

  const db = admin.firestore();
  const reservationRef = db
    .collection("usageReservations")
    .doc(reservationId);

  await db.runTransaction(async transaction => {
    const reservationSnapshot =
      await transaction.get(reservationRef);

    if (!reservationSnapshot.exists) {
      throw new Error("RESERVATION_NOT_FOUND");
    }

    const reservation = reservationSnapshot.data();

    if (reservation.uid !== uid) {
      throw new Error("RESERVATION_ACCESS_DENIED");
    }

    if (reservation.status !== "pending") {
      return;
    }

    const userRef = db.collection("users").doc(uid);
    const userSnapshot = await transaction.get(userRef);

    if (!userSnapshot.exists) {
      throw new Error("USER_NOT_FOUND");
    }

    const user = userSnapshot.data();

    if (reservation.type === "paid") {
      const credits = Number(user.credits || 0);

      if (!Number.isSafeInteger(credits) || credits < 0) {
        throw new Error("INVALID_CREDITS");
      }

      transaction.update(userRef, {
        credits: credits + 1,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });

    } else {
      const usage = getUserUsage(user);
      const used = Number(usage[reservation.toolId] ?? 0);

      if (!Number.isSafeInteger(used) || used < 0) {
        throw new Error("INVALID_USAGE");
      }

      transaction.update(userRef, {
        toolUsage: {
          ...usage,
          [reservation.toolId]: Math.max(0, used - 1)
        },
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }

    transaction.update(reservationRef, {
      status: "refunded",
      refundedAt: admin.firestore.FieldValue.serverTimestamp()
    });
  });

  return { refunded: true };
}

module.exports = {
  authorizeTool,
  reserveTool,
  commitToolReservation,
  refundToolReservation,
  ADMIN_UID
};
