import { isValidElement, useEffect, useState } from "react";
import type { ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy, Sprout, Square, Volume2 } from "lucide-react";
import { containsUrduScript, isPrimarilyUrduText } from "../utils/urduText";

type Props = {
  text: string;
  district: string;
  crop: string;
  isSpeaking: boolean;
  speechSupported: boolean;
  speechError: boolean;
  onToggleSpeech: () => void;
};

function toPlainText(children: ReactNode): string {
  if (typeof children === "string" || typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(toPlainText).join("");
  if (isValidElement<{ children?: ReactNode }>(children)) return toPlainText(children.props.children);
  return "";
}

const markdownComponents: Components = {
  h1: ({ children }) => (
    <h2 lang={containsUrduScript(toPlainText(children)) ? "ur" : "en"} dir={containsUrduScript(toPlainText(children)) ? "rtl" : "ltr"} className={`mb-3 mt-5 border-b border-emerald-100 pb-2 text-lg font-extrabold text-emerald-950 first:mt-0 ${containsUrduScript(toPlainText(children)) ? "font-nastaliq text-right" : ""}`}>
      {children}
    </h2>
  ),
  h2: ({ children }) => (
    <h2 lang={containsUrduScript(toPlainText(children)) ? "ur" : "en"} dir={containsUrduScript(toPlainText(children)) ? "rtl" : "ltr"} className={`mb-2 mt-5 border-b border-emerald-100 pb-2 text-base font-extrabold text-emerald-950 first:mt-0 ${containsUrduScript(toPlainText(children)) ? "font-nastaliq text-right" : ""}`}>
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 lang={containsUrduScript(toPlainText(children)) ? "ur" : "en"} dir={containsUrduScript(toPlainText(children)) ? "rtl" : "ltr"} className={`mb-2 mt-4 text-sm font-bold text-emerald-800 first:mt-0 ${containsUrduScript(toPlainText(children)) ? "font-nastaliq text-right" : ""}`}>
      {children}
    </h3>
  ),
  p: ({ children }) => {
    const urdu = containsUrduScript(toPlainText(children));
    return (
      <p lang={urdu ? "ur" : "en"} dir={urdu ? "rtl" : "ltr"} className={`mb-3 last:mb-0 ${urdu ? "font-nastaliq text-right leading-loose" : "leading-relaxed"}`}>
        {children}
      </p>
    );
  },
  ul: ({ children }) => <ul className="mb-3 list-disc space-y-1.5 pl-5 marker:text-emerald-600 last:mb-0">{children}</ul>,
  ol: ({ children }) => <ol className="mb-3 list-decimal space-y-1.5 pl-5 marker:font-bold marker:text-emerald-700 last:mb-0">{children}</ol>,
  li: ({ children }) => {
    const urdu = containsUrduScript(toPlainText(children));
    return <li lang={urdu ? "ur" : "en"} dir={urdu ? "rtl" : "ltr"} className={`${urdu ? "font-nastaliq text-right leading-loose" : "leading-relaxed"}`}>{children}</li>;
  },
  blockquote: ({ children }) => {
    const urdu = containsUrduScript(toPlainText(children));
    return (
      <blockquote lang={urdu ? "ur" : "en"} dir={urdu ? "rtl" : "ltr"} className={`my-4 rounded-r-xl border-l-4 border-amber-400 bg-amber-50 px-4 py-3 text-sm text-amber-950 ${urdu ? "rounded-l-xl rounded-r-none border-l-0 border-r-4 font-nastaliq text-right leading-loose" : "leading-relaxed"}`}>
        {children}
      </blockquote>
    );
  },
  table: ({ children }) => {
    const urdu = containsUrduScript(toPlainText(children));
    return (
      <div lang={urdu ? "ur" : "en"} dir={urdu ? "rtl" : "ltr"} className={`my-4 overflow-x-auto rounded-xl border border-emerald-100 ${urdu ? "font-nastaliq" : ""}`}>
        <table className={`w-full min-w-[420px] border-collapse text-xs leading-relaxed ${urdu ? "text-right" : "text-left"}`}>{children}</table>
      </div>
    );
  },
  thead: ({ children }) => <thead className="bg-emerald-900 text-white">{children}</thead>,
  th: ({ children }) => {
    const urdu = containsUrduScript(toPlainText(children));
    return <th lang={urdu ? "ur" : "en"} dir={urdu ? "rtl" : "ltr"} className={`border-b border-emerald-100 px-3 py-2.5 font-bold ${urdu ? "text-right font-nastaliq" : "text-left"}`}>{children}</th>;
  },
  td: ({ children }) => {
    const urdu = isPrimarilyUrduText(toPlainText(children));
    return <td lang={urdu ? "ur" : "en"} dir={urdu ? "rtl" : "ltr"} className={`border-b border-emerald-950/10 px-3 py-2.5 tabular-nums text-slate-700 ${urdu ? "text-right font-nastaliq" : "text-left"}`}>{children}</td>;
  },
  tr: ({ children }) => <tr className="odd:bg-white even:bg-stone-50/70">{children}</tr>,
  strong: ({ children }) => <strong className="font-bold text-emerald-950">{children}</strong>,
  a: ({ children, href }) => <a href={href} className="font-semibold text-emerald-700 underline decoration-emerald-300 underline-offset-2 hover:text-emerald-900">{children}</a>,
  code: ({ children }) => <code className="rounded bg-emerald-50 px-1 py-0.5 font-mono text-[.9em] text-emerald-900">{children}</code>,
};

export default function AssistantMessage({
  text,
  district,
  crop,
  isSpeaking,
  speechSupported,
  speechError,
  onToggleSpeech,
}: Props) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const replyIsUrdu = isPrimarilyUrduText(text);

  useEffect(() => {
    if (!copied) return;
    const timeout = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timeout);
  }, [copied]);

  async function copyReply() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setCopyError(false);
    } catch {
      setCopied(false);
      setCopyError(true);
    }
  }

  return (
    <article className="overflow-hidden rounded-2xl border border-emerald-950/10 bg-white shadow-sm">
      <header dir="ltr" className="flex flex-wrap items-center gap-2 border-b border-emerald-950/10 bg-emerald-50/60 px-3 py-2.5 sm:px-4">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-900 px-2.5 py-1 text-[10px] font-extrabold tracking-wide text-white">
          <Sprout size={12} /> Zarkhez AI
        </span>
        <span className="rounded-full border border-emerald-200 bg-white/80 px-2.5 py-1 text-[10px] font-semibold text-slate-700">{district}</span>
        <span className="rounded-full border border-emerald-200 bg-white/80 px-2.5 py-1 text-[10px] font-semibold text-slate-700">{crop}</span>
        <div className="ml-auto flex items-center gap-1">
          <button type="button" onClick={() => void copyReply()} title={copied ? "Copied!" : "Copy reply"} aria-label={copied ? "Copied!" : "Copy reply"} className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[10px] font-semibold text-slate-600 transition hover:bg-white hover:text-forest focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-600">
            {copied ? <Check size={14} /> : <Copy size={14} />}
            <span className="sm:hidden">{copied ? "Copied!" : ""}</span>
            <span className="hidden sm:inline">{copied ? "Copied!" : "Copy Reply"}</span>
          </button>
          <button type="button" disabled={!speechSupported} onClick={onToggleSpeech} title={isSpeaking ? "Stop listening" : "Listen / Suniye"} aria-label={isSpeaking ? "Stop speech playback" : "Listen / Suniye"} aria-pressed={isSpeaking} className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[10px] font-semibold text-slate-600 transition hover:bg-white hover:text-forest disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-600">
            {isSpeaking ? <Square size={13} /> : <Volume2 size={15} />}
            <span className="hidden sm:inline">{isSpeaking ? "Stop" : "Listen / Suniye"}</span>
          </button>
        </div>
      </header>
      <div className="px-4 py-4 text-[13px] text-slate-700 sm:px-5 sm:py-5">
        <div lang={replyIsUrdu ? "ur" : "en"} dir={replyIsUrdu ? "rtl" : "ltr"} className={replyIsUrdu ? "font-nastaliq text-right leading-loose" : "leading-relaxed"}>
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>{text}</ReactMarkdown>
        </div>
        {(copyError || speechError) && (
          <p role="status" className="mt-3 text-xs text-rose-700">
            {copyError ? "Could not copy this reply. Check clipboard permissions." : "Speech playback could not start. Try another voice language or browser."}
          </p>
        )}
      </div>
    </article>
  );
}
