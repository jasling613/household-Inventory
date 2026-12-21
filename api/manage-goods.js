// pages/api/manage-goods.js  (or app/api/manage-goods/route.js adapted)
// Handles the "⚙ 管理" drawer actions from the new HomePage:
//   { action: "update-image", goodsId, imageUrl }  -> writes GoodsID column D
//   { action: "create-goods", type, name, imageUrl } -> appends GoodsID row, auto ID
//   { action: "add-location", location }           -> appends Location row (deduped)
//
// Uses the same env vars as apply-changes.js:
//   GOOGLE_CLIENT_EMAIL, GOOGLE_PRIVATE_KEY, GOOGLE_SHEET_ID
// Sheet change needed first: GoodsID!D1 = imageUrl
//
// NOTE: no login check yet, same as the existing APIs. Add the
// remember-this-device check here (and in apply-changes / upload-image)
// before treating the site as private.

import { google } from "googleapis";

const MAX_TEXT = 100;

function badRequest(res, message) {
  return res.status(400).json({ success: false, message });
}

function cleanText(value) {
  return String(value ?? "").trim().slice(0, MAX_TEXT);
}

function isValidImageUrl(value) {
  if (!value) return true; // empty = remove image
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

// Preserve whatever ID style already exists in GoodsID column A:
//   "0007" -> "0008"   "G007" -> "G008"   mixed/unknown -> max numeric + 1
function nextGoodsId(existingIds) {
  let best = null; // { prefix, number, width }
  for (const raw of existingIds) {
    const match = String(raw || "").trim().match(/^(.*?)(\d+)$/);
    if (!match) continue;
    const candidate = {
      prefix: match[1],
      number: Number.parseInt(match[2], 10),
      width: match[2].length,
    };
    if (!best || candidate.number > best.number) best = candidate;
  }
  if (!best) return "0001";
  return best.prefix + String(best.number + 1).padStart(best.width, "0");
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, message: "Method not allowed" });
  }

  const { GOOGLE_CLIENT_EMAIL, GOOGLE_PRIVATE_KEY, GOOGLE_SHEET_ID } = process.env;
  if (!GOOGLE_CLIENT_EMAIL || !GOOGLE_PRIVATE_KEY || !GOOGLE_SHEET_ID) {
    console.error("Missing Google Sheets environment variables");
    return res.status(500).json({ success: false, message: "Server configuration error" });
  }

  const action = cleanText(req.body?.action);

  try {
    const auth = new google.auth.JWT({
      email: GOOGLE_CLIENT_EMAIL,
      key: GOOGLE_PRIVATE_KEY.replace(/\\n/g, "\n"),
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    });
    const sheets = google.sheets({ version: "v4", auth });

    if (action === "update-image") {
      const goodsId = cleanText(req.body?.goodsId);
      const imageUrl = String(req.body?.imageUrl ?? "").trim();
      if (!goodsId) return badRequest(res, "Missing goodsId");
      if (!isValidImageUrl(imageUrl)) return badRequest(res, "Invalid imageUrl");

      const read = await sheets.spreadsheets.values.get({
        spreadsheetId: GOOGLE_SHEET_ID,
        range: "GoodsID!A2:A",
      });
      const ids = (read.data.values || []).map((row) => String(row[0] || "").trim());
      const index = ids.indexOf(goodsId);
      if (index === -1) return badRequest(res, `Unknown goodsId: ${goodsId}`);

      await sheets.spreadsheets.values.update({
        spreadsheetId: GOOGLE_SHEET_ID,
        range: `GoodsID!D${index + 2}:D${index + 2}`,
        valueInputOption: "RAW",
        requestBody: { values: [[imageUrl]] },
      });
      return res.status(200).json({ success: true, goodsId, imageUrl });
    }

    if (action === "create-goods") {
      const type = cleanText(req.body?.type);
      const name = cleanText(req.body?.name);
      const imageUrl = String(req.body?.imageUrl ?? "").trim();
      if (!type || !name) return badRequest(res, "type and name are required");
      if (!isValidImageUrl(imageUrl)) return badRequest(res, "Invalid imageUrl");

      const read = await sheets.spreadsheets.values.get({
        spreadsheetId: GOOGLE_SHEET_ID,
        range: "GoodsID!A2:D",
      });
      const rows = read.data.values || [];
      const duplicate = rows.find(
        (row) =>
          String(row[1] || "").trim() === type &&
          String(row[2] || "").trim() === name,
      );
      if (duplicate) {
        return res.status(409).json({
          success: false,
          message: `「${type} / ${name}」已經存在`,
          goods: {
            id: String(duplicate[0] || "").trim(),
            type: duplicate[1] || "",
            name: duplicate[2] || "",
            imageUrl: duplicate[3] || "",
          },
        });
      }

      const goods = { id: nextGoodsId(rows.map((row) => row[0])), type, name, imageUrl };
      await sheets.spreadsheets.values.append({
        spreadsheetId: GOOGLE_SHEET_ID,
        range: "GoodsID!A2:D",
        valueInputOption: "RAW",
        insertDataOption: "INSERT_ROWS",
        requestBody: { values: [[goods.id, goods.type, goods.name, goods.imageUrl]] },
      });
      return res.status(200).json({ success: true, goods });
    }

    if (action === "add-location") {
      const location = cleanText(req.body?.location);
      if (!location) return badRequest(res, "Missing location");

      const read = await sheets.spreadsheets.values.get({
        spreadsheetId: GOOGLE_SHEET_ID,
        range: "Location!A2:A",
      });
      const existing = (read.data.values || []).map((row) => String(row[0] || "").trim());
      if (!existing.includes(location)) {
        await sheets.spreadsheets.values.append({
          spreadsheetId: GOOGLE_SHEET_ID,
          range: "Location!A2:A",
          valueInputOption: "RAW",
          insertDataOption: "INSERT_ROWS",
          requestBody: { values: [[location]] },
        });
      }
      return res.status(200).json({ success: true, location });
    }

    return badRequest(res, `Unknown action: ${action || "(empty)"}`);
  } catch (error) {
    console.error("Error in manage-goods:", error);
    return res.status(500).json({ success: false, message: "Server error in manage-goods" });
  }
}
