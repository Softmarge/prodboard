// Branded, email-client-safe HTML for ProdBoard's transactional emails.
// Table layout + inline styles only (email clients ignore <style>/flex/grid).
// Brand: navy #092950, teal #00A9B2. The logo is referenced by absolute URL so it
// resolves in the inbox; alt text covers clients that block images.

type Btn = { label: string; url: string };

export function brandedEmail(opts: {
  origin: string;
  heading: string;
  intro?: string;
  code?: string; // a verification code to show prominently
  button?: Btn; // a call-to-action button
  outro?: string; // small print under the main content
}): string {
  const { origin, heading, intro, code, button, outro } = opts;
  const logo = `${origin}/prodboard-logo.png`;
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  const codeBlock = code
    ? `<tr><td style="padding:8px 0 4px">
         <div style="font-size:30px;font-weight:700;letter-spacing:10px;color:#092950;background:#eef1f5;border-radius:10px;padding:16px 0;text-align:center;font-family:'Courier New',monospace">${esc(code)}</div>
       </td></tr>`
    : "";

  const buttonBlock = button
    ? `<tr><td style="padding:14px 0 4px">
         <a href="${esc(button.url)}" style="display:inline-block;background:#092950;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 22px;border-radius:8px">${esc(button.label)}</a>
       </td></tr>`
    : "";

  const introBlock = intro ? `<tr><td style="padding:4px 0;color:#5a6678;font-size:14px;line-height:1.5">${intro}</td></tr>` : "";
  const outroBlock = outro ? `<tr><td style="padding:14px 0 0;color:#8a94a4;font-size:12px;line-height:1.5">${outro}</td></tr>` : "";

  return `<!doctype html>
<html><body style="margin:0;background:#f4f6f8;padding:24px 12px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;margin:0 auto">
    <tr><td style="padding:4px 4px 16px">
      <img src="${logo}" alt="ProdBoard" height="28" style="height:28px;display:block;border:0" />
    </td></tr>
    <tr><td style="background:#ffffff;border:1px solid #e2e6ea;border-radius:14px;padding:26px 24px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        <tr><td style="font-size:20px;font-weight:700;color:#092950;padding-bottom:6px">${esc(heading)}</td></tr>
        ${introBlock}
        ${codeBlock}
        ${buttonBlock}
        ${outroBlock}
      </table>
    </td></tr>
    <tr><td style="padding:16px 4px;color:#8a94a4;font-size:12px">
      ProdBoard &middot; <a href="${origin}" style="color:#0e7c84;text-decoration:none">prodboard.app</a><br/>
      If you did not expect this email, you can safely ignore it.
    </td></tr>
  </table>
</body></html>`;
}

// A batched activity digest: one email listing several notifications grouped by
// kind, with a single button into the app. Used by the 15-minute digest sweep.
export function digestEmail(opts: {
  origin: string;
  name?: string;
  groups: { label: string; lines: string[] }[];
  button: Btn;
}): { html: string; text: string } {
  const { origin, name, groups } = opts;
  const logo = `${origin}/prodboard-logo.png`;
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const total = groups.reduce((n, g) => n + g.lines.length, 0);
  const heading = `${total} update${total === 1 ? "" : "s"} on ProdBoard`;
  const greeting = name ? `Hi ${esc(name)}, here is what happened while you were away.` : "Here is what happened while you were away.";

  const groupBlocks = groups.map((g) => `
    <tr><td style="padding:14px 0 4px;color:#092950;font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:.4px">${esc(g.label)}</td></tr>
    ${g.lines.map((l) => `<tr><td style="padding:3px 0;color:#2b3340;font-size:14px;line-height:1.5;border-left:3px solid #e2e6ea;padding-left:12px">${esc(l)}</td></tr>`).join("")}
  `).join("");

  const button = opts.button;
  const html = `<!doctype html>
<html><body style="margin:0;background:#f4f6f8;padding:24px 12px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;margin:0 auto">
    <tr><td style="padding:4px 4px 16px">
      <img src="${logo}" alt="ProdBoard" height="28" style="height:28px;display:block;border:0" />
    </td></tr>
    <tr><td style="background:#ffffff;border:1px solid #e2e6ea;border-radius:14px;padding:26px 24px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        <tr><td style="font-size:20px;font-weight:700;color:#092950;padding-bottom:6px">${esc(heading)}</td></tr>
        <tr><td style="padding:4px 0;color:#5a6678;font-size:14px;line-height:1.5">${greeting}</td></tr>
        ${groupBlocks}
        <tr><td style="padding:18px 0 4px">
          <a href="${esc(button.url)}" style="display:inline-block;background:#092950;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 22px;border-radius:8px">${esc(button.label)}</a>
        </td></tr>
      </table>
    </td></tr>
    <tr><td style="padding:16px 4px;color:#8a94a4;font-size:12px">
      ProdBoard &middot; <a href="${origin}" style="color:#0e7c84;text-decoration:none">prodboard.app</a><br/>
      You are receiving this because email notifications are on. Turn them off or choose events under Notifications in the app.
    </td></tr>
  </table>
</body></html>`;

  const textLines: string[] = [heading, ""];
  for (const g of groups) { textLines.push(g.label.toUpperCase()); g.lines.forEach((l) => textLines.push(`  - ${l}`)); textLines.push(""); }
  textLines.push(`Open ProdBoard: ${button.url}`);
  return { html, text: textLines.join("\n") };
}

// A manager's request for an update on one task. Carries the org's
// classification label at the top and bottom, an intended-recipient notice, and
// two buttons. The buttons only open a page; nothing changes until the owner
// confirms there, so link scanners that pre-open emails cannot act on the task.
export function updateRequestEmail(opts: {
  origin: string;
  classification: string;
  recipientName: string;
  recipientEmail: string;
  requesterName: string;
  taskTitle: string;
  productName: string | null;
  statusLabel: string;
  dueDate: string | null; // already formatted
  message: string | null;
  completedUrl: string;
  updateUrl: string;
  expiresOn: string; // already formatted
}): { subject: string; html: string; text: string } {
  const o = opts;
  const logo = `${o.origin}/prodboard-logo.png`;
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const cls = (o.classification || "Internal").trim();
  const classBar = `<tr><td style="padding:6px 4px;text-align:center;color:#092950;font-size:11px;font-weight:700;letter-spacing:.6px;text-transform:uppercase">Classification: ${esc(cls)}</td></tr>`;
  const row = (k: string, v: string) => `<tr><td style="padding:3px 12px 3px 0;color:#8a94a4;font-size:13px;white-space:nowrap;vertical-align:top">${esc(k)}</td><td style="padding:3px 0;color:#2b3340;font-size:13px">${esc(v)}</td></tr>`;
  const details = [
    o.productName ? row("Product", o.productName) : "",
    row("Status", o.statusLabel),
    o.dueDate ? row("Due", o.dueDate) : "",
    row("Requested by", o.requesterName),
  ].join("");
  const messageBlock = o.message
    ? `<tr><td style="padding:12px 0 2px"><div style="border-left:3px solid #00A9B2;padding:6px 12px;color:#2b3340;font-size:14px;line-height:1.5;white-space:pre-wrap">${esc(o.message)}</div></td></tr>`
    : "";
  const notice = `This email is meant for ${esc(o.recipientName)} (${esc(o.recipientEmail)}). If you are not the intended recipient, please do not act on it, delete it, and let the sender know.`;

  const html = `<!doctype html>
<html><body style="margin:0;background:#f4f6f8;padding:24px 12px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto">
    ${classBar}
    <tr><td style="padding:4px 4px 16px">
      <img src="${logo}" alt="ProdBoard" height="28" style="height:28px;display:block;border:0" />
    </td></tr>
    <tr><td style="background:#ffffff;border:1px solid #e2e6ea;border-radius:14px;padding:26px 24px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        <tr><td style="font-size:20px;font-weight:700;color:#092950;padding-bottom:6px">Update requested</td></tr>
        <tr><td style="padding:4px 0;color:#5a6678;font-size:14px;line-height:1.5">Hi ${esc(o.recipientName)}, ${esc(o.requesterName)} would like an update on this task. Has it been resolved?</td></tr>
        <tr><td style="padding:12px 0 4px;font-size:16px;font-weight:700;color:#2b3340">${esc(o.taskTitle)}</td></tr>
        <tr><td><table role="presentation" cellpadding="0" cellspacing="0">${details}</table></td></tr>
        ${messageBlock}
        <tr><td style="padding:18px 0 4px">
          <a href="${esc(o.completedUrl)}" style="display:inline-block;background:#00A9B2;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 20px;border-radius:8px;margin:0 8px 8px 0">Task completed</a>
          <a href="${esc(o.updateUrl)}" style="display:inline-block;background:#092950;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 20px;border-radius:8px;margin:0 0 8px 0">Not yet, share update</a>
        </td></tr>
        <tr><td style="padding:8px 0 0;color:#8a94a4;font-size:12px;line-height:1.5">“Task completed” records your answer as soon as you click it. “Not yet” opens a short page for your update. The link works once and expires on ${esc(o.expiresOn)}.</td></tr>
      </table>
    </td></tr>
    <tr><td style="padding:16px 4px 4px;color:#5a6678;font-size:12px;line-height:1.5">${notice}</td></tr>
    <tr><td style="padding:4px 4px 8px;color:#8a94a4;font-size:12px">ProdBoard &middot; <a href="${o.origin}" style="color:#0e7c84;text-decoration:none">prodboard.app</a></td></tr>
    ${classBar}
  </table>
</body></html>`;

  const text = [
    `CLASSIFICATION: ${cls.toUpperCase()}`,
    "",
    `Hi ${o.recipientName}, ${o.requesterName} would like an update on this task. Has it been resolved?`,
    "",
    o.taskTitle,
    o.productName ? `Product: ${o.productName}` : "",
    `Status: ${o.statusLabel}`,
    o.dueDate ? `Due: ${o.dueDate}` : "",
    o.message ? `\nMessage: ${o.message}` : "",
    "",
    `Task completed: ${o.completedUrl}`,
    `Not yet, share update: ${o.updateUrl}`,
    "",
    `The link works once and expires on ${o.expiresOn}.`,
    "",
    `This email is meant for ${o.recipientName} (${o.recipientEmail}). If you are not the intended recipient, please do not act on it, delete it, and let the sender know.`,
    "",
    `CLASSIFICATION: ${cls.toUpperCase()}`,
  ].filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n");

  return { subject: `[${cls}] Update requested: ${o.taskTitle}`, html, text };
}
