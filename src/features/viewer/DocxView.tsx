"use client";

import { useEffect, useState, type ReactNode } from "react";
import { formatSize } from "@/domain/format";
import { DocumentBar } from "./DocumentBar";
import { FailedPreview, LoadingPreview } from "./PreviewMessage";
import { useFileBytes } from "./useFileBytes";

/**
 * Word HTML made safe to insert: DOMPurify drops scripts, event handlers and dangerous URLs
 * (pictures stay as embedded data URLs, so nothing is fetched); links open in a new tab.
 * The cleaned nodes are inserted as they are: turning them back into HTML and parsing it again
 * could build different elements than the ones DOMPurify checked (mutation XSS).
 */
async function safeFragment(html: string): Promise<DocumentFragment> {
  const { default: DOMPurify } = await import("dompurify");
  const body = DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS: ["style", "form", "input"], RETURN_DOM_FRAGMENT: true });
  // Typed as nullable: DOMPurify gives null only when the browser lacks a DOM, shown as a failed preview.
  if (!body) throw new Error("The document could not be cleaned.");
  for (const link of body.querySelectorAll("a[href]")) {
    if (link.getAttribute("href")?.startsWith("#")) continue;
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");
  }
  return body;
}

/** Word's title styles, which mammoth leaves as plain paragraphs by default. */
const STYLE_MAP = ["p[style-name='Title'] => h1.title:fresh", "p[style-name='Subtitle'] => h2.subtitle:fresh"];

/**
 * A Word document (.docx) converted to HTML in the browser with mammoth: headings, lists,
 * tables, links and pictures, without the page layout (fonts, columns, headers and footers).
 */
export default function DocxView({ src, tooLarge }: { src: string; tooLarge: ReactNode }) {
  const file = useFileBytes(src);
  const [state, setState] = useState<{ status: "loading" } | { status: "error" } | { status: "ready"; fragment: DocumentFragment }>({ status: "loading" });
  useEffect(() => {
    if (file.status !== "ready") return;
    let live = true;
    import("mammoth")
      .then((module) => (module.default ?? module).convertToHtml({ arrayBuffer: file.bytes.buffer }, { styleMap: STYLE_MAP, externalFileAccess: false }))
      .then((result) => safeFragment(result.value))
      .then((fragment) => {
        if (live) setState({ status: "ready", fragment });
      })
      .catch(() => {
        if (live) setState({ status: "error" });
      });
    return () => {
      live = false;
    };
  }, [file]);

  if (file.status === "error" || state.status === "error") return <FailedPreview />;
  if (file.status === "too-large") return tooLarge;
  if (file.status === "loading" || state.status === "loading") return <LoadingPreview />;
  return (
    <div className="flex size-full min-h-0 flex-col self-stretch">
      <DocumentBar details={["Word document", formatSize(file.bytes.length), "Text and layout only"]} />
      <div tabIndex={0} aria-label="File contents" className="min-h-0 flex-1 overflow-auto bg-black">
        {/* Sanitized nodes from the document's own text, never from a server; a copy, so a re-render can insert them again. */}
        <article ref={(article) => article?.replaceChildren(state.fragment.cloneNode(true))} className="markdown-body mx-auto max-w-[760px] px-5 py-4 text-[14px] leading-[1.65] text-t2" />
      </div>
    </div>
  );
}
