import { google } from "googleapis";

const MAX_CHANGES = 100;
const MAX_QUANTITY = 1000;

function badRequest(res, message) {
  return res.status(400).json({ success: false, message });
}

function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0 && value <= MAX_QUANTITY;
}

function isValidDate(value) {
  if (!/^\d{2}-\d{2}-\d{4}$/.test(value || "")) return false;
  const [day, month, year] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function normalizeDeductions(input) {
  if (!input) return [];

  const entries = Array.isArray(input)
    ? input.map((item) => [item?.batchId, item?.quantity])
    : Object.entries(input);

  return entries.map(([batchId, quantity]) => ({
    batchId: String(batchId || "").trim(),
    quantity: Number(quantity),
  }));
}

function normalizeAdditions(input) {
  if (!input) return [];
  if (!Array.isArray(input)) return null;

  return input.map((item) => ({
    clientId: String(item?.clientId || ""),
    goodsId: String(item?.goodsId || item?.itemTypeId || "").trim(),
    quantity: Number(item?.quantity),
    unitPrice: Number(item?.unitPrice),
    purchaseLocation: String(item?.purchaseLocation || "").trim(),
    purchaseDate: String(item?.purchaseDate || "").trim(),
    expirationDate: String(item?.expirationDate || "").trim(),
  }));
}

function hongKongTimestamp() {
  // Match the existing ActionLog timestamp format.
  return new Date()
    .toLocaleString("zh-HK", {
      timeZone: "Asia/Hong_Kong",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
    })
    .replace(/\//g, "-")
    .replace(",", "");
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, message: "Method not allowed" });
  }

  const {
    GOOGLE_CLIENT_EMAIL,
    GOOGLE_PRIVATE_KEY,
    GOOGLE_SHEET_ID,
  } = process.env;

  if (!GOOGLE_CLIENT_EMAIL || !GOOGLE_PRIVATE_KEY || !GOOGLE_SHEET_ID) {
    console.error("Missing Google Sheets environment variables");
    return res.status(500).json({ success: false, message: "Server configuration error" });
  }

  const requestId = String(req.body?.requestId || "").trim();
  const deductions = normalizeDeductions(req.body?.deductions);
  const additions = normalizeAdditions(req.body?.additions);

  if (!requestId || requestId.length > 100) {
    return badRequest(res, "Missing or invalid requestId");
  }
  if (!additions) {
    return badRequest(res, "additions must be an array");
  }
  if (deductions.length + additions.length === 0) {
    return badRequest(res, "No changes supplied");
  }
  if (deductions.length + additions.length > MAX_CHANGES) {
    return badRequest(res, "Too many changes in one request");
  }

  const deductionIds = new Set();
  for (const deduction of deductions) {
    if (!deduction.batchId || !isPositiveInteger(deduction.quantity)) {
      return badRequest(res, "Invalid deduction");
    }
    if (deductionIds.has(deduction.batchId)) {
      return badRequest(res, `Duplicate deduction for batch ${deduction.batchId}`);
    }
    deductionIds.add(deduction.batchId);
  }

  for (const addition of additions) {
    if (!addition.goodsId || !isPositiveInteger(addition.quantity)) {
      return badRequest(res, "Invalid addition quantity or goodsId");
    }
    if (!Number.isFinite(addition.unitPrice) || addition.unitPrice < 0) {
      return badRequest(res, "Invalid unit price");
    }
    if (!addition.purchaseLocation) {
      return badRequest(res, "Purchase location is required");
    }
    if (!isValidDate(addition.purchaseDate)) {
      return badRequest(res, "Purchase date must use DD-MM-YYYY");
    }
    if (addition.expirationDate && !isValidDate(addition.expirationDate)) {
      return badRequest(res, "Expiration date must use DD-MM-YYYY");
    }
  }

  try {
    const auth = new google.auth.JWT({
      email: GOOGLE_CLIENT_EMAIL,
      key: GOOGLE_PRIVATE_KEY.replace(/\\n/g, "\n"),
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    });

    const sheets = google.sheets({ version: "v4", auth });

    const readResponse = await sheets.spreadsheets.values.batchGet({
      spreadsheetId: GOOGLE_SHEET_ID,
      ranges: [
        "HouseInventory!A2:I",
        "GoodsID!A2:C",
        "Location!A2:A",
        "ActionLog!G2:G",
      ],
    });

    const [inventoryRange, goodsRange, locationRange, requestRange] =
      readResponse.data.valueRanges || [];

    const inventoryRows = inventoryRange?.values || [];
    const goodsRows = goodsRange?.values || [];
    const locationRows = locationRange?.values || [];
    const processedRequestIds = new Set(
      (requestRange?.values || []).flat().map((value) => String(value))
    );

    if (processedRequestIds.has(requestId)) {
      return res.status(200).json({
        success: true,
        duplicate: true,
        message: "This request has already been applied",
      });
    }

    const goodsById = new Map(
      goodsRows.map((row) => [
        String(row[0] || "").trim(),
        { id: String(row[0] || "").trim(), type: row[1] || "", name: row[2] || "" },
      ])
    );

    const allowedLocations = new Set(
      locationRows.map((row) => String(row[0] || "").trim()).filter(Boolean)
    );

    for (const addition of additions) {
      if (!goodsById.has(addition.goodsId)) {
        return badRequest(res, `Unknown goodsId: ${addition.goodsId}`);
      }
      if (
        allowedLocations.size > 0 &&
        !allowedLocations.has(addition.purchaseLocation)
      ) {
        return badRequest(res, `Unknown purchase location: ${addition.purchaseLocation}`);
      }
    }

    const batchById = new Map();
    let maxBatchId = 0;

    inventoryRows.forEach((row, index) => {
      const batchId = String(row[0] || "").trim();
      if (!batchId) return;

      const numericId = Number.parseInt(batchId, 10);
      if (Number.isFinite(numericId)) {
        maxBatchId = Math.max(maxBatchId, numericId);
      }

      batchById.set(batchId, {
        rowNumber: index + 2,
        id: batchId,
        goodsId: String(row[1] || "").trim(),
        itemType: row[2] || "",
        itemName: row[3] || "",
        quantity: Number.parseInt(row[4], 10) || 0,
      });
    });

    const deductionUpdates = [];
    const updatedBatches = [];

    for (const deduction of deductions) {
      const batch = batchById.get(deduction.batchId);
      if (!batch) {
        return badRequest(res, `Unknown batchId: ${deduction.batchId}`);
      }
      if (deduction.quantity > batch.quantity) {
        return res.status(409).json({
          success: false,
          message: `Insufficient stock for batch ${deduction.batchId}`,
          batchId: deduction.batchId,
          availableQuantity: batch.quantity,
        });
      }

      const newQuantity = batch.quantity - deduction.quantity;
      deductionUpdates.push({
        range: `HouseInventory!E${batch.rowNumber}:E${batch.rowNumber}`,
        values: [[newQuantity]],
      });
      updatedBatches.push({
        ...batch,
        quantity: newQuantity,
        deductedQuantity: deduction.quantity,
      });
    }

    const addedBatches = additions.map((addition, index) => {
      const goods = goodsById.get(addition.goodsId);
      const batchId = String(maxBatchId + index + 1).padStart(6, "0");

      return {
        clientId: addition.clientId,
        id: batchId,
        goodsId: goods.id,
        itemType: goods.type,
        itemName: goods.name,
        quantity: addition.quantity,
        unitPrice: addition.unitPrice,
        purchaseLocation: addition.purchaseLocation,
        purchaseDate: addition.purchaseDate,
        expirationDate: addition.expirationDate,
      };
    });

    const newInventoryRows = addedBatches.map((batch) => [
      batch.id,
      batch.goodsId,
      batch.itemType,
      batch.itemName,
      batch.quantity,
      batch.unitPrice,
      batch.purchaseLocation,
      batch.purchaseDate,
      batch.expirationDate,
    ]);

    // Add new purchase batches first. Each row keeps its own shop, price and expiry.
    if (newInventoryRows.length > 0) {
      await sheets.spreadsheets.values.append({
        spreadsheetId: GOOGLE_SHEET_ID,
        range: "HouseInventory!A2:I",
        valueInputOption: "RAW",
        insertDataOption: "INSERT_ROWS",
        requestBody: { values: newInventoryRows },
      });
    }

    // Update all deducted batch quantities in one Sheets request.
    if (deductionUpdates.length > 0) {
      await sheets.spreadsheets.values.batchUpdate({
        spreadsheetId: GOOGLE_SHEET_ID,
        requestBody: {
          valueInputOption: "RAW",
          data: deductionUpdates,
        },
      });
    }

    const timestamp = hongKongTimestamp();
    const logRows = [
      ...updatedBatches.map((batch) => [
        timestamp,
        "扣減(消耗)",
        batch.goodsId,
        batch.itemName,
        batch.deductedQuantity,
        batch.quantity,
        requestId,
      ]),
      ...addedBatches.map((batch) => [
        timestamp,
        "新增物品",
        batch.goodsId,
        batch.itemName,
        batch.quantity,
        batch.quantity,
        requestId,
      ]),
    ];

    // Column G stores requestId so a repeated submit can be detected.
    await sheets.spreadsheets.values.append({
      spreadsheetId: GOOGLE_SHEET_ID,
      range: "ActionLog!A2:G",
      valueInputOption: "RAW",
      insertDataOption: "INSERT_ROWS",
      requestBody: { values: logRows },
    });

    return res.status(200).json({
      success: true,
      duplicate: false,
      updatedBatches,
      addedBatches,
    });
  } catch (error) {
    console.error("Error applying inventory changes:", error);
    return res.status(500).json({
      success: false,
      message: "Server error while applying inventory changes",
    });
  }
}
