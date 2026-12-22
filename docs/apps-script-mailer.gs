// Set the Script Property SECRET to match the CRM's MAIL_WEBHOOK_SECRET.
// Deploy as a web app that executes as the mail-owning account and accepts HTTPS POST requests.
function jsonResponse(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  let data;
  try {
    data = JSON.parse(e && e.postData && e.postData.contents || "");
  } catch (_error) {
    return jsonResponse({ ok: false, error: "Invalid JSON request body." });
  }

  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return jsonResponse({ ok: false, error: "A JSON object is required." });
  }

  try {
    const expectedSecret = PropertiesService.getScriptProperties().getProperty("SECRET");
    if (!expectedSecret || typeof data.secret !== "string" || data.secret !== expectedSecret) {
      return jsonResponse({ ok: false, error: "Unauthorized." });
    }

    const to = Array.isArray(data.to) ? data.to.join(",") : data.to;
    if (typeof to !== "string" || !to.trim()) {
      return jsonResponse({ ok: false, error: "A recipient is required." });
    }

    const subject = typeof data.subject === "string" ? data.subject : "";
    const text = typeof data.text === "string" ? data.text : "";
    const html = typeof data.html === "string" ? data.html : "";
    if (!text && !html) {
      return jsonResponse({ ok: false, error: "Email text or HTML content is required." });
    }

    MailApp.sendEmail({
      to: to.trim(),
      subject: subject,
      body: text || html.replace(/<[^>]*>/g, " "),
      htmlBody: html || undefined,
    });
    return jsonResponse({ ok: true });
  } catch (error) {
    const message = error && typeof error.message === "string"
      ? error.message
      : "MailApp could not send the email.";
    return jsonResponse({ ok: false, error: message });
  }
}
