// pages/api/upload-image.js
// Receives JSON from the new HomePage:
//   { goodsId, filename, contentType, imageBase64 }
// The image is already cropped 4:3 + compressed to 800x600 WebP in the
// browser when possible. Multipart remains as a fallback parser.
// Stores the file, then writes the public URL to GoodsID column D and
// returns { success: true, imageUrl }.
//
// Chosen storage: Google Drive.
//   IMAGE_STORAGE=drive  -> Google Drive  (needs GOOGLE_DRIVE_FOLDER_ID,
//                                          folder shared with the service
//                                          account as Editor)
// If IMAGE_STORAGE is unset, Drive is used. Blob remains available only
// when IMAGE_STORAGE=blob is set explicitly.
//
// Sheets env vars (either naming style is accepted):
//   GOOGLE_SHEETS_CLIENT_EMAIL or GOOGLE_CLIENT_EMAIL
//   GOOGLE_SHEETS_PRIVATE_KEY or GOOGLE_PRIVATE_KEY
//   GOOGLE_SHEET_ID
// Sheet change needed first: GoodsID!D1 = imageUrl
//
// NOTE: no login check yet, same as the existing APIs.

import { google } from "googleapis";
import { Readable } from "node:stream";

// We parse the multipart body ourselves, so Next/Vercel must not.
export const config = { api: { bodyParser: false } };

const MAX_BYTES = 4 * 1024 * 1024; // browser sends ~50-150KB WebP; 4MB is generous
const ALLOWED_TYPES = new Set([
  "image/webp",
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/heic",
  "image/heif",
]);

function badRequest(res, message) {
  return res.status(400).json({ success: false, message });
}

// Minimal multipart/form-data parser: enough for one text field + one file,
// no extra dependency (formidable/busboy) needed.
async function parseMultipart(req) {
  // Preferred path: JSON + base64 from the new HomePage. Plain Vercel
  // Node functions parse JSON into req.body reliably, whereas multipart
  // raw streams arrived empty under `vercel dev` in testing.
  let jsonBody = null;
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
    jsonBody = req.body;
  } else if (typeof req.body === "string" && req.body.trim().startsWith("{")) {
    try {
      jsonBody = JSON.parse(req.body);
    } catch {
      jsonBody = null;
    }
  }
  if (jsonBody?.imageBase64) {
    const data = Buffer.from(String(jsonBody.imageBase64), "base64");
    return {
      fields: { goodsId: String(jsonBody.goodsId || "").trim() },
      file: {
        field: "image",
        filename: String(jsonBody.filename || "image.webp"),
        contentType: String(jsonBody.contentType || "image/webp").toLowerCase(),
        data,
      },
      debug: { version: "upload-json-v4", bodyLength: data.length },
    };
  }

  const contentType = req.headers["content-type"] || "";
  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/);
  if (!boundaryMatch) throw new Error("Missing multipart boundary");
  const boundary = Buffer.from(`--${boundaryMatch[1] || boundaryMatch[2]}`);

  // Plain Vercel Node functions may expose the raw body as req.body
  // (Buffer/string) instead of leaving it readable as a stream. Support
  // both, otherwise the stream can appear empty and fields are lost.
  let body;
  if (Buffer.isBuffer(req.body)) {
    body = req.body;
  } else if (typeof req.body === "string") {
    body = Buffer.from(req.body, "binary");
  } else if (req.body instanceof Uint8Array) {
    body = Buffer.from(req.body);
  } else {
    // In some Vercel runtimes req.body itself is the readable stream,
    // while req has already been consumed by the body parser.
    const source =
      req.body && typeof req.body[Symbol.asyncIterator] === "function"
        ? req.body
        : req;
    const chunks = [];
    let total = 0;
    for await (const chunk of source) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buffer.length;
      if (total > MAX_BYTES + 64 * 1024) throw new Error("Upload too large");
      chunks.push(buffer);
    }
    body = Buffer.concat(chunks);
  }
  if (body.length > MAX_BYTES + 64 * 1024) throw new Error("Upload too large");

  const fields = {};
  let file = null;
  let start = body.indexOf(boundary);
  while (start !== -1) {
    const partStart = start + boundary.length;
    if (body[partStart] === 45 && body[partStart + 1] === 45) break; // "--" = end
    const headerEnd = body.indexOf("\r\n\r\n", partStart);
    if (headerEnd === -1) break;
    const headers = body.subarray(partStart, headerEnd).toString("utf8");
    const dataStart = headerEnd + 4;
    const next = body.indexOf(boundary, dataStart);
    if (next === -1) break;
    // Data ends with CRLF before the next boundary.
    const data = body.subarray(dataStart, Math.max(dataStart, next - 2));

    const name = headers.match(/name="([^"]+)"/)?.[1];
    const filename = headers.match(/filename="([^"]*)"/)?.[1];
    const type = headers.match(/content-type:\s*([^\r\n]+)/i)?.[1]?.trim().toLowerCase();
    if (name && filename) {
      file = { field: name, filename, contentType: type || "application/octet-stream", data };
    } else if (name) {
      fields[name] = data.toString("utf8").trim();
    }
    start = next;
  }
  return {
    fields,
    file,
    debug: {
      version: "upload-debug-v3",
      contentType,
      bodyLength: body.length,
      bodyType: Buffer.isBuffer(req.body)
        ? "buffer"
        : typeof req.body,
      fieldNames: Object.keys(fields),
      fileField: file?.field || null,
      fileSize: file?.data?.length || 0,
    },
  };
}

function extensionFor(contentType) {
  return {
    "image/webp": "webp",
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/gif": "gif",
    "image/heic": "heic",
    "image/heif": "heif",
  }[contentType] || "img";
}

async function uploadToBlob(goodsId, file) {
  // Dynamic import: only needed when Blob is the chosen storage.
  const { put } = await import("@vercel/blob");
  const pathname = `items/${goodsId}-${Date.now()}.${extensionFor(file.contentType)}`;
  const blob = await put(pathname, file.data, {
    access: "public",
    contentType: file.contentType,
    addRandomSuffix: false,
  });
  return blob.url;
}

async function uploadToDrive(auth, goodsId, file) {
  const folderId = process.env.GOOGLE_DRIVE_FOLDER_ID;
  if (!folderId) throw new Error("GOOGLE_DRIVE_FOLDER_ID is not set");
  const drive = google.drive({ version: "v3", auth });

  const created = await drive.files.create({
    requestBody: {
      name: `${goodsId}-${Date.now()}.${extensionFor(file.contentType)}`,
      parents: [folderId],
    },
    media: { mimeType: file.contentType, body: Readable.from(file.data) },
    fields: "id",
  });
  const fileId = created.data.id;

  // The inventory page loads images without login, so the file must be
  // readable by anyone with the link (same visibility as the site today).
  await drive.permissions.create({
    fileId,
    requestBody: { role: "reader", type: "anyone" },
  });

  // Thumbnail endpoint serves a resized image and works as an <img> src.
  return `https://drive.google.com/thumbnail?id=${fileId}&sz=w800`;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, message: "Method not allowed" });
  }

  const GOOGLE_CLIENT_EMAIL =
    process.env.GOOGLE_SHEETS_CLIENT_EMAIL || process.env.GOOGLE_CLIENT_EMAIL;
  const GOOGLE_PRIVATE_KEY =
    process.env.GOOGLE_SHEETS_PRIVATE_KEY || process.env.GOOGLE_PRIVATE_KEY;
  const { GOOGLE_SHEET_ID } = process.env;
  if (!GOOGLE_CLIENT_EMAIL || !GOOGLE_PRIVATE_KEY || !GOOGLE_SHEET_ID) {
    console.error("Missing Google Sheets environment variables");
    return res.status(500).json({ success: false, message: "Server configuration error" });
  }

  let fields;
  let file;
  let debug;
  try {
    ({ fields, file, debug } = await parseMultipart(req));
  } catch (error) {
    return badRequest(res, error.message || "Invalid upload");
  }

  const goodsId = String(
    fields.goodsId || req.body?.goodsId || req.query?.goodsId || "",
  ).trim();
  if (!goodsId) {
    console.error("Upload parse debug:", debug);
    return badRequest(res, `Missing goodsId ${JSON.stringify(debug)}`);
  }
  if (!file || file.data.length === 0) return badRequest(res, "Missing image file");
  if (file.data.length > MAX_BYTES) return badRequest(res, "Image too large (max 4MB)");
  if (!ALLOWED_TYPES.has(file.contentType)) {
    return badRequest(res, `Unsupported image type: ${file.contentType}`);
  }

  try {
    const auth = new google.auth.JWT({
      email: GOOGLE_CLIENT_EMAIL,
      key: GOOGLE_PRIVATE_KEY.replace(/\\n/g, "\n"),
      scopes: [
        "https://www.googleapis.com/auth/spreadsheets",
        "https://www.googleapis.com/auth/drive.file",
      ],
    });
    const sheets = google.sheets({ version: "v4", auth });

    // Confirm the item exists before storing anything.
    const read = await sheets.spreadsheets.values.get({
      spreadsheetId: GOOGLE_SHEET_ID,
      range: "GoodsID!A2:A",
    });
    const ids = (read.data.values || []).map((row) => String(row[0] || "").trim());
    const index = ids.indexOf(goodsId);
    if (index === -1) return badRequest(res, `Unknown goodsId: ${goodsId}`);

    const storage = (process.env.IMAGE_STORAGE || "drive").toLowerCase();
    if (!["drive", "blob"].includes(storage)) {
      throw new Error(`Unsupported IMAGE_STORAGE: ${storage}`);
    }

    const imageUrl =
      storage === "blob"
        ? await uploadToBlob(goodsId, file)
        : await uploadToDrive(auth, goodsId, file);

    await sheets.spreadsheets.values.update({
      spreadsheetId: GOOGLE_SHEET_ID,
      range: `GoodsID!D${index + 2}:D${index + 2}`,
      valueInputOption: "RAW",
      requestBody: { values: [[imageUrl]] },
    });

    return res.status(200).json({ success: true, goodsId, imageUrl, storage });
  } catch (error) {
    console.error("Error in upload-image:", error);
    return res.status(500).json({ success: false, message: "Server error while uploading image" });
  }
}
