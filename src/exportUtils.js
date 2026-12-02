import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';
import { htmlToDocxBlob } from './docxApi';
import { sanitizeDocumentHtml } from './sanitizeHtml';

// Files people download from the app (Ask E documents, tables, answers).

export function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const safeFileName = (title, ext) =>
  `${String(title || 'document').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'document'}.${ext}`;

export function markdownToHtml(markdown) {
  return renderToStaticMarkup(<ReactMarkdown remarkPlugins={[remarkGfm]}>{markdown || ''}</ReactMarkdown>);
}

// A self-contained page, so Word and the PDF look the same as in the chat.
const DOC_STYLE = `
  body, .doc { font-family: Calibri, Arial, sans-serif; font-size: 11pt; line-height: 1.5; color: #1d1d1f; }
  h1 { font-size: 20pt; margin: 0 0 12pt; }
  h2 { font-size: 15pt; margin: 16pt 0 8pt; }
  h3 { font-size: 12.5pt; margin: 12pt 0 6pt; }
  p { margin: 0 0 8pt; }
  ul, ol { margin: 0 0 8pt 18pt; }
  table { border-collapse: collapse; width: 100%; margin: 6pt 0 10pt; }
  th, td { border: 1px solid #c7c7cc; padding: 4pt 6pt; text-align: left; vertical-align: top; }
  th { background: #f2f2f7; }
  blockquote { margin: 0 0 8pt; padding-left: 10pt; border-left: 3px solid #c7c7cc; color: #555; }
`;

export function documentHtml(title, markdown) {
  const body = markdownToHtml(markdown);
  const hasTitle = /^\s*#\s/.test(markdown || '');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${String(title).replace(/</g, '&lt;')}</title><style>${DOC_STYLE}</style></head><body><div class="doc">${
    hasTitle ? '' : `<h1>${String(title).replace(/</g, '&lt;')}</h1>`
  }${body}</div></body></html>`;
}

export async function downloadWord(title, markdown) {
  const blob = await htmlToDocxBlob(documentHtml(title, markdown));
  downloadBlob(blob, safeFileName(title, 'docx'));
}

export async function downloadPdf(title, markdown) {
  const container = document.createElement('div');
  Object.assign(container.style, {
    position: 'fixed', top: '0', left: '0', zIndex: '-1000', width: '760px',
    background: '#ffffff', padding: '48px 56px', boxSizing: 'border-box',
  });
  const style = document.createElement('style');
  style.textContent = DOC_STYLE.replace(/body, \.doc/g, '.pdf-doc');
  container.appendChild(style);
  const inner = document.createElement('div');
  inner.className = 'pdf-doc';
  const hasTitle = /^\s*#\s/.test(markdown || '');
  inner.innerHTML = sanitizeDocumentHtml(`${hasTitle ? '' : `<h1>${String(title).replace(/</g, '&lt;')}</h1>`}${markdownToHtml(markdown)}`);
  container.appendChild(inner);
  document.body.appendChild(container);
  try {
    await new Promise((r) => setTimeout(r, 50));
    const canvas = await html2canvas(container, { scale: 2, useCORS: true, backgroundColor: '#ffffff' });
    const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const imgHeight = (canvas.height * pageWidth) / canvas.width;
    const img = canvas.toDataURL('image/png');
    let left = imgHeight;
    let position = 0;
    pdf.addImage(img, 'PNG', 0, position, pageWidth, imgHeight);
    left -= pageHeight;
    while (left > 0) {
      position -= pageHeight;
      pdf.addPage();
      pdf.addImage(img, 'PNG', 0, position, pageWidth, imgHeight);
      left -= pageHeight;
    }
    pdf.save(safeFileName(title, 'pdf'));
  } finally {
    document.body.removeChild(container);
  }
}

export function downloadCsv(title, columns, rows) {
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = [columns, ...rows].map((r) => (Array.isArray(r) ? r : []).map(cell).join(',')).join('\r\n');
  // The BOM makes Excel read accents (ă, ș, ț) correctly.
  downloadBlob(new Blob([`﻿${csv}`], { type: 'text/csv;charset=utf-8;' }), safeFileName(title, 'csv'));
}
