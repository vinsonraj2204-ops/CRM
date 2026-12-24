import { config } from "../config.js";

export function havenLogoEmailBlock() {
  if (!config.havenLogoUrl) {
    return '<div style="font-size:18px;font-weight:700;color:#0d2f61">HAVEN Real Estate</div>';
  }
  const imageUrl = config.havenLogoUrl.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return `<img src="${imageUrl}" alt="HAVEN Real Estate" width="220" `
    + 'style="display:block;width:220px;max-width:100%;height:auto;border:0" />';
}

export function havenCustomerEmailHtml(content) {
  const escapedContent = String(content ?? "")
    .replace(/[&<>"']/g, (character) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      "\"": "&quot;",
      "'": "&#39;",
    })[character])
    .replace(/\r\n?/g, "\n")
    .replace(/\n/g, "<br>");
  return `<div style="font-family:Arial,Helvetica,sans-serif;color:#0d2f61">`
    + `<div style="margin-bottom:20px">${havenLogoEmailBlock()}</div>`
    + `<div style="font-size:14px;line-height:1.6">${escapedContent}</div>`
    + '<p style="margin:22px 0 0;color:#526782;font-size:12px">HAVEN Real Estate</p>'
    + "</div>";
}
