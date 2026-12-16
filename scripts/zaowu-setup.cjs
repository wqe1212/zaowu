#!/usr/bin/env node
'use strict';
/**
 * 造物外部 Agent 一键接入配置输出：
 *   npm run setup -- --host claude|codex|cursor|antigravity|generic [--repo <path>] [--write] [--out-dir <dir>] [--force]
 * 只输出可直接复制的 MCP 配置片段与导演技能加载说明；加 --write 才会在当前（或 --out-dir）目录写 .mcp.json，不改用户全局配置。
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const args = {};
for (let i = 2; i < process.argv.length; i += 1) {
  const t = process.argv[i]; if (!t.startsWith('--')) continue;
  const eq = t.indexOf('=');
  if (eq > 0) args[t.slice(2, eq)] = t.slice(eq + 1);
  else if (process.argv[i + 1] !== undefined && !process.argv[i + 1].startsWith('--')) { args[t.slice(2)] = process.argv[i + 1]; i += 1; } else args[t.slice(2)] = true;
}
const host = String(args.host || 'generic').toLowerCase();
const repo = path.resolve(String(args.repo || ROOT));
const serverEntry = { command: 'node', args: [path.join(repo, 'bin', 'zaowu-mcp.cjs')] };
const jsonSnippet = JSON.stringify({ mcpServers: { zaowu: serverEntry } }, null, 2);
const skillPath = path.join(repo, 'skills', 'zaowu-producer', 'SKILL.md');
const skill = {
  name: 'zaowu-producer',
  path: skillPath,
  repoRelative: 'skills/zaowu-producer/SKILL.md',
  exists: fs.existsSync(skillPath),
  howToLoad: {
    claude: '把 skills/zaowu-producer/SKILL.md 复制到项目 .claude/skills/zaowu-producer/SKILL.md（或让 Claude Code 直接读取该路径）',
    codex: '在项目 AGENTS.md 中引用 skills/zaowu-producer/SKILL.md（或直接 @ 该文件）',
    cursor: '把 skills/zaowu-producer/SKILL.md 复制到 .cursor/rules/ 或在对话中直接引用该路径',
    antigravity: '在 Agent 规则/提示词中引用或附加 skills/zaowu-producer/SKILL.md',
    generic: '把 skills/zaowu-producer/SKILL.md 作为系统提示/技能文件加载',
  },
};
const skillTip = `接入后再加载导演技能 ${skill.repoRelative}（${skill.howToLoad[host] || skill.howToLoad.generic}），即可按标准流程列场景 → 明确范围运行 → 查指纹 → 带理由+乐观锁重做 → ComfyUI/A/B 选优回灌主片 → 导出校验交付包。`;
let snippet = ''; let target = ''; let note = '';
if (host === 'claude') { snippet = jsonSnippet; target = '.mcp.json'; note = '把上述内容保存到项目根 .mcp.json（Claude Code 项目级 MCP 配置），重启 Claude Code 后即可看到 zaowu_* 工具（含 A/B 选优回灌的 zaowu_ab_generate / zaowu_ab_select / zaowu_ab_undo）。' + skillTip; }
else if (host === 'cursor') { snippet = jsonSnippet; target = '.cursor/mcp.json'; note = '写入项目 .cursor/mcp.json（或 Cursor Settings → MCP 中粘贴）；重启 Cursor。' + skillTip; }
else if (host === 'codex') {
  const tomlPath = path.join(repo, 'bin', 'zaowu-mcp.cjs').replace(/\\/g, '\\\\');
  snippet = `# 方式 A（命令）\ncodex mcp add zaowu -- node "${path.join(repo, 'bin', 'zaowu-mcp.cjs')}"\n\n# 方式 B（~/.codex/config.toml 片段）\n[mcp_servers.zaowu]\ncommand = "node"\nargs = ["${tomlPath}"]\nstartup_timeout_sec = 30`;
  target = '~/.codex/config.toml（手动合并）'; note = 'Codex CLI 用命令方式或手动把片段加入 ~/.codex/config.toml；本脚本不会改你的全局配置。' + skillTip;
} else if (host === 'antigravity' || host === 'generic') {
  snippet = jsonSnippet; target = 'Agent 的 MCP 设置（stdio JSON）'; note = '在 Antigravity / 其它支持 stdio MCP 的 Agent 设置里粘贴同一 mcpServers JSON；启动命令为 node <repo>/bin/zaowu-mcp.cjs。' + skillTip;
} else {
  console.error(JSON.stringify({ ok: false, code: 'BAD_HOST', error: `未知 --host=${host}（支持 claude|codex|cursor|antigravity|generic）` }));
  process.exit(2);
}
const out = { ok: true, host, repo, serverEntry, snippet, target, note, skill, hosts: ['claude', 'codex', 'cursor', 'antigravity', 'generic'] };
if (args.write) {
  if (host === 'codex') { out.written = ''; out.writeNote = 'Codex 请使用上方命令或手动编辑 config.toml（脚本不改全局配置）'; }
  else {
    const dir = path.resolve(String(args['out-dir'] || process.cwd()));
    const file = host === 'cursor' ? path.join(dir, '.cursor', 'mcp.json') : path.join(dir, '.mcp.json');
    if (fs.existsSync(file) && !args.force) {
      console.error(JSON.stringify({ ok: false, code: 'CONFIG_EXISTS', error: `已存在 ${file}，请加 --force 覆盖或手动合并` }));
      process.exit(2);
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, jsonSnippet + '\n', 'utf8');
    out.written = file;
  }
}
console.log(JSON.stringify(out, null, 2));
