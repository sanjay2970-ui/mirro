import { computeBounds, type BoardObject } from '@mirro/shared';
import { resolveConnectorEndpoints } from './geometry';

function escXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportBoardAsSVG(objects: BoardObject[], title: string) {
  const byId = new Map(objects.map((o) => [o.id, o]));
  const bounds = computeBounds(objects);
  const pad = 48;
  const vx = bounds.minX - pad;
  const vy = bounds.minY - pad;
  const vw = bounds.width + pad * 2;
  const vh = bounds.height + pad * 2;

  const elements: string[] = [];
  elements.push(`<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="#F8FAFC"/>`);

  for (const obj of objects) {
    if (obj.type === 'connector') {
      const { x1, y1, x2, y2 } = resolveConnectorEndpoints(obj, byId);
      const stroke = escXml(obj.stroke ?? '#475569');
      elements.push(
        `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="${obj.strokeWidth ?? 2}" marker-end="url(#arrow)"/>`,
      );
      if (obj.text) {
        elements.push(
          `<text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 6}" text-anchor="middle" font-family="Inter,sans-serif" font-size="12" fill="#334155">${escXml(obj.text)}</text>`,
        );
      }
      continue;
    }

    const fill = escXml(obj.fill ?? '#FFFFFF');
    const stroke = escXml(obj.stroke ?? '#CBD5E1');
    const sw = obj.strokeWidth ?? 1.5;

    if (obj.type === 'ellipse') {
      elements.push(
        `<ellipse cx="${obj.x + obj.w / 2}" cy="${obj.y + obj.h / 2}" rx="${obj.w / 2}" ry="${obj.h / 2}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`,
      );
    } else if (obj.type === 'frame') {
      elements.push(
        `<rect x="${obj.x}" y="${obj.y}" width="${obj.w}" height="${obj.h}" rx="12" fill="${fill}" fill-opacity="0.7" stroke="${stroke}" stroke-width="${sw}" stroke-dasharray="6 4"/>`,
      );
    } else if (obj.type !== 'text') {
      const rx = obj.type === 'sticky' ? 8 : 10;
      elements.push(
        `<rect x="${obj.x}" y="${obj.y}" width="${obj.w}" height="${obj.h}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`,
      );
    }

    if (obj.text) {
      const lines = obj.text.split('\n');
      const fs = obj.fontSize ?? (obj.type === 'text' ? 18 : 14);
      const color = escXml(obj.color ?? '#0F172A');
      if (obj.type === 'frame') {
        elements.push(
          `<text x="${obj.x + 14}" y="${obj.y + 26}" font-family="Inter,sans-serif" font-weight="600" font-size="15" fill="${color}">${escXml(obj.text)}</text>`,
        );
      } else {
        const cx = obj.x + (obj.type === 'text' ? 4 : obj.w / 2);
        const startY =
          obj.type === 'text'
            ? obj.y + fs
            : obj.y + obj.h / 2 - ((lines.length - 1) * (fs * 1.3)) / 2 + fs * 0.35;
        const anchor = obj.type === 'text' ? 'start' : 'middle';
        lines.forEach((line, idx) => {
          elements.push(
            `<text x="${cx}" y="${startY + idx * fs * 1.3}" text-anchor="${anchor}" font-family="Inter,sans-serif" font-size="${fs}" fill="${color}">${escXml(line)}</text>`,
          );
        });
      }
    }
  }

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="${Math.min(vw, 4096)}" height="${Math.min(vh, 4096)}">
  <defs>
    <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 0 L 10 5 L 0 10 z" fill="#475569"/>
    </marker>
  </defs>
  ${elements.join('\n  ')}
</svg>`;

  const safeName = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48) || 'mirro-board';
  downloadBlob(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), `${safeName}.svg`);
}

function renderToOffscreenCanvas(objects: BoardObject[]): HTMLCanvasElement {
  const byId = new Map(objects.map((o) => [o.id, o]));
  const bounds = computeBounds(objects);
  const pad = 48;
  const maxDim = 2400;
  const rawW = bounds.width + pad * 2;
  const rawH = bounds.height + pad * 2;
  const scale = Math.min(2, maxDim / Math.max(rawW, rawH));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(400, Math.round(rawW * scale));
  canvas.height = Math.max(300, Math.round(rawH * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#F8FAFC';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(-(bounds.minX - pad), -(bounds.minY - pad));

  for (const obj of objects) {
    if (obj.type === 'connector') {
      const { x1, y1, x2, y2 } = resolveConnectorEndpoints(obj, byId);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.strokeStyle = obj.stroke ?? '#475569';
      ctx.lineWidth = obj.strokeWidth ?? 2;
      ctx.stroke();
      const ang = Math.atan2(y2 - y1, x2 - x1);
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - 10 * Math.cos(ang - 0.4), y2 - 10 * Math.sin(ang - 0.4));
      ctx.lineTo(x2 - 10 * Math.cos(ang + 0.4), y2 - 10 * Math.sin(ang + 0.4));
      ctx.closePath();
      ctx.fillStyle = obj.stroke ?? '#475569';
      ctx.fill();
      continue;
    }

    if (obj.type === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse(obj.x + obj.w / 2, obj.y + obj.h / 2, obj.w / 2, obj.h / 2, 0, 0, Math.PI * 2);
      ctx.fillStyle = obj.fill ?? '#EEF2FF';
      ctx.fill();
      ctx.strokeStyle = obj.stroke ?? '#6366F1';
      ctx.lineWidth = obj.strokeWidth ?? 2;
      ctx.stroke();
    } else if (obj.type !== 'text') {
      ctx.beginPath();
      ctx.roundRect(obj.x, obj.y, obj.w, obj.h, obj.type === 'frame' ? 12 : 8);
      ctx.fillStyle = obj.fill ?? '#FFFFFF';
      ctx.fill();
      ctx.strokeStyle = obj.stroke ?? '#CBD5E1';
      ctx.lineWidth = obj.strokeWidth ?? 1.5;
      if (obj.type === 'frame') ctx.setLineDash([6, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (obj.text) {
      ctx.fillStyle = obj.color ?? '#0F172A';
      const fs = obj.fontSize ?? (obj.type === 'text' ? 18 : 14);
      ctx.font = `${obj.type === 'frame' ? '600 ' : ''}${fs}px Inter, sans-serif`;
      const lines = obj.text.split('\n');
      if (obj.type === 'frame') {
        ctx.textAlign = 'left';
        ctx.fillText(obj.text, obj.x + 14, obj.y + 26, obj.w - 28);
      } else {
        ctx.textAlign = obj.type === 'text' ? 'left' : 'center';
        const tx = obj.type === 'text' ? obj.x + 4 : obj.x + obj.w / 2;
        const startY =
          obj.type === 'text'
            ? obj.y + fs
            : obj.y + obj.h / 2 - ((lines.length - 1) * fs * 1.25) / 2;
        lines.forEach((l, i) => ctx.fillText(l, tx, startY + i * fs * 1.25, obj.w - 16));
      }
    }
  }

  ctx.restore();
  return canvas;
}

export function exportBoardAsPNG(objects: BoardObject[], title: string) {
  const canvas = renderToOffscreenCanvas(objects);
  const safeName = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48) || 'mirro-board';
  canvas.toBlob((blob) => {
    if (blob) downloadBlob(blob, `${safeName}.png`);
  }, 'image/png');
}

/**
 * Generates a valid standalone single-page binary PDF embedding a JPEG snapshot
 * of the whiteboard canvas — zero heavy external PDF library needed!
 */
export function exportBoardAsPDF(objects: BoardObject[], title: string) {
  const canvas = renderToOffscreenCanvas(objects);
  const jpegDataUrl = canvas.toDataURL('image/jpeg', 0.92);
  const b64 = jpegDataUrl.split(',')[1] ?? '';
  const binStr = atob(b64);
  const imgBytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) imgBytes[i] = binStr.charCodeAt(i);

  const pageW = 842; // A4 landscape pt
  const pageH = 595;
  const margin = 24;
  const ratio = Math.min((pageW - margin * 2) / canvas.width, (pageH - margin * 2) / canvas.height);
  const drawW = canvas.width * ratio;
  const drawH = canvas.height * ratio;
  const drawX = (pageW - drawW) / 2;
  const drawY = (pageH - drawH) / 2;

  const contentStream = `q\n${drawW.toFixed(2)} 0 0 ${drawH.toFixed(2)} ${drawX.toFixed(2)} ${drawY.toFixed(2)} cm\n/Im0 Do\nQ\n`;

  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0];
  let bytePos = 0;

  const push = (data: string | Uint8Array) => {
    const buf = typeof data === 'string' ? enc.encode(data) : data;
    chunks.push(buf);
    bytePos += buf.byteLength;
  };

  push('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  offsets.push(bytePos);
  push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  offsets.push(bytePos);
  push('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');

  offsets.push(bytePos);
  push(
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`,
  );

  offsets.push(bytePos);
  push(
    `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${imgBytes.byteLength} >>\nstream\n`,
  );
  push(imgBytes);
  push('\nendstream\nendobj\n');

  offsets.push(bytePos);
  push(`5 0 obj\n<< /Length ${contentStream.length} >>\nstream\n${contentStream}endstream\nendobj\n`);

  const xrefStart = bytePos;
  push(`xref\n0 ${offsets.length}\n`);
  push('0000000000 65535 f \n');
  for (let i = 1; i < offsets.length; i++) {
    push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  push(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`);

  const safeName = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48) || 'mirro-board';
  const totalLen = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const merged = new Uint8Array(totalLen);
  let cursor = 0;
  for (const c of chunks) {
    merged.set(c, cursor);
    cursor += c.byteLength;
  }
  downloadBlob(new Blob([merged], { type: 'application/pdf' }), `${safeName}.pdf`);
}
