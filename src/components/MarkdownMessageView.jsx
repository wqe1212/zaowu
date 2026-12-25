import React, { useMemo, useState, useRef, useEffect, useCallback } from 'react';
import { parseMarkdownBlocks, tokenizeInlineMarkdown } from '../utils/markdown-sanitize.js';
import { splitStableAndTail, stabilizeStreamingTail } from '../utils/incremental-markdown.js';
import { ZwIcon } from './Icons.jsx';

const EMPTY_ARTIFACTS = Object.freeze({});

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
        <code>{content}</code>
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
          if (tk.type === 'bold') {
            return <strong key={`${keyPrefix}-${lineIdx}-${ti}`}>{tk.value}</strong>;
          }
          if (tk.type === 'code') {
            const cleanName = tk.value.split(/[\\/]/).pop();
            const matched = artifactsByName[tk.value] || artifactsByName[cleanName];
            if (matched && onOpenArtifact) {
              return (
                <button
                  key={`${keyPrefix}-${lineIdx}-${ti}`}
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
            return <code key={`${keyPrefix}-${lineIdx}-${ti}`} className="zw-md-code">{tk.value}</code>;
          }
          return <React.Fragment key={`${keyPrefix}-${lineIdx}-${ti}`}>{tk.value}</React.Fragment>;
        })}
      </React.Fragment>
    );
  });
}

function renderParsedBlocks(blocks, keyBase, artifactsByName, onOpenArtifact) {
  return blocks.map((blk, bi) => {
    const k = `${keyBase}-${bi}`;
    if (blk.type === 'heading') {
      const Tag = blk.level <= 2 ? 'h4' : 'h5';
      return (
        <Tag key={k} className="zw-md-h">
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
          {blk.items.map((it, ii) => (
            <li key={ii}>{renderInlineContent(it, `ul-${k}-${ii}`, artifactsByName, onOpenArtifact)}</li>
          ))}
        </ul>
      );
    }
    if (blk.type === 'ol') {
      return (
        <ol key={k} className="zw-md-list">
          {blk.items.map((it, ii) => (
            <li key={ii}>{renderInlineContent(it, `ol-${k}-${ii}`, artifactsByName, onOpenArtifact)}</li>
          ))}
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
}) {
  const safeArtifacts = artifactsByName || EMPTY_ARTIFACTS;
  const sliced = useMemo(
    () => (streaming ? splitStableAndTail(text) : null),
    [streaming, text],
  );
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
