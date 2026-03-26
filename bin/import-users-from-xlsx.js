/* eslint-disable no-console */
// Usage:
//   node ./bin/import-users-from-xlsx.js --file ./user.xlsx
//
// Env:
//   MONGODB_URI=mongodb://localhost:27017/NNPTUD-C5
//   XLSX_SHEET=Sheet1 (optional; default: first sheet)
//   MAIL_HOST/MAIL_PORT/MAIL_SECURE/MAIL_USER/MAIL_PASS/MAIL_FROM (see utils/mailHandler.js)

const path = require("path");
const fs = require("fs");
const mongoose = require("mongoose");
const ExcelJS = require("exceljs");

// Load env vars from .env if present.
require("dotenv").config();

const userController = require("../controllers/users");
const userModel = require("../schemas/users");
const roleModel = require("../schemas/roles");
const { sendPasswordMail } = require("../utils/mailHandler");

function parseArgs(argv) {
  const args = { file: "./user.xlsx", dryRun: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--file" || a === "-f") {
      args.file = argv[i + 1];
      i++;
      continue;
    }
    if (a === "--dry-run") {
      args.dryRun = true;
      continue;
    }
  }
  return args;
}

function normalizeWinPath(p) {
  if (!p) return p;
  let s = String(p).trim();
  // Convert D:\26032026\user.xlsx -> /mnt/d/26032026/user.xlsx (WSL convention)
  if (process.platform !== "win32" && /^[dD]:[\\/]/.test(s)) {
    s = "/mnt/d/" + s.slice(3);
  }
  s = s.replace(/\\/g, "/");
  return s;
}

function cellToString(v) {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  // ExcelJS may return { richText: [...] }, { text: ... }, { hyperlink: ... }, etc.
  if (typeof v === "object") {
    if (typeof v.text === "string") return v.text;
    if (typeof v.result === "string") return v.result;
    if (typeof v.hyperlink === "string") return v.hyperlink;
    if (Array.isArray(v.richText)) {
      return v.richText.map((x) => x.text || "").join("");
    }
  }
  return String(v);
}

function normHeader(s) {
  return String(s || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "");
}

function genPassword16() {
  // 12 bytes -> 16 base64 chars; then make it URL-safe and slice to 16.
  const crypto = require("crypto");
  const b64 = crypto.randomBytes(12).toString("base64");
  const safe = b64.replace(/\+/g, "A").replace(/\//g, "B").replace(/=/g, "C");
  return safe.slice(0, 16);
}

function normalizeMongoUri(uri) {
  if (!uri) return uri;
  let s = String(uri).trim();
  s = s.replace(/^MONGODB_URI=/, "");
  s = s.replace(/^['"]|['"]$/g, "");
  return s.trim();
}

async function resolveUserRoleId() {
  const existing = await roleModel.findOne({ name: "user", isDeleted: false });
  if (existing) return existing._id;
  const created = new roleModel({ name: "user", description: "Default user role" });
  await created.save();
  return created._id;
}

async function main() {
  const args = parseArgs(process.argv);
  const file = normalizeWinPath(args.file);

  const absPath = path.isAbsolute(file) ? file : path.resolve(process.cwd(), file);
  if (!fs.existsSync(absPath)) {
    console.error(`File not found: ${absPath}`);
    process.exit(2);
  }

  const mongoUri = normalizeMongoUri(process.env.MONGODB_URI) || "mongodb://localhost:27017/NNPTUD-C5";
  await mongoose.connect(mongoUri);

  const roleId = await resolveUserRoleId();

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(absPath);

  const sheetName = process.env.XLSX_SHEET;
  const ws = sheetName ? wb.getWorksheet(sheetName) : wb.worksheets[0];
  if (!ws) {
    console.error(`Worksheet not found. XLSX_SHEET=${sheetName || "(first sheet)"} not available.`);
    process.exit(3);
  }

  const headerRow = ws.getRow(1);
  let usernameCol = null;
  let emailCol = null;
  for (let c = 1; c <= headerRow.cellCount; c++) {
    const h = normHeader(cellToString(headerRow.getCell(c).value));
    if (!h) continue;
    if (h === "username" || h === "user" || h === "tendangnhap") usernameCol = c;
    if (h === "email" || h === "mail" || h === "emailaddress") emailCol = c;
  }
  if (!usernameCol) usernameCol = 1;
  if (!emailCol) emailCol = 2;

  let created = 0;
  let skipped = 0;
  let mailSent = 0;
  let mailFailed = 0;
  let failed = 0;

  const seenUsername = new Set();
  const seenEmail = new Set();

  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const username = cellToString(row.getCell(usernameCol).value).trim();
    const emailRaw = cellToString(row.getCell(emailCol).value).trim();
    const email = emailRaw.toLowerCase();

    if (!username && !email) continue;
    if (!username || !email) {
      console.warn(`Row ${r}: missing username/email -> skip`);
      skipped++;
      continue;
    }

    if (seenUsername.has(username) || seenEmail.has(email)) {
      console.warn(`Row ${r}: duplicate in file (username/email) -> skip`);
      skipped++;
      continue;
    }
    seenUsername.add(username);
    seenEmail.add(email);

    const exists = await userModel.findOne({
      isDeleted: false,
      $or: [{ username }, { email }],
    });
    if (exists) {
      console.log(`Row ${r}: exists -> skip (${username}, ${email})`);
      skipped++;
      continue;
    }

    const password = genPassword16();
    try {
      if (!args.dryRun) {
        await userController.CreateAnUser(username, password, email, roleId, undefined, "", undefined, false, 0);
      }
      created++;

      if (!args.dryRun) {
        try {
          await sendPasswordMail(email, username, password);
          mailSent++;
        } catch (e) {
          mailFailed++;
          console.warn(`Row ${r}: created but failed to send mail (${email}): ${e.message}`);
        }
      }
    } catch (e) {
      failed++;
      console.error(`Row ${r}: failed to create user (${username}, ${email}): ${e.message}`);
    }
  }

  console.log("Import summary:", { created, skipped, failed, mailSent, mailFailed, dryRun: args.dryRun });
  await mongoose.disconnect();
}

main().catch(async (e) => {
  console.error(e);
  try {
    await mongoose.disconnect();
  } catch (_) {}
  process.exit(1);
});
