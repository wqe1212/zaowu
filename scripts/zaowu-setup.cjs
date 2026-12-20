#!/usr/bin/env node
'use strict';
/**
 * 造物外部 Agent 一键接入与 MCP 安装器（支持 20+ 主流 Agent）：
 *   npm run setup -- --host claude|codex|cursor|... [--repo <path>] [--transport stdio|http|both] [--write] [--out-dir <dir>] [--force]
 *   node bin/zaowu-cli.cjs mcp install <agent> [--transport stdio|http|both] [--out-dir <dir>] [--force]
 * 同时导出 installMcpForAgent / buildMcpConfigForAgent / SUPPORTED_AGENTS 供 CLI 直接复用。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

const AGENT_TARGETS = Object.freeze({
  claude: { label: 'Claude Code', format: 'json', relFile: '.mcp.json', skillHint: '复制到 .claude/skills/zaowu-producer/SKILL.md' },
  codex: { label: 'Codex CLI', format: 'toml', relFile: '~/.codex/config.toml', skillHint: '在 AGENTS.md 中引用 skills/zaowu-producer/SKILL.md' },
  gemini: { label: 'Gemini CLI', format: 'json', relFile: '.gemini/settings.json', skillHint: '在 GEMINI.md 中引用 skills/zaowu-producer/SKILL.md' },
  cursor: { label: 'Cursor', format: 'json', relFile: '.cursor/mcp.json', skillHint: '复制到 .cursor/rules/ 中' },
  windsurf: { label: 'Windsurf', format: 'json', relFile: '.windsurf/mcp.json', skillHint: '引用 skills/zaowu-producer/SKILL.md' },
  cline: { label: 'Cline', format: 'json', relFile: '.cline/mcp.json', skillHint: '在 Cline 规则中引用 SKILL.md' },
  roo: { label: 'Roo Code', format: 'json', relFile: '.roo/mcp.json', skillHint: '在 Roo 规则中引用 SKILL.md' },
  aider: { label: 'Aider', format: 'json', relFile: '.aider.mcp.json', skillHint: '通过 --read 传入 SKILL.md' },
  opencode: { label: 'OpenCode', format: 'json', relFile: 'opencode.json', skillHint: '在 opencode 配置中引用 SKILL.md' },
  goose: { label: 'Goose', format: 'json', relFile: '.goose/mcp.json', skillHint: '引用 skills/zaowu-producer/SKILL.md' },
  qwen: { label: 'Qwen Code', format: 'json', relFile: '.qwen/settings.json', skillHint: '引用 skills/zaowu-producer/SKILL.md' },
  kimi: { label: 'Kimi CLI', format: 'json', relFile: '.kimi/mcp.json', skillHint: '引用 skills/zaowu-producer/SKILL.md' },
  trae: { label: 'Trae', format: 'json', relFile: '.trae/mcp.json', skillHint: '引用 skills/zaowu-producer/SKILL.md' },
  augment: { label: 'Augment', format: 'json', relFile: '.augment/mcp.json', skillHint: '引用 skills/zaowu-producer/SKILL.md' },
  amp: { label: 'Amp', format: 'json', relFile: '.amp/mcp.json', skillHint: '引用 skills/zaowu-producer/SKILL.md' },
  droid: { label: 'Droid', format: 'json', relFile: '.factory/mcp.json', skillHint: '引用 skills/zaowu-producer/SKILL.md' },
  continue: { label: 'Continue', format: 'json', relFile: '.continue/mcpServers/zaowu.json', skillHint: '引用 skills/zaowu-producer/SKILL.md' },
  copilot: { label: 'Copilot CLI', format: 'json', relFile: '.vscode/mcp.json', skillHint: '在 .github/copilot-instructions.md 引用' },
  zed: { label: 'Zed ACP', format: 'json', relFile: '.zed/settings.json', skillHint: '引用 skills/zaowu-producer/SKILL.md' },
  kiro: { label: 'Kiro', format: 'json', relFile: '.kiro/settings/mcp.json', skillHint: '引用 skills/zaowu-producer/SKILL.md' },
  antigravity: { label: 'Antigravity', format: 'json', relFile: '.mcp.json', skillHint: '在 Agent 规则中附加 skills/zaowu-producer/SKILL.md' },
  generic: { label: 'Generic MCP Agent', format: 'json', relFile: '.mcp.json', skillHint: '作为系统提示/技能文件加载' },
});

const SUPPORTED_AGENTS = Object.freeze(Object.keys(AGENT_TARGETS));

function readDaemonInfo(userDataDir = '') {
  const dir = userDataDir || process.env.ZAOWU_USER_DATA || path.join(os.homedir(), '.zaowu');
  const fp = path.join(dir, 'daemon.json');
  if (!fs.existsSync(fp)) return null;
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch { return null; }
}

function buildMcpConfigForAgent({
  agent = 'generic',
  repo = ROOT,
  transport = 'stdio',
  httpUrl = '',
  bearerToken = '',
  userDataDir = '',
} = {}) {
  const id = String(agent || 'generic').trim().toLowerCase();
  const meta = AGENT_TARGETS[id];
  if (!meta) {
    return { ok: false, code: 'BAD_HOST', error: `未知 Agent：${id}（支持：${SUPPORTED_AGENTS.join('|')}）` };
  }
  const absRepo = path.resolve(String(repo || ROOT));
  const mcpBin = fs.existsSync(path.join(absRepo, 'bin', 'zaowu-mcp.cjs'))
    ? path.join(absRepo, 'bin', 'zaowu-mcp.cjs')
    : path.join(ROOT, 'bin', 'zaowu-mcp.cjs');

  const daemon = readDaemonInfo(userDataDir);
  const resolvedHttpUrl = httpUrl || (daemon?.port ? `http://${daemon.host || '127.0.0.1'}:${daemon.port}/mcp` : 'http://127.0.0.1:47920/mcp');
  const resolvedToken = bearerToken || daemon?.token || '<DAEMON_TOKEN>';

  const mode = ['stdio', 'http', 'both'].includes(String(transport).toLowerCase()) ? String(transport).toLowerCase() : 'stdio';
  const serverEntry = { command: 'node', args: [mcpBin] };
  const httpEntry = {
    type: 'streamable-http',
    url: resolvedHttpUrl,
    headers: { Authorization: `Bearer ${resolvedToken}` },
  };

  const mcpServers = {};
  if (mode === 'stdio' || mode === 'both') mcpServers.zaowu = serverEntry;
  if (mode === 'http' || mode === 'both') mcpServers[mode === 'both' ? 'zaowu-http' : 'zaowu'] = httpEntry;

  const jsonObj = { mcpServers };
  const jsonSnippet = JSON.stringify(jsonObj, null, 2);
  let snippet = jsonSnippet;

  if (meta.format === 'toml') {
    const escapedPath = mcpBin.replace(/\\/g, '\\\\');
    const blocks = [];
    if (mode === 'stdio' || mode === 'both') {
      blocks.push(`# 方式 A（命令）\ncodex mcp add zaowu -- node "${mcpBin}"\n\n# 方式 B（~/.codex/config.toml 片段）\n[mcp_servers.zaowu]\ncommand = "node"\nargs = ["${escapedPath}"]\nstartup_timeout_sec = 30`);
    }
    if (mode === 'http' || mode === 'both') {
      blocks.push(`[mcp_servers.${mode === 'both' ? 'zaowu_http' : 'zaowu'}]\nurl = "${resolvedHttpUrl}"\nbearer_token_env_var = "ZAOWU_DAEMON_TOKEN"`);
    }
    snippet = blocks.join('\n\n');
  }

  const skillPath = path.join(absRepo, 'skills', 'zaowu-producer', 'SKILL.md');
  const howToLoad = {};
  for (const [k, v] of Object.entries(AGENT_TARGETS)) {
    howToLoad[k] = v.skillHint;
  }
  const skill = {
    name: 'zaowu-producer',
    path: skillPath,
    repoRelative: 'skills/zaowu-producer/SKILL.md',
    exists: fs.existsSync(skillPath),
    howToLoad,
    howToLoadText: meta.skillHint,
  };

  return {
    ok: true,
    host: id,
    agent: id,
    label: meta.label,
    repo: absRepo,
    transport: mode,
    serverEntry,
    httpEntry,
    configObject: jsonObj,
    snippet,
    target: meta.relFile,
    note: `配置完成后请加载导演技能 ${skill.repoRelative}（${meta.skillHint}）。`,
    skill,
    hosts: SUPPORTED_AGENTS,
  };
}

function installMcpForAgent({
  agent,
  outDir = process.cwd(),
  repo = ROOT,
  transport = 'stdio',
  httpUrl = '',
  bearerToken = '',
  userDataDir = '',
  force = false,
  merge = false,
} = {}) {
  const built = buildMcpConfigForAgent({ agent, repo, transport, httpUrl, bearerToken, userDataDir });
  if (!built.ok) return built;
  const meta = AGENT_TARGETS[built.agent];
  if (meta.format === 'toml') {
    return { ...built, written: '', writeNote: 'Codex 请使用上方命令或手动合并至 ~/.codex/config.toml（脚本默认不改全局配置）' };
  }
  const dir = path.resolve(String(outDir || process.cwd()));
  const file = path.join(dir, meta.relFile);
  if (fs.existsSync(file) && !force) {
    if (merge) {
      try {
        const existing = JSON.parse(fs.readFileSync(file, 'utf8'));
        const merged = {
          ...existing,
          mcpServers: {
            ...(existing.mcpServers || {}),
            ...built.configObject.mcpServers,
          },
        };
        fs.writeFileSync(file, JSON.stringify(merged, null, 2) + '\n', 'utf8');
        return { ...built, written: file, merged: true };
      } catch {
        return { ok: false, code: 'CONFIG_EXISTS', error: `已存在 ${file} 且无法自动合并，请加 --force 覆盖或手动合并` };
      }
    }
    return { ok: false, code: 'CONFIG_EXISTS', error: `已存在 ${file}，请加 --force 覆盖或 --merge 安全合并` };
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(built.configObject, null, 2) + '\n', 'utf8');
  return { ...built, written: file, merged: false };
}

function runCli() {
  const args = {};
  for (let i = 2; i < process.argv.length; i += 1) {
    const t = process.argv[i]; if (!t.startsWith('--')) continue;
    const eq = t.indexOf('=');
    if (eq > 0) args[t.slice(2, eq)] = t.slice(eq + 1);
    else if (process.argv[i + 1] !== undefined && !process.argv[i + 1].startsWith('--')) { args[t.slice(2)] = process.argv[i + 1]; i += 1; } else args[t.slice(2)] = true;
  }
  const host = String(args.host || args.agent || 'generic').toLowerCase();
  const repo = path.resolve(String(args.repo || ROOT));
  const transport = String(args.transport || 'stdio').toLowerCase();

  const out = args.write
    ? installMcpForAgent({
        agent: host,
        outDir: args['out-dir'] || process.cwd(),
        repo,
        transport,
        httpUrl: args.url || '',
        bearerToken: args.token || '',
        force: Boolean(args.force),
        merge: Boolean(args.merge),
      })
    : buildMcpConfigForAgent({
        agent: host,
        repo,
        transport,
        httpUrl: args.url || '',
        bearerToken: args.token || '',
      });

  if (!out.ok) {
    console.error(JSON.stringify(out));
    process.exit(2);
  }
  console.log(JSON.stringify(out, null, 2));
}

if (require.main === module) {
  runCli();
}

module.exports = {
  AGENT_TARGETS,
  SUPPORTED_AGENTS,
  buildMcpConfigForAgent,
  installMcpForAgent,
};
