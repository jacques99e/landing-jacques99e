#!/usr/bin/env node
/**
 * Envoie les messages pilotes (email Resend + lien WhatsApp si numéro connu).
 * Usage: node scripts/pilot-send.mjs outreach
 */
import { execSync } from "child_process";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(SCRIPTS, "..");
const WAZO =
  process.env.WAZO_APP_DIR?.trim() ||
  path.join(ROOT, "..", "jacques99e");
const GUIDE = "https://wazo-digital.com/guide-pilote";
const APP = "https://app.wazo-digital.com";

function loadEnv() {
  const out = {};
  for (const file of [path.join(WAZO, ".env.local"), path.join(ROOT, ".env.local")]) {
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const i = t.indexOf("=");
      if (i === -1) continue;
      const v = t.slice(i + 1).trim().replace(/^["']|["']$/g, "");
      if (v) out[t.slice(0, i).trim()] = v;
    }
  }
  return out;
}

function waLink(phone, text) {
  let digits = String(phone || "").replace(/\D/g, "");
  if (digits.length === 8) digits = `228${digits}`;
  if (digits.length === 9 && digits.startsWith("7")) digits = `221${digits}`;
  if (digits.length === 10 && digits.startsWith("0")) digits = `233${digits.slice(1)}`;
  const base = digits ? `https://wa.me/${digits}` : "";
  return base ? `${base}?text=${encodeURIComponent(text)}` : "";
}

function plainText(text) {
  return text.replace(/\*/g, "");
}

function toHtml(text) {
  return plainText(text)
    .split("\n")
    .map((line) => {
      const escaped = line
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
      if (!escaped.trim()) return "<br>";
      const linked = escaped.replace(
        /(https?:\/\/[^\s<]+)/g,
        '<a href="$1">$1</a>'
      );
      return `<p style="margin:0 0 8px;font-family:sans-serif;font-size:15px;line-height:1.5">${linked}</p>`;
    })
    .join("\n");
}

async function sendEmail(env, to, subject, text) {
  const key = env.RESEND_API_KEY?.trim();
  const from =
    env.REPORT_EMAIL_FROM?.trim() || "Wazo Digital <onboarding@wazo-digital.com>";
  if (!key) {
    return { ok: false, error: "RESEND_API_KEY manquant" };
  }

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [to],
      subject,
      text: plainText(text),
      html: `<div style="max-width:560px;padding:16px">${toHtml(text)}</div>`,
    }),
  });

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { ok: false, error: body.message || body.error || res.statusText };
  }
  return { ok: true, id: body.id };
}

function openUrl(url) {
  if (process.platform === "win32") {
    execSync(`start "" "${url.replace(/"/g, '\\"')}"`, { stdio: "ignore", shell: true });
  } else if (process.platform === "darwin") {
    execSync(`open "${url.replace(/"/g, '\\"')}"`, { stdio: "ignore" });
  } else {
    execSync(`xdg-open "${url.replace(/"/g, '\\"')}"`, { stdio: "ignore" });
  }
}

function captureOutreach(mode = "outreach", slugs = []) {
  const args = ["scripts/pilot-actions.mjs", mode, ...slugs];
  return execSync(`node ${args.map((a) => `"${a}"`).join(" ")}`, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  });
}

function incompleteSlugs() {
  const contactsPath = path.join(SCRIPTS, "pilot-contacts.json");
  if (!fs.existsSync(contactsPath)) return [];
  const data = JSON.parse(fs.readFileSync(contactsPath, "utf8"));
  return (data.pilots || [])
    .filter((p) => p.status !== "completed" && p.storeSlug)
    .map((p) => String(p.storeSlug).toLowerCase());
}

function parseBlocks(output) {
  const blocks = [];
  const parts = output.split(/^## /m).slice(1);
  for (const part of parts) {
    const header = part.split("\n")[0] || "";
    const modeMatch = header.match(/\[(welcome|relance)\]/);
    const slugMatch = header.match(/\(([^)]+)\)/);
    const emailLine = part.match(/tel:\s*([^·]*)\s*·\s*email:\s*(\S+)/);
    const phoneRaw = emailLine?.[1]?.trim() || "";
    const emailRaw = emailLine?.[2]?.trim() || "";
    const messageStart = part.indexOf("Bonjour");
    const messageEnd = part.indexOf("\n\nWhatsApp");
    if (messageStart === -1 || messageEnd === -1) continue;
    const text = part.slice(messageStart, messageEnd).trim();
    const email = emailRaw && emailRaw !== "—" ? emailRaw : "";
    const phone = phoneRaw && phoneRaw !== "—" ? phoneRaw : "";
    blocks.push({
      header: header.trim(),
      mode: modeMatch?.[1] || "relance",
      slug: slugMatch?.[1]?.trim(),
      email,
      phone,
      text,
    });
  }
  return blocks;
}

async function main() {
  const modeArg = (process.argv[2] || "outreach").trim();
  const mode = modeArg === "relance" || modeArg === "incomplete" ? "relance" : "outreach";
  const requestedSlugs = process.argv.slice(3).map((s) => s.trim().toLowerCase()).filter(Boolean);
  const slugs =
    mode === "relance"
      ? requestedSlugs.length
        ? requestedSlugs
        : incompleteSlugs()
      : requestedSlugs;

  if (mode === "relance" && !slugs.length) {
    console.log("Aucun pilote non terminé à relancer.");
    return;
  }

  console.log(
    mode === "relance"
      ? `Cibles (non terminés): ${slugs.join(", ")}\n`
      : "Mode outreach (accueil + relance)\n"
  );

  const output = captureOutreach(mode, slugs);
  const blocks = parseBlocks(output);
  if (!blocks.length) {
    console.error("Aucun message à envoyer.");
    process.exit(1);
  }

  const env = loadEnv();
  console.log(`=== Envoi pilotes (${blocks.length}) ===\n`);

  const sent = [];
  for (const block of blocks) {
    console.log(`## ${block.header}`);
    const subject =
      block.mode === "welcome"
        ? `Bienvenue sur Wazo Digital — ${block.slug}`
        : `Suivi Wazo Digital — ${block.slug}`;

    let emailResult = null;
    if (block.email) {
      emailResult = await sendEmail(env, block.email, subject, block.text);
      if (emailResult.ok) {
        console.log(`   [ok] Email → ${block.email} (id: ${emailResult.id || "—"})`);
        sent.push(block.slug);
      } else {
        console.log(`   [fail] Email → ${block.email}: ${emailResult.error}`);
        const mailto = `mailto:${block.email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(plainText(block.text))}`;
        try {
          openUrl(mailto);
          console.log(`   [ok] Brouillon email ouvert → ${block.email} (cliquez Envoyer)`);
        } catch {
          console.log(`   Lien mailto: ${mailto}`);
        }
      }
    } else {
      console.log("   [skip] Email — adresse inconnue");
    }

    if (block.phone) {
      const url = waLink(block.phone, block.text);
      if (url) {
        try {
          openUrl(url);
          console.log(`   [ok] WhatsApp ouvert → ${block.phone} (cliquez Envoyer)`);
        } catch (e) {
          console.log(`   [fail] WhatsApp: ${e.message}`);
          console.log(`   Lien: ${url}`);
        }
      }
    } else {
      console.log("   [info] Pas de WhatsApp en base — email utilisé si possible");
    }

    console.log("");
  }

  // Maj notes pilotes
  const contactsPath = path.join(SCRIPTS, "pilot-contacts.json");
  if (fs.existsSync(contactsPath) && sent.length) {
    const data = JSON.parse(fs.readFileSync(contactsPath, "utf8"));
    const today = new Date().toISOString().slice(0, 10);
    for (const p of data.pilots || []) {
      if (sent.includes(p.storeSlug) && p.status !== "completed") {
        p.lastRelanceAt = today;
        const next = new Date(`${today}T12:00:00Z`);
        next.setUTCDate(next.getUTCDate() + 3);
        p.nextRelanceAt = next.toISOString().slice(0, 10);
        p.notes = `Relance email envoyée ${today}. ${p.notes || ""}`.trim();
      }
    }
    data.updatedAt = today;
    fs.writeFileSync(contactsPath, `${JSON.stringify(data, null, 2)}\n`);
  }

  console.log("Terminé.");
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
