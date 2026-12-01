'use strict';
/**
 * React Hooks 顺序静态门禁（v0.0.03 RC2）。
 * 拦截「组件顶层条件 return 之后仍调用 Hook」导致的 Minified React error #310。
 * 使用逐行缩进启发式：只检查与 early return 同级的组件顶层 Hook，
 * 进入更深缩进的嵌套函数/分支时跳过，避免误伤合法自定义 Hook。
 */
const fs = require('fs');
const path = require('path');

const EARLY_RETURN_RE = /^(\s*)if\s*\(.*\)\s*return\s+null\s*;/;
const HOOK_RE = /\b(use[A-Z][A-Za-z0-9_]*)\s*\(/;
const COMPONENT_RE = /^(?:export\s+)?(?:default\s+)?function\s+[A-Z][A-Za-z0-9_]*\s*\(/;
const COMPONENT_CONST_RE = /^(?:export\s+)?const\s+[A-Z][A-Za-z0-9_]*\s*=\s*(?:\(|function\b|memo\(|React\.memo\(|forwardRef\()/;

function scanSource(code, file = '<inline>') {
  const lines = String(code || '').split(/\r?\n/);
  const violations = [];
  let earlyIndent = null;
  let earlyLine = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;
    if (COMPONENT_RE.test(raw) || COMPONENT_CONST_RE.test(raw)) {
      earlyIndent = null;
      earlyLine = 0;
      continue;
    }
    const ret = EARLY_RETURN_RE.exec(raw);
    if (ret) {
      if (ret[1].length === 2) {
        earlyIndent = 2;
        earlyLine = i + 1;
      }
      continue;
    }
    if (earlyIndent === null) continue;
    const indent = (/^(\s*)/.exec(raw))[1].length;
    if (indent !== 2) continue;
    const hook = HOOK_RE.exec(raw);
    if (hook) {
      violations.push({
        file,
        line: i + 1,
        hook: hook[1],
        afterEarlyReturnLine: earlyLine,
      });
    }
  }
  return violations;
}

function walkFiles(dir, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (/\.jsx$/i.test(entry.name)) out.push(full);
  }
  return out;
}

function scanDirectory(dir, rootForRelative = dir) {
  const violations = [];
  for (const file of walkFiles(dir)) {
    const code = fs.readFileSync(file, 'utf8');
    const rel = path.relative(rootForRelative, file).replace(/\\/g, '/');
    violations.push(...scanSource(code, rel));
  }
  return violations;
}

module.exports = { scanSource, scanDirectory, walkFiles };

if (require.main === module) {
  const target = process.argv[2] || path.join(__dirname, '..', 'src');
  const violations = scanDirectory(target, path.join(__dirname, '..'));
  if (violations.length > 0) {
    for (const v of violations) {
      console.error(`${v.file}:${v.line} 在 early return（第 ${v.afterEarlyReturnLine} 行）之后调用 ${v.hook}()`);
    }
    process.exitCode = 1;
  } else {
    console.log('HOOKS_ORDER_OK');
  }
}
