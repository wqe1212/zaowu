import React, { useMemo } from 'react';
import { parseMarkdownBlocks, tokenizeInlineMarkdown } from '../utils/markdown-sanitize.js';
import { ZwIcon } from './Icons.jsx';

function MarkdownMessageView({ text, artifactsByName = {}, onOpenArtifact }) {
  const blocks = useMemo(() => parseMarkdownBlocks(text), [text]);

  const renderInline = (lineStr, keyPrefix) => {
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
  };

  return (
    <div className="zw-md">
      {blocks.map((blk, bi) => {
        if (blk.type === 'heading') {
          const Tag = blk.level <= 2 ? 'h4' : 'h5';
          return <Tag key={bi} className="zw-md-h">{renderInline(blk.text, `h-${bi}`)}</Tag>;
        }
        if (blk.type === 'hr') {
          return <hr key={bi} className="zw-md-hr" />;
        }
        if (blk.type === 'quote') {
          return <blockquote key={bi} className="zw-md-q">{renderInline(blk.text, `q-${bi}`)}</blockquote>;
        }
        if (blk.type === 'code') {
          return (
            <pre key={bi} className="zw-md-pre">
              <code>{blk.content}</code>
            </pre>
          );
        }
        if (blk.type === 'table') {
          return (
            <div key={bi} className="zw-md-tbl-wrap">
              <table className="zw-md-table">
                <thead>
                  <tr>
                    {blk.headers.map((h, hi) => (
                      <th key={hi}>{renderInline(h, `th-${bi}-${hi}`)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {blk.rows.map((row, ri) => (
                    <tr key={ri}>
                      {blk.headers.map((_, ci) => (
                        <td key={ci}>{renderInline(row[ci] ?? '', `td-${bi}-${ri}-${ci}`)}</td>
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
            <ul key={bi} className="zw-md-list">
              {blk.items.map((it, ii) => (
                <li key={ii}>{renderInline(it, `ul-${bi}-${ii}`)}</li>
              ))}
            </ul>
          );
        }
        if (blk.type === 'ol') {
          return (
            <ol key={bi} className="zw-md-list">
              {blk.items.map((it, ii) => (
                <li key={ii}>{renderInline(it, `ol-${bi}-${ii}`)}</li>
              ))}
            </ol>
          );
        }
        return <p key={bi} className="zw-md-p">{renderInline(blk.text, `p-${bi}`)}</p>;
      })}
    </div>
  );
}

export default React.memo(MarkdownMessageView);
