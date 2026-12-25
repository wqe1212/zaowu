import React, { useMemo, useState, useRef, useEffect, useCallback } from 'react';
import {
  parseMarkdownBlocks,
  tokenizeInlineMarkdown,
  tokenizeCode,
} from '../utils/markdown-sanitize.js';
import {
  createIncrementalMarkdownSplitter,
  stabilizeStreamingTail,
} from '../utils/incremental-markdown.js';
import { ZwIcon } from './Icons.jsx';

const EMPTY_ARTIFACTS = Object.freeze({});

function LocalMediaLink({ filePath, label }) {
  const [error, setError] = useState('');
  const [opening, setOpening] = useState(false);
  const open = async () => {
    if (opening) return;
    setOpening(true);
    setError('');
    try {
      const result = await window.zaowuAPI?.openLocalMedia?.(filePath);
      if (!result?.ok) setError(result?.error || '请在造物桌面端打开本地媒体文件。');
    } catch { setError('本地媒体打开失败，请检查文件或默认播放程序后重试。'); }
    finally { setOpening(false); }
  };
  return <>
    <button type="button" className="zw-md-link zw-btn ghost sm" onClick={open} disabled={opening} title={filePath}>{label}</button>
    {error && <span className="u-c2 u-fs12" role="status">{error}</span>}
  </>;
}

async function copyPlainText(raw) {
  const value = String(raw ?? '');
  if (!value) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

const CodeBlock = React.memo(function CodeBlock({ lang, content }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef(null);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  const handleCopy = useCallback(async () => {
    const ok = await copyPlainText(content);
    if (!ok) return;
    setCopied(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopied(false), 1600);
  }, [content]);

  const langLabel = String(lang || '').trim() || 'text';
  const tokens = useMemo(() => tokenizeCode(content, lang), [content, lang]);

  return (
    <div className="zw-md-codeblock">
      <div className="zw-md-code-head">
        <span className="zw-md-code-lang">{langLabel}</span>
        <button
          type="button"
          className={`zw-md-code-copy${copied ? ' is-copied' : ''}`}
          onClick={handleCopy}
          aria-label={copied ? '已复制代码' : '复制代码'}
          title={copied ? '已复制' : '复制代码'}
        >
          <ZwIcon name={copied ? 'check' : 'copy'} size={12} />
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre className="zw-md-pre">
        <code>
          {tokens.map((tk, idx) => (
            tk.type === 'plain'
              ? tk.value
              : <span key={idx} className={`zw-tok-${tk.type}`}>{tk.value}</span>
          ))}
        </code>
      </pre>
    </div>
  );
});

function renderInlineContent(lineStr, keyPrefix, artifactsByName, onOpenArtifact) {
  const lines = String(lineStr || '').split('\n');
  return lines.map((ln, lineIdx) => {
    const tokens = tokenizeInlineMarkdown(ln);
    return (
      <React.Fragment key={`${keyPrefix}-l${lineIdx}`}>
        {lineIdx > 0 && <br />}
        {tokens.map((tk, ti) => {
          const tkKey = `${keyPrefix}-${lineIdx}-${ti}`;
          if (tk.type === 'localMedia') {
            return <LocalMediaLink key={tkKey} filePath={tk.path} label={tk.label} />;
          }
          if (tk.type === 'bold') {
            return <strong key={tkKey}>{tk.value}</strong>;
          }
          if (tk.type === 'italic') {
            return <em key={tkKey}>{tk.value}</em>;
          }
          if (tk.type === 'strike') {
            return <del key={tkKey}>{tk.value}</del>;
          }
          if (tk.type === 'link') {
            return (
              <a
                key={tkKey}
                href={tk.href}
                target="_blank"
                rel="noopener noreferrer"
                className="zw-md-link"
              >
                {tk.label}
              </a>
            );
          }
          if (tk.type === 'code') {
            const cleanName = tk.value.split(/[\\/]/).pop();
            const matched = artifactsByName[tk.value] || artifactsByName[cleanName];
            if (matched && onOpenArtifact) {
              return (
                <button
                  key={tkKey}
                  type="button"
                  className="zw-md-chip"
                  onClick={() => onOpenArtifact(matched)}
                  title={`点击预览：${matched.label || matched.fileName || cleanName}`}
                >
                  <ZwIcon name={matched.kind === 'image' ? 'image' : matched.kind === 'video' ? 'video' : 'file-text'} size={12} />
                  <span>{matched.fileName || cleanName}</span>
                </button>
              );
            }
            return <code key={tkKey} className="zw-md-code">{tk.value}</code>;
          }
          return <React.Fragment key={tkKey}>{tk.value}</React.Fragment>;
        })}
      </React.Fragment>
    );
  });
}

function renderListItems(items, listKey, artifactsByName, onOpenArtifact) {
  return items.map((it, ii) => {
    const isObj = it && typeof it === 'object';
    const itemText = isObj ? it.text : it;
    const children = isObj && Array.isArray(it.children) ? it.children : null;
    return (
      <li key={ii}>
        {renderInlineContent(itemText, `${listKey}-${ii}`, artifactsByName, onOpenArtifact)}
        {children && children.length > 0 && renderParsedBlocks(children, `${listKey}-${ii}-sub`, artifactsByName, onOpenArtifact)}
      </li>
    );
  });
}

function renderParsedBlocks(blocks, keyBase, artifactsByName, onOpenArtifact) {
  return blocks.map((blk, bi) => {
    const k = `${keyBase}-${bi}`;
    if (blk.type === 'heading') {
      // 印刷级标题阶梯：H1->h2(18px) / H2->h3(16px) / H3+->h4(14.5px)
      const Tag = blk.level === 1 ? 'h2' : (blk.level === 2 ? 'h3' : 'h4');
      return (
        <Tag key={k} className={`zw-md-h zw-md-h${Math.min(4, Math.max(1, blk.level))}`}>
          {renderInlineContent(blk.text, `h-${k}`, artifactsByName, onOpenArtifact)}
        </Tag>
      );
    }
    if (blk.type === 'hr') {
      return <hr key={k} className="zw-md-hr" />;
    }
    if (blk.type === 'quote') {
      return (
        <blockquote key={k} className="zw-md-q">
          {renderInlineContent(blk.text, `q-${k}`, artifactsByName, onOpenArtifact)}
        </blockquote>
      );
    }
    if (blk.type === 'code') {
      return <CodeBlock key={k} lang={blk.lang} content={blk.content} />;
    }
    if (blk.type === 'table') {
      return (
        <div key={k} className="zw-md-tbl-wrap">
          <table className="zw-md-table">
            <thead>
              <tr>
                {blk.headers.map((h, hi) => (
                  <th key={hi}>{renderInlineContent(h, `th-${k}-${hi}`, artifactsByName, onOpenArtifact)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {blk.rows.map((row, ri) => (
                <tr key={ri}>
                  {blk.headers.map((_, ci) => (
                    <td key={ci}>{renderInlineContent(row[ci] ?? '', `td-${k}-${ri}-${ci}`, artifactsByName, onOpenArtifact)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    if (blk.type === 'ul') {
      return (
        <ul key={k} className="zw-md-list">
          {renderListItems(blk.items, `ul-${k}`, artifactsByName, onOpenArtifact)}
        </ul>
      );
    }
    if (blk.type === 'ol') {
      return (
        <ol key={k} className="zw-md-list" start={blk.start > 1 ? blk.start : undefined}>
          {renderListItems(blk.items, `ol-${k}`, artifactsByName, onOpenArtifact)}
        </ol>
      );
    }
    return (
      <p key={k} className="zw-md-p">
        {renderInlineContent(blk.text, `p-${k}`, artifactsByName, onOpenArtifact)}
      </p>
    );
  });
}

const MemoMarkdownChunk = React.memo(function MemoMarkdownChunk({
  text,
  chunkKey,
  artifactsByName,
  onOpenArtifact,
}) {
  const blocks = useMemo(() => parseMarkdownBlocks(text), [text]);
  return <>{renderParsedBlocks(blocks, chunkKey, artifactsByName, onOpenArtifact)}</>;
});

function MarkdownMessageView({
  text,
  artifactsByName = EMPTY_ARTIFACTS,
  onOpenArtifact,
  streaming = false,
  showCaret = false,
}) {
  const safeArtifacts = artifactsByName || EMPTY_ARTIFACTS;
  const splitterRef = useRef(null);
  if (!splitterRef.current) {
    splitterRef.current = createIncrementalMarkdownSplitter();
  }

  const sliced = useMemo(() => {
    if (!streaming) {
      splitterRef.current?.reset();
      return null;
    }
    return splitterRef.current.split(text);
  }, [streaming, text]);

  const fullBlocks = useMemo(
    () => (streaming ? null : parseMarkdownBlocks(text)),
    [streaming, text],
  );
  const tailBlocks = useMemo(
    () => (sliced && sliced.tail ? parseMarkdownBlocks(stabilizeStreamingTail(sliced.tail)) : []),
    [sliced],
  );

  if (streaming && sliced) {
    return (
      <div className="zw-md is-streaming">
        {sliced.stableChunks.map((chunk) => (
          <MemoMarkdownChunk
            key={chunk.key}
            chunkKey={chunk.key}
            text={chunk.text}
            artifactsByName={safeArtifacts}
            onOpenArtifact={onOpenArtifact}
          />
        ))}
        {tailBlocks.length > 0 && renderParsedBlocks(tailBlocks, 'tail', safeArtifacts, onOpenArtifact)}
        {showCaret && <span className="zw-stream-caret" aria-hidden="true" />}
      </div>
    );
  }

  return (
    <div className="zw-md">
      {renderParsedBlocks(fullBlocks || [], 'blk', safeArtifacts, onOpenArtifact)}
    </div>
  );
}

export default React.memo(MarkdownMessageView);
