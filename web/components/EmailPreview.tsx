'use client';

/** Renders email HTML in a sandboxed frame so a template can never run scripts inside the CRM. */
export function EmailPreview({ subject, html, height = 360 }: { subject?: string; html: string; height?: number }) {
  // A complete HTML design (its own <head> and styles) is shown as it is; a short snippet gets simple default styling.
  const doc = /^\s*(<!doctype|<html)/i.test(html)
    ? html
    : `<!doctype html><meta charset="utf-8"><body style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#111;padding:16px;margin:0">${html}</body>`;
  return (
    <div className="overflow-hidden rounded-md border border-line bg-white text-black">
      {subject !== undefined && <div className="border-b border-line bg-subtle/60 px-3 py-2 text-sm text-fg"><span className="text-muted">Subject: </span><strong>{subject}</strong></div>}
      <iframe title="Email preview" sandbox="" className="w-full bg-white" style={{ height }}
        srcDoc={doc} />
    </div>
  );
}
