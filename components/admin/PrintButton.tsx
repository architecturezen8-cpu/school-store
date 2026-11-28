"use client";

import { Printer } from "lucide-react";

/**
 * The one button a packing slip needs.
 *
 * `window.print()` rather than a PDF: the browser already knows how to make a
 * page fit a sheet, and the office's printer is already set up. A PDF would need
 * pdf-lib here and a second layout to keep in step with this one.
 */
export default function PrintButton() {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className="inline-flex items-center gap-2 rounded-xl bg-black px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-black/80"
    >
      <Printer className="h-4 w-4" /> Print
    </button>
  );
}
