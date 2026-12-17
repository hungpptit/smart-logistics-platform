import React from 'react';
import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface MarkdownRendererProps {
  content: string;
  variant?: 'default' | 'chat';
}

function ensureBlankLineBeforeTables(markdown: string): string {
  const lines = markdown.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cur = lines[i];
    const next = lines[i + 1] ?? '';
    const isTableHeader =
      cur.trim().startsWith('|') &&
      /^\s*\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/.test(next);
    if (isTableHeader && out.length > 0 && out[out.length - 1].trim() !== '') {
      out.push('');
    }
    out.push(cur);
  }
  return out.join('\n');
}

function isSafeHref(href?: string): boolean {
  if (!href) return false;
  const trimmed = href.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#') || trimmed.startsWith('/')) {
    return !trimmed.startsWith('//');
  }
  try {
    const parsed = new URL(trimmed, 'https://localhost');
    return ['http:', 'https:', 'mailto:', 'tel:'].includes(parsed.protocol);
  } catch {
    return false;
  }
}

const markdownComponents: Components = {
  h1: ({ children }) => (
    <h1 className="text-2xl sm:text-[26px] font-extrabold text-[#161D25] tracking-tight border-b border-slate-200 pb-3 mb-5 mt-2 leading-snug">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="text-lg sm:text-xl font-bold text-[#161D25] mt-7 mb-3 pb-1.5 border-b border-slate-100 leading-snug">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="text-base sm:text-[17px] font-bold text-[#161D25] mt-5 mb-2.5 leading-snug">
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="text-[15px] font-bold text-[#bc0100] mt-4 mb-2 leading-snug">
      {children}
    </h4>
  ),
  h5: ({ children }) => (
    <h5 className="text-sm font-bold text-slate-800 mt-3 mb-1.5">
      {children}
    </h5>
  ),
  h6: ({ children }) => (
    <h6 className="text-xs font-bold uppercase tracking-wider text-slate-600 mt-3 mb-1.5">
      {children}
    </h6>
  ),
  p: ({ children }) => (
    <p className="text-[15px] text-slate-700 leading-7 mb-3.5 break-words">
      {children}
    </p>
  ),
  strong: ({ children }) => (
    <strong className="font-bold text-[#161D25]">{children}</strong>
  ),
  em: ({ children }) => (
    <em className="italic text-slate-700">{children}</em>
  ),
  ul: ({ children }) => (
    <ul className="list-disc pl-6 mb-4 space-y-1.5 text-[15px] text-slate-700 leading-7">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="list-decimal pl-6 mb-4 space-y-1.5 text-[15px] text-slate-700 leading-7">
      {children}
    </ol>
  ),
  li: ({ children }) => (
    <li className="pl-1 marker:text-[#bc0100] marker:font-semibold">{children}</li>
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-4 border-l-4 border-[#bc0100] bg-red-50/50 px-4 py-3 rounded-r-lg text-slate-700 [&>p]:mb-0">
      {children}
    </blockquote>
  ),
  pre: ({ children }) => (
    <pre className="my-4 p-4 rounded-lg bg-[#161D25] text-slate-100 text-xs sm:text-sm font-mono overflow-x-auto leading-relaxed border border-slate-800 [&>code]:bg-transparent [&>code]:text-inherit [&>code]:p-0 [&>code]:rounded-none">
      {children}
    </pre>
  ),
  code: ({ children, className }) => (
    <code
      className={
        className
          ? `${className} font-mono text-xs sm:text-sm`
          : 'bg-slate-100 text-[#bc0100] px-1.5 py-0.5 rounded text-[0.875em] font-mono break-words'
      }
    >
      {children}
    </code>
  ),
  table: ({ children }) => (
    <div className="my-5 w-full overflow-x-auto rounded-lg border border-slate-200 shadow-xs">
      <table className="w-full border-collapse text-left text-sm">
        {children}
      </table>
    </div>
  ),
  thead: ({ children }) => (
    <thead className="bg-slate-100 text-[#161D25] border-b border-slate-200">
      {children}
    </thead>
  ),
  tbody: ({ children }) => (
    <tbody className="divide-y divide-slate-200 bg-white">{children}</tbody>
  ),
  tr: ({ children }) => (
    <tr className="hover:bg-slate-50/80 transition-colors">{children}</tr>
  ),
  th: ({ children }) => (
    <th className="px-4 py-2.5 font-bold text-xs uppercase tracking-wider text-slate-700 whitespace-nowrap">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="px-4 py-2.5 text-slate-700 align-top">{children}</td>
  ),
  hr: () => <hr className="my-6 border-t border-slate-200" />,
  a: ({ href, children }) => {
    if (!isSafeHref(href)) {
      return <span className="text-slate-600 underline">{children}</span>;
    }
    const isExternal = /^https?:\/\//i.test(href || '');
    return (
      <a
        href={href}
        target={isExternal ? '_blank' : undefined}
        rel={isExternal ? 'noopener noreferrer' : undefined}
        className="text-[#bc0100] font-medium underline decoration-[#bc0100]/40 underline-offset-2 hover:text-[#930100] hover:decoration-[#930100] break-all"
      >
        {children}
      </a>
    );
  },
};

const chatMarkdownComponents: Components = {
  ...markdownComponents,
  h1: ({ children }) => (
    <h1 className="text-base font-extrabold text-[#bc0100] mt-2 mb-1 leading-snug">{children}</h1>
  ),
  h2: ({ children }) => (
    <h2 className="text-[15px] font-extrabold text-[#bc0100] mt-2 mb-1 leading-snug">{children}</h2>
  ),
  h3: ({ children }) => (
    <h3 className="text-sm font-extrabold text-[#bc0100] mt-2 mb-1 leading-snug">{children}</h3>
  ),
  h4: ({ children }) => (
    <h4 className="text-sm font-extrabold text-[#bc0100] mt-2 mb-1 leading-snug">{children}</h4>
  ),
  p: ({ children }) => (
    <p className="text-[13.5px] text-slate-800 leading-relaxed mb-2 last:mb-0 break-words">
      {children}
    </p>
  ),
  ul: ({ children }) => (
    <ul className="list-disc pl-5 mb-2 space-y-1 text-[13.5px] text-slate-800 leading-relaxed">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="list-decimal pl-5 mb-2 space-y-1 text-[13.5px] text-slate-800 leading-relaxed">
      {children}
    </ol>
  ),
  table: ({ children }) => (
    <div className="my-2.5 w-full overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs">
      <table className="w-full border-collapse text-left text-xs">{children}</table>
    </div>
  ),
  thead: ({ children }) => (
    <thead className="bg-slate-100 text-[#161D25] border-b border-slate-200">{children}</thead>
  ),
  tbody: ({ children }) => (
    <tbody className="divide-y divide-slate-200 bg-white">{children}</tbody>
  ),
  th: ({ children }) => (
    <th className="px-3 py-2 font-bold text-[11px] uppercase tracking-wider text-slate-700 whitespace-nowrap border-r border-slate-200 last:border-r-0">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="px-3 py-2 text-xs text-slate-700 align-top border-r border-slate-200 last:border-r-0">
      {children}
    </td>
  ),
};

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({
  content,
  variant = 'default',
}) => {
  const normalizedContent =
    variant === 'chat' ? ensureBlankLineBeforeTables(content) : content;
  return (
    <div className="markdown-body text-[#161D25] break-words">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={variant === 'chat' ? chatMarkdownComponents : markdownComponents}
      >
        {normalizedContent}
      </ReactMarkdown>
    </div>
  );
};
