// FILE PATH: src/utils/billPdfGenerator.js
//
// PDF generation and safe browser print helpers for the billing module.
// Uses html2canvas + jsPDF for PDF export and sanitized DOM cloning (zero
// document.write, zero raw innerHTML interpolation, zero popup windows) for
// printing.

import html2canvas from "html2canvas";
import jsPDF from "jspdf";

/**
 * Renders a DOM element to an A4 PDF and triggers a browser download.
 * Returns true on success, false on failure.
 */
export async function generateBillPdf(element, fileName = "bill.pdf") {
  if (!element) {
    console.error("generateBillPdf: no element provided.");
    return false;
  }
  try {
    const canvas = await html2canvas(element, {
      scale: 2,
      useCORS: true,
      backgroundColor: "#ffffff",
      logging: false,
    });

    const imgData     = canvas.toDataURL("image/png");
    const pdf         = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    const pageWidth   = pdf.internal.pageSize.getWidth();
    const pageHeight  = pdf.internal.pageSize.getHeight();
    const imgWidthMm  = pageWidth;
    const imgHeightMm = (canvas.height * imgWidthMm) / canvas.width;

    let heightLeft = imgHeightMm;
    let position   = 0;

    pdf.addImage(imgData, "PNG", 0, position, imgWidthMm, imgHeightMm);
    heightLeft -= pageHeight;

    while (heightLeft > 0) {
      position = heightLeft - imgHeightMm;
      pdf.addPage();
      pdf.addImage(imgData, "PNG", 0, position, imgWidthMm, imgHeightMm);
      heightLeft -= pageHeight;
    }

    pdf.save(fileName);
    return true;
  } catch (err) {
    console.error("generateBillPdf failed:", err);
    return false;
  }
}

/**
 * Sanitizes a cloned DOM subtree by removing active/executable elements and
 * inline event handlers prior to printing.
 */
function sanitizePrintNode(root) {
  const blockedTags = root.querySelectorAll("script, iframe, object, embed, link[rel='import']");
  blockedTags.forEach((node) => node.remove());

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  let current = walker.nextNode();
  while (current) {
    for (const attr of Array.from(current.attributes)) {
      const name = attr.name.toLowerCase();
      const val = String(attr.value || "").trim().toLowerCase();
      if (name.startsWith("on") || ((name === "href" || name === "src") && val.startsWith("javascript:"))) {
        current.removeAttribute(attr.name);
      }
    }
    current = walker.nextNode();
  }
  return root;
}

/**
 * Safely prints a bill template element inside a hidden same-origin iframe
 * using DOM cloning (never document.write or raw innerHTML string injection,
 * and never window.open popups).
 */
export function printBill(element) {
  if (!element || typeof document === "undefined") return;

  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  document.body.appendChild(iframe);

  try {
    const doc = iframe.contentDocument;
    if (!doc) {
      window.print();
      return;
    }

    const style = doc.createElement("style");
    style.textContent =
      "* { margin: 0; padding: 0; box-sizing: border-box; } body { font-family: Arial, Helvetica, sans-serif; background: #fff; } @media print { @page { margin: 0; } }";
    doc.head.appendChild(style);

    const cloned = sanitizePrintNode(element.cloneNode(true));
    doc.body.appendChild(doc.importNode(cloned, true));

    iframe.contentWindow?.focus();
    setTimeout(() => {
      try {
        iframe.contentWindow?.print();
      } finally {
        setTimeout(() => iframe.remove(), 500);
      }
    }, 150);
  } catch {
    iframe.remove();
    window.print();
  }
}